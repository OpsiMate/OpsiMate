import type { HttpBodyFormat } from './jsonTemplate';
export enum IntegrationType {
	Grafana = 'Grafana',
	Kibana = 'Kibana',
	Datadog = 'Datadog',
}

export enum Role {
	Admin = 'admin',
	Editor = 'editor',
	Viewer = 'viewer',
	Operation = 'operation',
}

export enum SecretType {
	SSH = 'ssh',
	KUBECONFIG = 'kubeconfig',
}

export const DASHBOARD_TYPES = ['services', 'alerts'] as const;

export type DashboardType = (typeof DASHBOARD_TYPES)[number];

export interface User {
	id: string;
	// The login name: unique, lowercase, letters/digits/dot/underscore/hyphen. Directory
	// (LDAP) accounts carry the directory's own username (uid / sAMAccountName).
	username: string;
	// Contact address, optional: a user without one signs in with the username and gets no
	// mailed password reset (an admin sets the password instead).
	email: string | null;
	fullName: string;
	role: Role;
	createdAt: string;
	// Optional contact number, shown on the on-call page so responders can be phoned.
	phoneNumber?: string | null;
	// Where the password lives: 'local' (bcrypt hash here) or 'ldap' (the directory;
	// the account is provisioned on first LDAP login). Absent on old tokens = local.
	authSource?: UserAuthSource;
}

export type UserAuthSource = 'local' | 'ldap';

// On-call scheduling: a team is an ordered group of users where the order defines call
// priority (1 = called first). With a rotation interval set, the order shifts by one
// place every interval — computed from the anchor date, so no background job is needed.
export interface OncallTeamMember {
	userId: string;
	fullName: string;
	username: string;
	email: string | null;
	phoneNumber?: string | null;
	// 1-based call priority after applying the rotation shift (1 = on call now).
	priority: number;
}

export interface OncallTeam {
	id: number;
	name: string;
	// Days between rotation shifts; null (or 0) keeps the order fixed.
	rotationIntervalDays: number | null;
	// When the current base order took effect; rotation shifts are computed from here.
	rotationAnchor: string;
	members: OncallTeamMember[];
	// When the next shift happens (null when rotation is off or the team is empty).
	nextRotationAt: string | null;
}

export interface IntegrationUrls {
	name: string;
	url: string;
}

export interface Tag {
	id: number;
	name: string;
	color: string;
	createdAt: string;
}

export type AlertType = 'Grafana' | 'GCP' | 'Custom' | 'UptimeKuma' | 'Datadog' | 'Zabbix';

export enum AlertStatus {
	FIRING = 'firing',
	RESOLVED = 'resolved',
}

// Fixed severity scale. Integrations send free-form values (Zabbix "Disaster", Datadog
// "error", …) which are normalized onto this scale at ingestion time.
export enum AlertSeverity {
	CRITICAL = 'critical',
	WARNING = 'warning',
	INFO = 'info',
}

export const DEFAULT_ALERT_SEVERITY = AlertSeverity.WARNING;

// Synonyms seen across integrations, mapped case-insensitively onto the fixed scale.
const SEVERITY_SYNONYMS: Record<string, AlertSeverity> = {
	critical: AlertSeverity.CRITICAL,
	crit: AlertSeverity.CRITICAL,
	disaster: AlertSeverity.CRITICAL,
	emergency: AlertSeverity.CRITICAL,
	fatal: AlertSeverity.CRITICAL,
	error: AlertSeverity.CRITICAL,
	high: AlertSeverity.CRITICAL,
	p1: AlertSeverity.CRITICAL,
	warning: AlertSeverity.WARNING,
	warn: AlertSeverity.WARNING,
	average: AlertSeverity.WARNING,
	moderate: AlertSeverity.WARNING,
	medium: AlertSeverity.WARNING,
	p2: AlertSeverity.WARNING,
	p3: AlertSeverity.WARNING,
	info: AlertSeverity.INFO,
	information: AlertSeverity.INFO,
	informational: AlertSeverity.INFO,
	notice: AlertSeverity.INFO,
	low: AlertSeverity.INFO,
	ok: AlertSeverity.INFO,
	p4: AlertSeverity.INFO,
	p5: AlertSeverity.INFO,
};

// Maps any free-form severity string onto the fixed scale; unknown or missing values
// fall back to the default (warning) so every alert always has a severity. The hasOwn
// guard keeps prototype keys in user-controlled input ('constructor', '__proto__', …)
// from resolving to inherited object members instead of the default.
export function normalizeAlertSeverity(value?: string | null): AlertSeverity {
	if (!value) return DEFAULT_ALERT_SEVERITY;
	const key = value.trim().toLowerCase();
	return Object.hasOwn(SEVERITY_SYNONYMS, key) ? SEVERITY_SYNONYMS[key] : DEFAULT_ALERT_SEVERITY;
}

// How an alert gets fixed: by hand or by automation. Carried on a `fix` tag; unlike
// severity there is no default — most alerts have no fix classification and show nothing.
export enum AlertFix {
	MANUAL = 'manual',
	AUTO = 'auto',
}

const FIX_SYNONYMS: Record<string, AlertFix> = {
	manual: AlertFix.MANUAL,
	'manual fix': AlertFix.MANUAL,
	manualfix: AlertFix.MANUAL,
	manual_fix: AlertFix.MANUAL,
	'manual-fix': AlertFix.MANUAL,
	auto: AlertFix.AUTO,
	'auto fix': AlertFix.AUTO,
	autofix: AlertFix.AUTO,
	auto_fix: AlertFix.AUTO,
	'auto-fix': AlertFix.AUTO,
	automatic: AlertFix.AUTO,
	automated: AlertFix.AUTO,
};

// Maps a free-form fix string onto the manual/auto pair; unknown or missing values are
// null — "no classification", rendered as empty. Same hasOwn guard as severity.
export function normalizeAlertFix(value?: string | null): AlertFix | null {
	if (!value) return null;
	const key = value.trim().toLowerCase();
	return Object.hasOwn(FIX_SYNONYMS, key) ? FIX_SYNONYMS[key] : null;
}

// A link attached to an alert. `icon` is a free-form slug matched against the
// integration icon set (grafana, uptimekuma, gcp, datadog, zabbix, custom); empty or
// unrecognized values render the generic link icon.
export interface AlertLink {
	label: string;
	icon?: string;
	url: string;
}

export interface Alert {
	id: string;
	type: AlertType;
	status: AlertStatus;
	// Always present on API responses; alerts sent without one default to warning.
	severity: AlertSeverity;
	// Owning team, resolved at ingestion from an explicit field or a `team` tag; null when
	// the alert has no team. Links the alert to the on-call schedule in the details panel.
	team?: string | null;
	tags: Record<string, string>;
	startsAt: string;
	updatedAt: string;
	// Legacy single links, superseded by `links`: when `links` is absent they fold into
	// the links UI as "Source" / "Runbook" entries. Integrations still populate them.
	alertUrl: string;
	alertName: string;
	// null when the alert has none (that's what the API sends).
	summary?: string | null;
	runbookUrl?: string | null;
	// The alert's link collection — each entry renders as a button in the details panel's
	// links section (and the row's ⋮ menu) with its icon when the slug is recognized.
	links?: AlertLink[];
	createdAt: string;
	isSilenced: boolean;
	// When the silence auto-expires (ISO); null while silenced means silenced forever.
	// Re-silencing always overwrites this, so the timer restarts on every silence.
	silencedUntil?: string | null;
	// False until someone opens the alert; unread alerts render bold in the table.
	isRead?: boolean;
	// Transient: set at fetch time when an active mute policy rule matches this alert. Not persisted.
	isMuted?: boolean;
	// Transient: text of the alert's newest comment, attached at fetch time for the optional
	// "Last Comment" table column. Not persisted on the alert row itself.
	lastComment?: string | null;
	// Transient: ISO timestamps of this alert's firing/unresolve transitions, attached at
	// fetch time. Lets the client show the first firing INSIDE an active time-filter range
	// instead of the original startsAt. Not persisted on the alert row itself.
	firingTimes?: string[];
	// Transient: set at fetch time with the enrichment rules that matched/decorated this alert.
	// Empty/undefined means the alert was not enriched. Not persisted.
	appliedEnrichments?: AppliedEnrichment[];
	// Transient: set client-side in the combined "All" view so a row knows it came from the
	// resolved list and can route its own actions. Not persisted.
	isResolved?: boolean;
	// The incident this alert belongs to, attached at fetch time from the membership
	// table (exclusive: at most one). Null/undefined for ungrouped alerts.
	incidentId?: number | null;
	ownerId?: string | null;
}

// A reference to an enrichment rule that was applied to an alert (for display in the UI).
export interface AppliedEnrichment {
	id: number;
	name: string;
}

export interface AlertHistory {
	alertId: string;
	// Newest first. One page of the timeline (see nextBefore); the whole timeline when
	// the request asked for no page.
	data: AlertHistoryData[];
	// Every entry the alert has, pages included.
	total?: number;
	// The cursor to pass as `cursor` for the next page of older entries; null when this
	// page reached the oldest entry. Opaque; see encodeAlertHistoryCursor.
	nextCursor?: string | null;
}

// How a history read is paged: `limit` entries newest first, continuing from `cursor`
// (a previous page's nextCursor).
export interface AlertHistoryPage {
	limit?: number;
	cursor?: string;
}

// An incident groups related alerts under one named umbrella. Membership is exclusive —
// an alert belongs to at most one incident — and everything about an incident's state
// (severity, firing/resolved split, time bounds) is DERIVED from its members at read
// time, never stored: alerts keep behaving individually, the incident is a lens.
export interface Incident {
	id: number;
	name: string;
	description: string | null;
	// The incident's owner: whoever grouped the alerts. Grouping also hands them every
	// member that had no owner yet (null when created through an API token).
	createdBy: number | null;
	createdAt: string;
	updatedAt: string;
}

// An incident plus the roll-ups the list UI renders on a closed folder. Computed over
// BOTH the active and resolved copies of members, so a fully-resolved incident still
// reports its true state.
export interface IncidentSummary extends Incident {
	// Display name of createdBy, resolved server-side; null for a tokenless creator.
	ownerName: string | null;
	alertCount: number;
	// Active members that are not silenced.
	firingCount: number;
	// Active members that are silenced (a silenced alert is still firing at its source).
	silencedCount: number;
	resolvedCount: number;
	// Worst severity across members (critical > warning > info); null for an incident
	// whose members all vanished (shouldn't persist — empty incidents dissolve).
	worstSeverity: AlertSeverity | null;
	// Earliest member startsAt and latest member updatedAt, ISO strings.
	earliestStartsAt: string | null;
	latestUpdatedAt: string | null;
	// Member alert ids, so the client can fold loaded rows without a second request.
	alertIds: string[];
}

// The kinds of events recorded in an alert's history timeline. STATUS_CHANGED covers the
// firing/resolved transitions captured automatically; the rest are user-driven actions.
export enum AlertHistoryEventType {
	STATUS_CHANGED = 'status_changed',
	OWNER_ASSIGNED = 'owner_assigned',
	OWNER_UNASSIGNED = 'owner_unassigned',
	// The persisted values stay 'dismissed'/'undismissed' (the feature's old name) so
	// existing history rows keep resolving to these events.
	SILENCED = 'dismissed',
	UNSILENCED = 'undismissed',
	// A user manually resolved the alert. API-driven resolution (the source reporting the
	// alert as recovered) shows up as an automatic STATUS_CHANGED entry instead.
	RESOLVED = 'resolved',
	UNRESOLVED = 'unresolved',
	ACTION_RUN = 'action_run',
	COMMENT_ADDED = 'comment_added',
	// The daily reset deleted the alert's comments (one entry per alert, not per comment).
	COMMENTS_CLEARED = 'comments_cleared',
	// Synthesized (not persisted): the alert's most recent update from its source,
	// derived from updated_at at read time. Guarantees a visible alert always has at
	// least one history entry inside any time window that shows it.
	UPDATED = 'updated',
	// The alert was grouped into / removed from an incident (grouping is a user act,
	// so these live on the activity branch of the history graph).
	INCIDENT_ADDED = 'incident_added',
	INCIDENT_REMOVED = 'incident_removed',
}

export interface AlertHistoryData {
	date: string;
	// Present for status transitions (kept for backward compatibility with status-only history).
	status?: AlertStatus;
	// What kind of event this entry records. Legacy status-only entries are treated as STATUS_CHANGED.
	eventType?: AlertHistoryEventType;
	// Display name of the user who performed the action (absent for automatic/system events).
	actorName?: string;
	// Human-readable description, e.g. "Assigned to Idan" or "Ran action 'Notify #oncall'".
	description?: string;
}

export interface ApiResponse<T> {
	success: boolean;
	data?: T;
	error?: string;
}

export enum AuditActionType {
	CREATE = 'CREATE',
	UPDATE = 'UPDATE',
	DELETE = 'DELETE',
}

export enum AuditResourceType {
	PROVIDER = 'PROVIDER',
	SERVICE = 'SERVICE',
	USER = 'USER',
	DASHBOARD = 'DASHBOARD',
	SECRET = 'SECRET',
	ENRICHMENT = 'ENRICHMENT',
	ACTION = 'ACTION',
	AI = 'AI',
	LDAP = 'LDAP',
	MUTE_POLICY = 'MUTE_POLICY',
	ROOT_CAUSE = 'ROOT_CAUSE',
	CALLBACK = 'CALLBACK',
	SESSION = 'SESSION',
	// Add more as needed
}

export interface AuditLog {
	id: number;
	actionType: AuditActionType;
	resourceType: AuditResourceType;
	resourceId: string;
	userId: number;
	timestamp: string;
	resourceName: string;
	userName: string;
	details?: string;
}

export type SecretMetadata = {
	id: number;
	name: string;
	fileName: string;
	type: SecretType;
};

export interface ServiceCustomField {
	id: number;
	name: string;
	createdAt: string;
}

export interface ResetPassword {
	id: number;
	userId: number;
	tokenHash: string;
	expiresAt: string;
	createdAt: string;
}

export interface ResetPasswordType {
	userId: number;
	tokenHash: string;
	expiresAt: Date;
}

// Serialized time filter persisted with a dashboard. Dates are stored as ISO
// strings so the range survives the wire and the DB; `preset` mirrors the
// client TimeRange preset ('last1h', 'custom', ...).
export interface DashboardTimeRange {
	from: string | null;
	to: string | null;
	preset: string | null;
}

export interface Dashboard {
	id: string;
	type: DashboardType;
	name: string;
	description?: string;
	filters: Record<string, unknown>;
	visibleColumns: string[];
	// User-arranged column order for the alerts table (base columns; tag-key columns
	// follow the visible list). Absent on dashboards saved before reordering shipped.
	columnOrder?: string[];
	// User-dragged column widths in px, keyed by column id (tagKey:<key> included).
	// Only manually-resized columns appear; the rest keep automatic sizing. A manual
	// width wins until the user resets it. Absent on dashboards saved before resizing.
	columnWidths?: Record<string, number>;
	// Alerts toolbar toggles. Optional on purpose: absent means "this dashboard predates
	// the toggle", which the client resolves differently from a saved `false` — see
	// DashboardContext.utils' legacy severity-colors fallback.
	splitByAssignment?: boolean;
	severityColors?: boolean;
	query: string;
	groupBy: string[];
	timeRange?: DashboardTimeRange;
	createdAt?: string;
}

export interface AlertComment {
	id: string;
	alertId: string;
	userId: string;
	comment: string;
	createdAt: string;
	updatedAt: string;
}

// Build identity of the running server, from GET /version. The release workflow bakes
// these into the image; a local/dev build reports version "dev" with no commit.
export interface AppVersionInfo {
	version: string;
	commit: string | null;
	buildDate: string | null;
}

// Who produced a root-cause analysis: an external system pushing through the API
// ("bring your own"), or the built-in AI agent (phase 2).
export type RootCauseSource = 'api' | 'ai';

export type RootCauseRating = 'up' | 'down';

// The root-cause analysis for one alert, as the UI reads it. At most one per alert —
// a re-push replaces the content and clears the previous rating, since a verdict on
// the old analysis says nothing about the new one. Feedback callback URLs are
// deliberately ABSENT from this shape: they may embed sender tokens and belong to the
// server only.
export interface AlertRootCause {
	alertId: string;
	source: RootCauseSource;
	content: string;
	rating: RootCauseRating | null;
	// Who rated (full name from the JWT) and when; null until someone rates.
	ratedBy: string | null;
	ratedAt: string | null;
	// Optional free text the operator attached to a thumbs-down ("what went wrong?").
	// Relayed to the sender's feedback callback verbatim; null for thumbs-up.
	ratingComment: string | null;
	createdAt: string;
	updatedAt: string;
}

// Result of rating: the stored analysis plus whether the sender's feedback callback
// (if one was provided for that verdict) was delivered. The rating is stored
// regardless — the operator's verdict must not depend on the sender's uptime.
export interface RateRootCauseResult {
	rootCause: AlertRootCause;
	callbackDelivered: boolean | null;
}

export interface MutePolicyLabelMatcher {
	key: string;
	value: string;
	// How the value compares against the alert's tag: exact equality (default),
	// case-insensitive substring, or "exists" — the tag is present with any value (the
	// value is then ignored; one rule can cover every alert that carries a label, e.g.
	// to decorate `site` whatever it is). Absent = equals, so every stored row keeps
	// meaning what it meant.
	op?: 'equals' | 'contains' | 'exists';
}

// OR groups of label matchers: an entity matches an alert when ANY group matches, and a
// group matches when EVERY matcher in it equals the alert's tag value (AND within a
// group, OR between groups). The legacy flat labelMatchers list is equivalent to a
// single group; helpers below normalize both shapes.
export type LabelMatcherGroups = MutePolicyLabelMatcher[][];

export interface MatcherCriteria {
	labelMatchers?: MutePolicyLabelMatcher[] | null;
	labelMatcherGroups?: LabelMatcherGroups | null;
	// Substring to look for in the alert name. Kept for rules saved before name
	// matching could be a list; superseded by nameContainsAny when that is present.
	nameContains?: string | null;
	// Name substrings ORed together: the name criterion passes when the alert name
	// contains ANY of them. Label matchers already supported OR via groups, so a rule
	// could say "env=prod OR env=staging" but never "name contains disk OR cpu".
	nameContainsAny?: string[] | null;
}

// The entity's effective OR groups: explicit groups win; a legacy flat list folds into
// one group; empty rows are dropped so blank editor lines never block a match.
export const getLabelMatcherGroups = (criteria: MatcherCriteria): LabelMatcherGroups => {
	const groups = (criteria.labelMatcherGroups ?? [])
		.map((group) => (group ?? []).filter((m) => m && m.key))
		.filter((group) => group.length > 0);
	if (groups.length > 0) return groups;
	const flat = (criteria.labelMatchers ?? []).filter((m) => m && m.key);
	return flat.length > 0 ? [flat] : [];
};

const matcherMatchesTagValue = (m: MutePolicyLabelMatcher, tagValue: string | undefined): boolean => {
	if (tagValue === undefined) return false;
	if (m.op === 'exists') return true;
	if (m.op === 'contains') return String(tagValue).toLowerCase().includes(m.value.toLowerCase());
	return String(tagValue) === m.value;
};

export const anyMatcherGroupMatchesTags = (
	groups: LabelMatcherGroups,
	tags: Record<string, string> | undefined
): boolean => groups.some((group) => group.every((m) => matcherMatchesTagValue(m, tags?.[m.key])));

// The entity's effective name substrings: the OR list wins; a rule saved with the
// single legacy value folds into a one-item list; blanks are dropped so an empty editor
// row never blocks a match (mirrors getLabelMatcherGroups).
export const getNameNeedles = (criteria: MatcherCriteria): string[] => {
	const any = (criteria.nameContainsAny ?? []).map((n) => (n ?? '').trim()).filter((n) => n.length > 0);
	if (any.length > 0) return any;
	const single = (criteria.nameContains ?? '').trim();
	return single.length > 0 ? [single] : [];
};

// Does the alert's name satisfy the name criterion? No needles = no name constraint.
export const nameMatchesNeedles = (alertName: string | undefined, needles: string[]): boolean => {
	if (needles.length === 0) return true;
	const name = (alertName ?? '').toLowerCase();
	return needles.some((needle) => name.includes(needle.toLowerCase()));
};

// THE matcher for mute policies, enrichments and actions. All three had their own copy
// of this and drifted only in what an EMPTY rule means — a mute policy or enrichment
// with no criteria matches nothing (it would otherwise silently apply to everything),
// while an action with no criteria is offered on every alert. That difference is the
// one parameter; everything else is shared so name/label semantics cannot diverge
// between the three features again.
export const criteriaMatchesAlert = (
	criteria: MatcherCriteria & { matchAll?: boolean },
	alert: { alertName?: string; tags?: Record<string, string> },
	options: { emptyCriteriaMatches: boolean }
): boolean => {
	if (criteria.matchAll) return true;
	const needles = getNameNeedles(criteria);
	const groups = getLabelMatcherGroups(criteria);
	if (needles.length === 0 && groups.length === 0) return options.emptyCriteriaMatches;
	if (!nameMatchesNeedles(alert.alertName, needles)) return false;
	if (groups.length > 0 && !anyMatcherGroupMatchesTags(groups, alert.tags)) return false;
	return true;
};

// Recurring weekly schedule, evaluated in server local time.
// daysOfWeek: 0=Sunday … 6=Saturday (matches Date.prototype.getDay()).
// startTime/endTime: "HH:MM" 24h. endTime must be strictly greater than startTime
// (overnight windows must be split into two mute policies).
export interface MutePolicySchedule {
	daysOfWeek: number[];
	startTime: string;
	endTime: string;
}

export interface MutePolicy {
	id: number;
	name: string;
	nameContains?: string | null;
	// Name substrings ORed together (see getNameNeedles); supersedes nameContains.
	nameContainsAny?: string[] | null;
	labelMatchers: MutePolicyLabelMatcher[];
	// OR groups (see LabelMatcherGroups); when present they supersede labelMatchers,
	// which then carries the first group for backward compatibility.
	labelMatcherGroups?: LabelMatcherGroups;
	// Match every alert, ignoring name/label criteria entirely.
	matchAll?: boolean;
	startsAt?: string | null;
	endsAt?: string | null;
	schedule?: MutePolicySchedule | null;
	reason?: string | null;
	createdAt: string;
	updatedAt: string;
}

// Alert enrichment: a rule that matches alerts (like mute policies: name-contains + label matchers)
// and decorates them at fetch time — adding/overriding tag fields and/or rewriting the summary.
// The summary template may reference the current values via {{summary}}, {{name}}, {{status}}.
// Applied transiently when alerts are fetched; nothing is persisted on the alert itself.
export interface AlertEnrichmentField {
	key: string;
	value: string;
}

export interface AlertEnrichment {
	id: number;
	name: string;
	nameContains?: string | null;
	// Name substrings ORed together (see getNameNeedles); supersedes nameContains.
	nameContainsAny?: string[] | null;
	labelMatchers: MutePolicyLabelMatcher[];
	// OR groups (see LabelMatcherGroups); when present they supersede labelMatchers.
	labelMatcherGroups?: LabelMatcherGroups;
	// Match every alert, ignoring name/label criteria entirely.
	matchAll?: boolean;
	addFields: AlertEnrichmentField[];
	// Links appended to matching alerts' link collection. Label and url are templated
	// like field values ({{label.<key>}} etc.); icon is a slug from the integration
	// icon set, '' for the generic link icon.
	addLinks?: AlertLink[];
	summaryTemplate?: string | null;
	// Rank: rules apply highest-priority first. When two rules set the same field the higher
	// priority wins; summary templates chain in priority order. Ties break by creation order.
	priority: number;
	// Display name of the user who created the rule / last edited it (null for legacy rows).
	createdBy?: string | null;
	lastModifiedBy?: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface AlertEnrichmentVersion {
	id: number;
	enrichmentId: number;
	version: number;
	content: AlertEnrichment;
	author: string;
	createdAt: string;
}

// Actions are reusable, user-configured integrations that can be run against an alert
// (e.g. notify a Slack/Teams channel, open a Jira ticket, or fire an arbitrary HTTP request).
// This phase only covers configuring them; wiring them to alerts comes later.
export type ActionType = 'slack' | 'teams' | 'jira' | 'http';

// The alert fields available as {{...}} template variables in every action and
// enrichment template — kept short and obvious ({{name}}, {{severity}}) because the
// person writing a template shouldn't need to learn a namespace. One list shared by
// the client's variable picker and the server's resolver context (buildAlertContext),
// which additionally exposes one `label.<key>` variable per tag on the alert (see
// alertTagTemplateVariable) and accepts `alert.*`/`alert.tags.*`/`tag.*` as aliases
// for older templates.
export const ALERT_TEMPLATE_VARIABLES = [
	'name',
	'id',
	'status',
	'type',
	'summary',
	'severity',
	'service',
	'startsAt',
	'updatedAt',
	'createdAt',
	// The same instants as the alerts table shows them to the person sending the action
	// (today → "17:15:53", older → "10/20/2026, 17:15:53", their zone and locale). The
	// bare names stay exact ISO timestamps for receivers that parse them.
	'startsAt.display',
	'updatedAt.display',
	'createdAt.display',
	'url',
	'runbookUrl',
] as const;

export const alertTagTemplateVariable = (tagKey: string): string => `label.${tagKey}`;

// {{flag.<code>}}: the flag emoji for a two-letter country code, from the code alone —
// {{flag.il}} or {{flag.IL}} is 🇮🇱 — so a template can write "IL {{flag.il}}" without
// anyone typing an emoji (Windows has no flag picker and renders them as letters anyway;
// the UI draws them as SVGs). No label is consulted.
export const FLAG_TEMPLATE_PREFIX = 'flag.';
export const flagTemplateVariable = (code: string): string => `${FLAG_TEMPLATE_PREFIX}${code.trim().toLowerCase()}`;

export const looksLikeCountryCode = (value: string): boolean => /^[A-Za-z]{2}$/.test(value.trim());

// 🇮🇱 for "IL" (case-insensitive); '' for anything that is not two letters.
const REGIONAL_INDICATOR_A = 0x1f1e6;
export const flagEmojiForCode = (value: string): string => {
	if (!looksLikeCountryCode(value)) return '';
	return String.fromCodePoint(
		...[...value.trim().toUpperCase()].map((letter) => REGIONAL_INDICATOR_A + letter.charCodeAt(0) - 65)
	);
};

// The flag a template variable names, or undefined when it is not a flag variable.
// "flag.il" -> 🇮🇱; "flag.prod" and "label.site" -> undefined.
export const flagForTemplateVariable = (variable: string): string | undefined => {
	if (!variable.startsWith(FLAG_TEMPLATE_PREFIX)) return undefined;
	const code = variable.slice(FLAG_TEMPLATE_PREFIX.length);
	return looksLikeCountryCode(code) ? flagEmojiForCode(code) : undefined;
};

export type HttpActionMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export interface SlackActionConfig {
	webhookUrl: string;
	channel?: string | null;
	messageTemplate?: string | null;
}

export interface TeamsActionConfig {
	webhookUrl: string;
	titleTemplate?: string | null;
	messageTemplate?: string | null;
}

export interface JiraActionConfig {
	baseUrl: string;
	email: string;
	apiToken: string;
	projectKey: string;
	issueType: string;
	summaryTemplate?: string | null;
	descriptionTemplate?: string | null;
}

export interface HttpEditableField {
	path: string;
	// Shown instead of the path; "Comment for the ticket" rather than "fields.comment".
	label?: string | null;
	// A larger text box, for notes rather than one-liners.
	multiline?: boolean | null;
}

export interface HttpActionConfig {
	url: string;
	method: HttpActionMethod;
	headers?: Record<string, string> | null;
	bodyTemplate?: string | null;
	// 'json': the body is a JSON template and values are inserted JSON-safely (quotes and
	// newlines in an alert's summary cannot break it); the template must parse as JSON.
	// 'text' (and actions saved before the field existed): plain substitution.
	bodyFormat?: HttpBodyFormat | null;
	// Body fields the person sending the action may change in the Send dialog (a "user
	// comment" left empty in the template, a label to override). Paths into the JSON body,
	// dotted, list items by index: "comment", "labels.site", "tags.0". Only for JSON bodies.
	editableFields?: HttpEditableField[] | null;
	// "Don't wait for a response": the run is reported successful as soon as the request
	// has been sent, without waiting for the receiver's status. For receivers that answer
	// only once their work is done. Connection errors are still reported. Default false.
	fireAndForget?: boolean | null;
}

export type ActionConfig = SlackActionConfig | TeamsActionConfig | JiraActionConfig | HttpActionConfig;

export interface Action extends MatcherCriteria {
	id: number;
	name: string;
	type: ActionType;
	config: ActionConfig;
	// With no name or label criteria, the action is offered on every alert. Otherwise,
	// names match any needle and tags match any label group (see criteriaMatchesAlert).
	labelMatchers: MutePolicyLabelMatcher[];
	createdAt: string;
	updatedAt: string;
}

// Result of running ("testing") an action against sample data.
export interface ActionTestResult {
	ok: boolean;
	statusCode?: number;
	message: string;
}

// Preview of the exact content that would be sent for an action, with templates already
// resolved against a specific alert. The editable text fields vary by action type; the
// remaining fields are read-only destination context shown to the user.
export interface SlackActionPreview {
	type: 'slack';
	message: string;
	channel?: string | null;
	webhookUrl: string;
}
export interface TeamsActionPreview {
	type: 'teams';
	title: string;
	message: string;
	webhookUrl: string;
}
export interface JiraActionPreview {
	type: 'jira';
	summary: string;
	description: string;
	baseUrl: string;
	projectKey: string;
	issueType: string;
}
export interface HttpActionPreview {
	type: 'http';
	method: HttpActionMethod;
	url: string;
	body: string;
}
export type ActionPreview = SlackActionPreview | TeamsActionPreview | JiraActionPreview | HttpActionPreview;

// User-edited text fields sent back when running an action, overriding the rendered templates.
export interface ActionOverrides {
	message?: string;
	title?: string;
	summary?: string;
	description?: string;
	body?: string;
}

// ==================== Data Retention ====================

// The data categories whose old rows can be auto-deleted by the retention job. The string
// values are stable keys used by the API and persisted config (not raw table names).
export enum RetentionResource {
	AuditLogs = 'audit_logs',
	AlertHistoryEvents = 'alert_history_events',
	AlertStatusHistory = 'alert_status_history',
	// Active (non-resolved) alerts. Aged by last-updated time, so stale alerts that never resolve
	// (e.g. a source that stopped sending) get cleaned while genuinely-active ones are spared.
	ActiveAlerts = 'active_alerts',
	ResolvedAlerts = 'archived_alerts',
	AlertComments = 'alert_comments',
	RootCauses = 'alert_root_causes',
	EnrichmentVersions = 'enrichment_versions',
}

export interface RetentionPolicy {
	resourceType: RetentionResource;
	// When enabled, rows older than retentionDays are deleted by the cleanup job.
	enabled: boolean;
	retentionDays: number;
	updatedAt: string;
}

// Org-wide daily reset (opt-in per target): at `hour` (server-local time) each enabled
// target is reset once a day — every silence clears whatever its remaining window, and/or
// every alert comment made up to that hour is deleted. Off by default.
export interface DailyResetTarget {
	enabled: boolean;
	// ISO timestamp of the daily occurrence most recently applied to this target (null if never).
	lastClearedAt: string | null;
}

export interface DailyResetSettings {
	// Hour of day (0-23, server-local time) shared by every target.
	hour: number;
	silences: DailyResetTarget;
	comments: DailyResetTarget;
}

// The one update shape shared by the API layer, hooks and BL for the daily reset;
// UpdateDailyResetSettingsSchema (schemas.ts) is its validating counterpart.
export interface DailyResetTargetUpdate {
	enabled: boolean;
}

export interface UpdateDailyResetSettings {
	hour?: number;
	silences?: DailyResetTargetUpdate;
	comments?: DailyResetTargetUpdate;
}

// ---------- Login session ----------

// Where the session length in force comes from. 'config' = config.yml auth.session_ttl or
// the AUTH_SESSION_TTL environment variable, which win over the Settings page (shown
// read-only there); 'database' = saved on the Settings page; 'default' = neither, 7h.
export type SessionSettingsSource = 'default' | 'database' | 'config';

export interface SessionSettings {
	// How long a login lasts, as written: "7h", "45m", "2d", or a number of seconds as a string.
	sessionTtl: string;
	// The same, in seconds, for display and comparison.
	sessionTtlSeconds: number;
	source: SessionSettingsSource;
	// When the page last saved it (null when it never did, or when config wins).
	updatedAt: string | null;
}

// The one update shape shared by the API layer, hooks and BL; UpdateSessionSettingsSchema
// (schemas.ts) is its validating counterpart. The value is parsed server-side with the
// same rule as the config file.
export interface UpdateSessionSettings {
	sessionTtl: string;
}

// ---------- AI (BYOK) configuration ----------

// Bedrock is the first (and so far only) provider: a single Bedrock API key sent as a
// bearer token to the Converse REST API — no AWS SDK, no IAM keypair signing. More
// providers/auth modes can join the union later.
export type AiProvider = 'bedrock';

// What the API returns about the AI configuration. The key itself NEVER leaves the
// server — only whether one is stored.
export interface AiConfig {
	provider: AiProvider;
	// AWS region the Bedrock runtime endpoint lives in (e.g. us-east-1).
	region: string;
	// Bedrock model id or inference profile (e.g. anthropic.claude-sonnet-4-5-20250929-v1:0).
	modelId: string;
	// Custom endpoint URL (e.g. a LiteLLM proxy). When set, overrides the default
	// Bedrock runtime URL derived from the region.
	baseUrl: string;
	enabled: boolean;
	hasApiKey: boolean;
	updatedAt: string | null;
}

// The one update shape shared by the API layer, hooks and BL; UpdateAiConfigSchema
// (schemas.ts) is its validating counterpart. `apiKey` semantics: undefined = keep the
// stored key, a string = replace it, null = delete it.
export interface UpdateAiConfig {
	region?: string;
	modelId?: string;
	baseUrl?: string;
	apiKey?: string | null;
	enabled?: boolean;
}

// Natural-language -> filter: the model translates a phrase like "critical prod
// alerts nobody owns from the last hour" into the dashboard's own filter record.
// The server validates every field and value against the live facet vocabulary, so a
// hallucinated value can never reach the query engine.
export interface AiFilterResult {
	// The dashboard filter record shape (tagKey:<key> keys, !field exclusions).
	filters: Record<string, string[]>;
	// Free-text search for anything the structured filters can't express (alert names).
	search?: string;
	// Rolling window in minutes; the client maps it onto its nearest time preset.
	lastMinutes?: number;
	// One short sentence the UI shows so the user can sanity-check the interpretation.
	explanation: string;
}

// What any authenticated user may know about AI: whether features are on. Admins get
// the full config through /ai/config; this never carries configuration details.
export interface AiStatus {
	enabled: boolean;
}

// Result of the Test Connection button: one real (tiny) Converse call to Bedrock.
export interface AiTestResult {
	ok: boolean;
	latencyMs: number;
	modelId: string;
	// On success: the model's reply text (proof the round trip worked). On failure: the
	// error Bedrock returned, so the user can tell a bad key from a bad model id.
	message: string;
}

// Directory (LDAP) login settings as the Settings page sees them. The service-account
// password is write-only: only whether one is stored comes back.
export type LdapSettingsSource = 'database' | 'config';

export interface LdapRoleGroups {
	admin: string[];
	editor: string[];
	operation: string[];
	viewer: string[];
}

export interface LdapSettings {
	// 'config' = set in config.yml / LDAP_* environment variables, which win over the
	// Settings page; the page then shows them read-only.
	source: LdapSettingsSource;
	// Switched on (saved intent).
	enabled: boolean;
	// Why a switched-on config is NOT in effect (e.g. the saved password no longer
	// decrypts); empty when LDAP login works as configured or is off.
	problems: string[];
	url: string;
	startTls: boolean;
	bindDn: string;
	hasBindPassword: boolean;
	searchBase: string;
	searchFilter: string;
	// The attribute that holds the login name (uid; sAMAccountName on Active Directory).
	usernameAttribute: string;
	emailAttribute: string;
	nameAttribute: string;
	groupsAttribute: string;
	groupSearchBase: string;
	groupSearchFilter: string;
	roleMapping: LdapRoleGroups;
	// Role for users in none of the mapped groups; null = refuse them.
	defaultRole: Role | null;
	timeoutMs: number;
	loginMaxFailures: number;
	tlsRejectUnauthorized: boolean;
	// PEM of the CA that signed the directory's certificate (for a private CA).
	tlsCaCert: string;
	updatedAt: string | null;
}

export interface UpdateLdapSettings {
	enabled?: boolean;
	url?: string;
	startTls?: boolean;
	bindDn?: string;
	// undefined keeps the stored password, null removes it, a string replaces it.
	bindPassword?: string | null;
	searchBase?: string;
	searchFilter?: string;
	usernameAttribute?: string;
	emailAttribute?: string;
	nameAttribute?: string;
	groupsAttribute?: string;
	groupSearchBase?: string;
	groupSearchFilter?: string;
	roleMapping?: LdapRoleGroups;
	defaultRole?: Role | null;
	timeoutMs?: number;
	loginMaxFailures?: number;
	tlsRejectUnauthorized?: boolean;
	tlsCaCert?: string;
}

export interface LdapTestRequest {
	// Optional: look this user up too — a username or an email — and show the role they
	// would get (no password is needed or checked). `email` is the old name of the field.
	login?: string;
	email?: string;
	// Optional: unsaved edits from the Settings page, laid over the stored settings for
	// this test only. Nothing is saved. Omitted = test the settings as saved.
	settings?: UpdateLdapSettings;
}

export type LdapTestStepName = 'connect' | 'service_bind' | 'search_base' | 'user_lookup';

export interface LdapTestStep {
	step: LdapTestStepName;
	ok: boolean;
	message: string;
}

export interface LdapTestUser {
	dn: string;
	fullName: string;
	groups: string[];
	// null = in none of the mapped groups and no default role: this user would be refused.
	role: Role | null;
}

export interface LdapTestResult {
	ok: boolean;
	latencyMs: number;
	steps: LdapTestStep[];
	user: LdapTestUser | null;
}

export interface RetentionConfig {
	// How often the cleanup job runs.
	cleanupIntervalHours: number;
	// When true, run VACUUM after a cleanup that deleted rows, to return freed disk space to the
	// OS (plain DELETE only frees pages inside the file for reuse — the file never shrinks).
	vacuumAfterCleanup: boolean;
	// ISO timestamp of the last completed cleanup run (null if never run).
	lastRunAt: string | null;
}

export interface RetentionSettings {
	config: RetentionConfig;
	policies: RetentionPolicy[];
}

// Result of a cleanup run: how many rows were deleted per resource, and whether the file was
// compacted afterwards.
export interface RetentionRunResult {
	ranAt: string;
	deleted: Partial<Record<RetentionResource, number>>;
	vacuumed: boolean;
}

// ---- Alert callbacks ----
// An outbound HTTP request sent AFTER a user changes an alert (silence, resolve, assign,
// comment, …). Each callback subscribes to a set of events; every event mirrors one
// entry the change writes to the alert's history timeline, so "what fires a callback"
// and "what shows in History" are the same list. Automatic changes (a source reporting
// recovery, a silence expiring, the daily reset) never fire a callback. Delivery happens
// after the change is committed and never delays the request that made it.
export const ALERT_CALLBACK_EVENTS = [
	'silenced',
	'unsilenced',
	'resolved',
	'unresolved',
	'owner_assigned',
	'owner_unassigned',
	'comment_added',
	'action_run',
	'deleted',
] as const;

export type AlertCallbackEvent = (typeof ALERT_CALLBACK_EVENTS)[number];

export const ALERT_CALLBACK_EVENT_LABELS: Record<AlertCallbackEvent, string> = {
	silenced: 'Silenced',
	unsilenced: 'Unsilenced',
	resolved: 'Resolved',
	unresolved: 'Moved back to firing',
	owner_assigned: 'Owner assigned',
	owner_unassigned: 'Owner removed',
	comment_added: 'Comment added',
	action_run: 'Action run',
	deleted: 'Resolved alert deleted',
};

export type AlertCallbackMethod = 'POST' | 'PUT';

export type AlertCallbackDeliveryStatus = 'success' | 'error';

export interface AlertCallback {
	id: number;
	name: string;
	url: string;
	method: AlertCallbackMethod;
	// Sent on every request, after the defaults (Content-Type, X-OpsiMate-*). The place
	// for a receiver's auth token.
	headers: Record<string, string> | null;
	// Optional replacement for the JSON payload, with {{...}} variables (see
	// ALERT_CALLBACK_TEMPLATE_VARIABLES). Null sends the AlertCallbackPayload as JSON.
	bodyTemplate: string | null;
	events: AlertCallbackEvent[];
	// Off until an admin switches it on: a freshly created callback never sends.
	enabled: boolean;
	lastStatus: AlertCallbackDeliveryStatus | null;
	lastError: string | null;
	lastSentAt: string | null;
	createdAt: string;
	updatedAt: string;
}

// The secret signs every request: X-OpsiMate-Signature: sha256=<hex HMAC-SHA256 of
// "<timestamp>.<body>">. It comes back from create and from a rotation — the moments
// an admin has to copy it — and never from list or get.
export interface AlertCallbackWithSecret extends AlertCallback {
	secret: string;
}

// Who made the change. The id is a user id when the request carried one (JWT), null for
// an API-token caller.
export interface AlertCallbackActor {
	id: string | null;
	name: string | null;
}

// Event-specific extras. Every key is optional: a silence carries silencedUntil and
// maybe a comment, an assignment carries the owner, an action run its name and outcome.
export interface AlertCallbackDetails {
	silencedUntil?: string | null;
	comment?: string | null;
	ownerId?: string | null;
	ownerName?: string | null;
	actionName?: string | null;
	// action_run: whether the run succeeded (for an HTTP action that sends without
	// waiting for a response: that the request went out).
	ok?: boolean;
}

// What a receiver gets. One shape for single and bulk changes: `alerts` holds one
// alert for a single action and the affected alerts for a bulk action (`bulk: true`),
// so a bulk silence of 150 alerts is one request, not 150. A request carries at most
// 200 alerts: a larger bulk arrives as several requests, in order, each `bulk: true`
// with the same event, actor and details.
export interface AlertCallbackPayload {
	event: AlertCallbackEvent;
	timestamp: string;
	actor: AlertCallbackActor;
	alerts: Alert[];
	details: AlertCallbackDetails;
	bulk: boolean;
}

export interface AlertCallbackTestResult {
	ok: boolean;
	statusCode?: number;
	message: string;
}

// Variables a body template can use, on top of the alert variables shared with actions
// (ALERT_TEMPLATE_VARIABLES, taken from the first alert of the payload).
export const ALERT_CALLBACK_TEMPLATE_VARIABLES = [
	'event',
	'timestamp',
	'actor.name',
	'actor.id',
	'count',
	'alertIds',
	'payload',
] as const;
