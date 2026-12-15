import {
	Alert,
	AlertBulkActionRequest,
	AlertCallback,
	AlertCallbackWithSecret,
	AlertEnrichment,
	AlertEnrichmentVersion,
	ROOT_CAUSE_RATING_COMMENT_MAX,
	UpdateAiConfig,
	LdapSettings,
	LdapTestRequestSchema,
	UpdateLdapSettingsSchema,
	AlertHistoryData,
	AlertHistoryEventType,
	AlertStatus,
	HttpActionConfig,
	JiraActionConfig,
	OncallTeam,
	SlackActionConfig,
	TeamsActionConfig,
	applyAlertListQuery,
	computeAlertAnalytics,
	AlertFacetsWindow,
	computeAlertFacets,
	computeAlertGroupSummaries,
	EpisodeRow,
	UserEventRow,
	AUTO_FIX_RESOLVE_REFUSED,
	isAutoFixed,
} from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { getPlaygroundUser, OncallTeamState, playgroundState, randomId } from './state';

const API_BASE = '*/api/v1';

// The preview handler reads whichever template fields the action's type carries; a
// Partial over every config shape types that lookup without narrowing the union.
type AnyActionConfig = Partial<SlackActionConfig & TeamsActionConfig & JiraActionConfig & HttpActionConfig>;

const nowIso = () => new Date().toISOString();

const PLAYGROUND_ACTOR = getPlaygroundUser().fullName;
const SECONDARY_ACTOR = 'Dana Cohen';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const createEnrichmentVersion = (enrichment: AlertEnrichment, version: number): AlertEnrichmentVersion => ({
	id: randomId(),
	enrichmentId: enrichment.id,
	version,
	content: structuredClone(enrichment),
	author: enrichment.lastModifiedBy ?? enrichment.createdBy ?? PLAYGROUND_ACTOR,
	createdAt: enrichment.updatedAt,
});

const hashAlertId = (id: string): number => {
	let h = 0;
	for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
	return h;
};

// Deterministic, time-spread base history per alert so the timeline is rich and the time
// filter is demonstrable: events range from ~25 minutes ago to ~2 weeks ago.
const generateBaseHistory = (alertId: string): AlertHistoryData[] => {
	const now = Date.now();
	const h = hashAlertId(alertId);
	const actionName = ['Notify #oncall', 'Post to Teams', 'Open Jira incident'][h % 3];
	return [
		{
			date: new Date(now - (25 + (h % 20)) * MINUTE).toISOString(),
			eventType: AlertHistoryEventType.ACTION_RUN,
			actorName: PLAYGROUND_ACTOR,
			description: `Ran action "${actionName}"`,
		},
		{
			date: new Date(now - 5 * HOUR).toISOString(),
			eventType: AlertHistoryEventType.OWNER_ASSIGNED,
			actorName: PLAYGROUND_ACTOR,
			description: `Assigned to ${PLAYGROUND_ACTOR}`,
		},
		{
			date: new Date(now - 26 * HOUR).toISOString(),
			eventType: AlertHistoryEventType.STATUS_CHANGED,
			status: AlertStatus.FIRING,
			description: 'Alert started firing',
		},
		{
			date: new Date(now - 3 * DAY).toISOString(),
			eventType: AlertHistoryEventType.SILENCED,
			actorName: SECONDARY_ACTOR,
			description: 'Alert silenced',
		},
		{
			date: new Date(now - 9 * DAY).toISOString(),
			eventType: AlertHistoryEventType.OWNER_UNASSIGNED,
			actorName: SECONDARY_ACTOR,
			description: 'Owner removed',
		},
		{
			date: new Date(now - 14 * DAY).toISOString(),
			eventType: AlertHistoryEventType.STATUS_CHANGED,
			status: AlertStatus.RESOLVED,
			description: 'Alert resolved',
		},
	];
};

// Deterministic episode history per alert for the Insights demo: a few past
// firing→resolved cycles spread over the last ~10 weeks (hash-staggered durations
// and gaps so MTTR/MTBF/peak-hours have real variety), ending in the alert's
// CURRENT state so the analytics agree with what the table shows.
const generateEpisodeRows = (alert: Alert, active: boolean): EpisodeRow[] => {
	const h = hashAlertId(alert.id);
	const now = Date.now();
	const rows: EpisodeRow[] = [];
	let cursor = now - (30 + (h % 40)) * DAY;
	const cycles = 2 + (h % 4);
	for (let i = 0; i < cycles && cursor < now - 2 * DAY; i++) {
		const durationMs = (20 + ((h >> (i + 2)) % 420)) * MINUTE;
		rows.push({ alertId: alert.id, status: 'firing', at: new Date(cursor).toISOString() });
		rows.push({ alertId: alert.id, status: 'resolved', at: new Date(cursor + durationMs).toISOString() });
		cursor += (2 + ((h >> i) % 8)) * DAY + (h % 24) * HOUR;
	}
	if (active) {
		rows.push({ alertId: alert.id, status: 'firing', at: alert.startsAt });
	} else {
		const start = now - (1 + (h % 5)) * DAY;
		rows.push({ alertId: alert.id, status: 'firing', at: new Date(start).toISOString() });
		rows.push({
			alertId: alert.id,
			status: 'resolved',
			at: new Date(start + (30 + (h % 300)) * MINUTE).toISOString(),
		});
	}
	return rows;
};

// Human actions feeding MTTA/top-responders: the generated base history's actor
// events plus everything the user did live in the sandbox.
const analyticsEvents = (alerts: Alert[]): UserEventRow[] => {
	const rows: UserEventRow[] = [];
	for (const alert of alerts) {
		const events = [...generateBaseHistory(alert.id), ...(playgroundState.alertHistoryEvents[alert.id] ?? [])];
		for (const event of events) {
			if (!event.actorName) continue;
			rows.push({ alertId: alert.id, at: event.date, actorName: event.actorName });
		}
	}
	return rows;
};

// Appends a live event to an alert's history (newest first).
const pushAlertEvent = (alertId: string, event: AlertHistoryData): void => {
	if (!playgroundState.alertHistoryEvents[alertId]) {
		playgroundState.alertHistoryEvents[alertId] = [];
	}
	playgroundState.alertHistoryEvents[alertId].unshift(event);
};

const ownerNameById = (ownerId: string | null): string => {
	if (!ownerId) return 'someone';
	return playgroundState.users.find((u) => u.id === ownerId)?.fullName ?? `user #${ownerId}`;
};

const recordOwnerEvent = (ownerId: string | null): AlertHistoryData => ({
	date: nowIso(),
	eventType: ownerId ? AlertHistoryEventType.OWNER_ASSIGNED : AlertHistoryEventType.OWNER_UNASSIGNED,
	actorName: PLAYGROUND_ACTOR,
	description: ownerId ? `Assigned to ${ownerNameById(ownerId)}` : 'Owner removed',
});

const isPlaygroundModeFromEnv = (): boolean => {
	if (typeof window === 'undefined') return false;
	return import.meta.env.VITE_PLAYGROUND_MODE === 'true';
};

const shouldBlockWriteOperation = (): boolean => {
	return isPlaygroundModeFromEnv();
};

// Mirrors the server's enrichment matching so the demo can show which rules decorated an alert.
const withAppliedEnrichments = <T extends { alertName?: string; tags?: Record<string, string> }>(alert: T): T => {
	const applied = playgroundState.enrichments
		.filter((e) => {
			const hasName = !!e.nameContains && e.nameContains.trim().length > 0;
			const matchers = e.labelMatchers ?? [];
			if (!hasName && matchers.length === 0) return false;
			if (hasName && !alert.alertName?.toLowerCase().includes(e.nameContains!.trim().toLowerCase())) {
				return false;
			}
			return matchers.every((m) => alert.tags?.[m.key] === m.value);
		})
		.map((e) => ({ id: e.id, name: e.name }));
	return applied.length > 0 ? { ...alert, appliedEnrichments: applied } : alert;
};

// Mirrors the server's rotation arithmetic: every rotationIntervalDays since the anchor,
// the on-call duty shifts one place down the member list, wrapping around.
const toOncallTeam = (team: OncallTeamState): OncallTeam => {
	const interval = team.rotationIntervalDays ?? 0;
	const count = team.userIds.length;
	let shift = 0;
	let nextRotationAt: string | null = null;
	if (interval > 0 && count > 0) {
		const anchorMs = new Date(team.rotationAnchor).getTime();
		const elapsed = Math.max(0, Date.now() - anchorMs);
		const periods = Math.floor(elapsed / (interval * DAY));
		shift = periods % count;
		nextRotationAt = new Date(anchorMs + (periods + 1) * interval * DAY).toISOString();
	}
	const members = team.userIds.map((userId, position) => {
		const user = playgroundState.users.find((u) => u.id === userId);
		return {
			userId,
			fullName: user?.fullName ?? `user #${userId}`,
			username: user?.username ?? `user${userId}`,
			email: user?.email ?? null,
			phoneNumber: user?.phoneNumber ?? null,
			priority: ((position - shift + count) % count) + 1,
		};
	});
	members.sort((a, b) => a.priority - b.priority);
	return {
		id: team.id,
		name: team.name,
		rotationIntervalDays: team.rotationIntervalDays,
		rotationAnchor: team.rotationAnchor,
		members,
		nextRotationAt,
	};
};

// Newest comment text per alert (the optional "Last Comment" column) — mirrors the
// server attaching it to every alerts listing.
const withLastComment = <T extends { id: string }>(alert: T): T & { lastComment: string | null } => {
	const comments = playgroundState.alertComments.filter((c) => c.alertId === alert.id);
	const newest = comments.length > 0 ? comments[comments.length - 1] : null;
	return { ...alert, lastComment: newest?.comment ?? null };
};

// Mirrors the server's facets param contract: malformed JSON is a 400, and an explicit
// fields list is honored, so the playground can't drift from production behavior.
interface FacetsParams {
	filters: Record<string, string[]>;
	fields?: string[];
	window: AlertFacetsWindow;
}

const parseFacetsParams = (url: URL): FacetsParams | null => {
	try {
		const filters = JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, string[]>;
		const rawFields = url.searchParams.get('fields');
		const fields = rawFields ? (JSON.parse(rawFields) as string[]) : undefined;
		const window = { from: url.searchParams.get('from'), to: url.searchParams.get('to') };
		return { filters, fields, window };
	} catch {
		return null;
	}
};

// Mirrors the server's group-summaries contract: the FULL query (filters, time window,
// search) constrains the summarized set — exactly what applyAlertListQuery does server-
// side — and malformed JSON is a 400.
const mockGroupSummaries = (request: Request, alerts: Alert[]) => {
	const url = new URL(request.url);
	try {
		const groupBy = JSON.parse(url.searchParams.get('groupBy') ?? '[]') as string[];
		const filters = JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, string[]>;
		const timeZone = url.searchParams.get('timeZone') ?? undefined;
		const { items } = applyAlertListQuery(alerts, playgroundState.users, {
			filters,
			from: url.searchParams.get('from'),
			to: url.searchParams.get('to'),
			search: url.searchParams.get('search') ?? undefined,
		});
		return HttpResponse.json({
			success: true,
			data: { groups: computeAlertGroupSummaries(items, groupBy, playgroundState.users, timeZone) },
		});
	} catch {
		return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
	}
};

// The playground's single-alert mutations, shared by the per-alert routes and the bulk
// route so both paths change state identically (mirrors the server, where the bulk
// endpoint loops the same single-alert methods the individual routes use). Each returns
// the mutated alert (or true for pure side-effects), null/false when the id is unknown.

const silencePlaygroundAlert = (alertId: string, silencedUntil: string | null, comment?: string) => {
	const alert = playgroundState.alerts.find((a) => a.id === alertId);
	if (!alert) return null;
	// silencedUntil is always overwritten so re-silencing restarts the timer; the
	// optional note becomes a regular comment.
	const silenceComment = typeof comment === 'string' ? comment.trim() : '';
	alert.isSilenced = true;
	alert.silencedUntil = silencedUntil;
	alert.updatedAt = nowIso();
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.SILENCED,
		actorName: PLAYGROUND_ACTOR,
		description: alert.silencedUntil ? `Alert silenced until ${alert.silencedUntil}` : 'Alert silenced',
	});
	// The silencer takes ownership of the alert (mirrors the server).
	alert.ownerId = getPlaygroundUser().id;
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.OWNER_ASSIGNED,
		actorName: PLAYGROUND_ACTOR,
		description: `Assigned to ${PLAYGROUND_ACTOR}`,
	});
	if (silenceComment) {
		playgroundState.alertComments.push({
			id: `comment-${randomId()}`,
			alertId,
			userId: getPlaygroundUser().id,
			comment: silenceComment,
			createdAt: nowIso(),
			updatedAt: nowIso(),
		});
	}
	return alert;
};

const unsilencePlaygroundAlert = (alertId: string) => {
	const alert = playgroundState.alerts.find((a) => a.id === alertId);
	if (!alert) return null;
	alert.isSilenced = false;
	alert.silencedUntil = null;
	alert.updatedAt = nowIso();
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.UNSILENCED,
		actorName: PLAYGROUND_ACTOR,
		description: 'Alert unsilenced',
	});
	return alert;
};

const assignPlaygroundAlertOwner = (alertId: string, ownerId: string | null) => {
	const alert = playgroundState.alerts.find((a) => a.id === alertId);
	if (!alert) return null;
	alert.ownerId = ownerId;
	alert.updatedAt = nowIso();
	pushAlertEvent(alertId, recordOwnerEvent(ownerId));
	return alert;
};

// The playground's user is a person: like the server, it refuses to resolve an alert its
// source fixes on its own — the whole request, 409, naming the alerts.
const autoFixRefusal = (alertIds: string[]) => {
	const ids = new Set(alertIds);
	const autoFixed = playgroundState.alerts.filter((a) => ids.has(a.id) && isAutoFixed(a)).map((a) => a.id);
	if (autoFixed.length === 0) return null;
	return HttpResponse.json(
		{ success: false, error: AUTO_FIX_RESOLVE_REFUSED, autoFixedAlertIds: autoFixed },
		{ status: 409 }
	);
};

const resolvePlaygroundAlert = (alertId: string, comment?: string): boolean => {
	const alertIndex = playgroundState.alerts.findIndex((a) => a.id === alertId);
	if (alertIndex === -1) return false;
	const resolveComment = typeof comment === 'string' ? comment.trim() : '';
	const alert = { ...playgroundState.alerts[alertIndex] };
	// Resolving pins the status and clears silence — an alert is either silenced or
	// resolved, never both.
	alert.status = AlertStatus.RESOLVED;
	alert.isSilenced = false;
	alert.silencedUntil = null;
	alert.updatedAt = nowIso();
	// The resolver takes ownership of the alert (mirrors the server).
	alert.ownerId = getPlaygroundUser().id;
	playgroundState.alerts.splice(alertIndex, 1);
	playgroundState.resolvedAlerts.unshift(alert);
	// The playground "Resolve" action is always a manual resolve by the playground user.
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.RESOLVED,
		actorName: PLAYGROUND_ACTOR,
		description: 'Alert resolved manually',
	});
	if (resolveComment) {
		playgroundState.alertComments.push({
			id: `comment-${randomId()}`,
			alertId,
			userId: getPlaygroundUser().id,
			comment: resolveComment,
			createdAt: nowIso(),
			updatedAt: nowIso(),
		});
	}
	return true;
};

const commentPlaygroundAlert = (alertId: string, comment: string): boolean => {
	if (!playgroundState.alerts.some((a) => a.id === alertId)) return false;
	playgroundState.alertComments.push({
		id: `comment-${randomId()}`,
		alertId,
		userId: getPlaygroundUser().id,
		comment,
		createdAt: nowIso(),
		updatedAt: nowIso(),
	});
	return true;
};

// Mirrors the server's routing: any query param present means the caller speaks the
// list-query contract and gets a filtered/sorted/paged response with a true total;
// none means the legacy full-list response.
const mockAlertsList = (request: Request, alerts: Alert[]) => {
	const url = new URL(request.url);
	const hasQueryParams = ['filters', 'from', 'to', 'search', 'sort', 'dir', 'limit', 'cursor'].some(
		(key) => url.searchParams.get(key) !== null
	);
	if (!hasQueryParams) {
		return HttpResponse.json({ success: true, data: { alerts } });
	}
	try {
		const rawLimit = url.searchParams.get('limit');
		// The server 400s on a non-numeric limit; NaN here would silently slice to an
		// empty page instead.
		if (rawLimit != null && !Number.isFinite(Number(rawLimit))) {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		const { items, total, nextCursor } = applyAlertListQuery(alerts, playgroundState.users, {
			filters: JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, string[]>,
			from: url.searchParams.get('from'),
			to: url.searchParams.get('to'),
			search: url.searchParams.get('search') ?? undefined,
			sort: url.searchParams.get('sort') ?? undefined,
			dir: (url.searchParams.get('dir') as 'asc' | 'desc' | null) ?? undefined,
			limit: rawLimit != null ? Number(rawLimit) : undefined,
			cursor: url.searchParams.get('cursor') ?? undefined,
		});
		return HttpResponse.json({ success: true, data: { alerts: items, total, nextCursor } });
	} catch {
		return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
	}
};

const ldapSettingsState: LdapSettings = {
	source: 'database',
	enabled: false,
	problems: [],
	url: '',
	startTls: false,
	bindDn: '',
	hasBindPassword: false,
	searchBase: '',
	searchFilter: '(|(uid={{login}})(mail={{login}}))',
	usernameAttribute: 'uid',
	emailAttribute: 'mail',
	nameAttribute: 'displayName',
	groupsAttribute: 'memberOf',
	groupSearchBase: '',
	groupSearchFilter: '(member={{dn}})',
	roleMapping: { admin: [], editor: [], operation: [], viewer: [] },
	defaultRole: null,
	timeoutMs: 5000,
	loginMaxFailures: 5,
	tlsRejectUnauthorized: true,
	tlsCaCert: '',
	updatedAt: null,
};

// In-memory AI (BYOK) config for the playground: same masking contract as the server —
// the key is write-only, GET only reports that one exists.
const aiConfigState = {
	region: 'us-east-1',
	modelId: '',
	hasApiKey: false,
	enabled: false,
	updatedAt: null as string | null,
};

interface AiFilterRequestBody {
	query?: string;
}

interface RateRootCauseBody {
	rating?: unknown;
	comment?: unknown;
}

export const handlers = [
	// ==================== AI (BYOK) ====================
	http.get(`${API_BASE}/ai/config`, () => {
		return HttpResponse.json({ success: true, data: { provider: 'bedrock', ...aiConfigState } });
	}),

	http.put(`${API_BASE}/ai/config`, async ({ request }) => {
		const body = (await request.json().catch(() => ({}))) as UpdateAiConfig;
		if (body.region !== undefined) aiConfigState.region = body.region;
		if (body.modelId !== undefined) aiConfigState.modelId = body.modelId;
		if (body.apiKey !== undefined) aiConfigState.hasApiKey = body.apiKey !== null;
		if (body.enabled !== undefined) aiConfigState.enabled = body.enabled;
		aiConfigState.updatedAt = nowIso();
		return HttpResponse.json({ success: true, data: { provider: 'bedrock', ...aiConfigState } });
	}),

	http.get(`${API_BASE}/ai/status`, () => {
		return HttpResponse.json({
			success: true,
			data: { enabled: aiConfigState.enabled && aiConfigState.hasApiKey && aiConfigState.modelId.length > 0 },
		});
	}),

	// Keyword-matched stand-in for the NL->filter translation, so the playground can
	// demo the flow without Bedrock.
	http.post(`${API_BASE}/ai/filter`, async ({ request }) => {
		if (!(aiConfigState.enabled && aiConfigState.hasApiKey && aiConfigState.modelId.length > 0)) {
			return HttpResponse.json(
				{ success: false, error: 'AI features are not enabled. Configure a Bedrock key in Settings → AI.' },
				{ status: 409 }
			);
		}
		const { query = '' } = (await request.json().catch(() => ({}))) as AiFilterRequestBody;
		const q = query.toLowerCase();
		const filters: Record<string, string[]> = {};
		if (q.includes('critical')) filters.severity = ['Critical'];
		else if (q.includes('warning')) filters.severity = ['Warning'];
		if (q.includes('unassigned') || q.includes('nobody') || q.includes('no owner')) filters.owner = ['Unassigned'];
		if (q.includes('prod')) filters['tagKey:env'] = ['prod'];
		const lastMinutes = q.includes('hour') ? 60 : q.includes('today') ? 1440 : undefined;
		return HttpResponse.json({
			success: true,
			data: {
				filters,
				...(lastMinutes ? { lastMinutes } : {}),
				explanation: 'Playground interpretation of your request.',
			},
		});
	}),

	http.post(`${API_BASE}/ai/test`, () => {
		// The playground never talks to Bedrock; it demonstrates both outcomes instead.
		const ok = aiConfigState.hasApiKey && aiConfigState.modelId.length > 0;
		return HttpResponse.json({
			success: true,
			data: {
				ok,
				latencyMs: ok ? 420 : 0,
				modelId: aiConfigState.modelId,
				message: ok ? 'ok (playground stub)' : 'No API key is configured yet.',
			},
		});
	}),

	// ==================== LDAP ====================
	// The playground has no directory: settings persist in memory and the test explains that.
	http.get(`${API_BASE}/ldap/settings`, () => {
		return HttpResponse.json({ success: true, data: ldapSettingsState });
	}),

	// Validated like the server does, so the page's field-level errors can be seen here.
	http.put(`${API_BASE}/ldap/settings`, async ({ request }) => {
		const parsed = UpdateLdapSettingsSchema.safeParse(await request.json().catch(() => ({})));
		if (!parsed.success) {
			return HttpResponse.json(
				{ success: false, error: 'Validation error', details: parsed.error.issues },
				{ status: 400 }
			);
		}
		const { bindPassword, ...rest } = parsed.data;
		Object.assign(ldapSettingsState, rest);
		if (bindPassword !== undefined) ldapSettingsState.hasBindPassword = bindPassword !== null;
		ldapSettingsState.updatedAt = nowIso();
		return HttpResponse.json({ success: true, data: ldapSettingsState });
	}),

	http.post(`${API_BASE}/ldap/test`, async ({ request }) => {
		const parsed = LdapTestRequestSchema.safeParse(await request.json().catch(() => ({})));
		if (!parsed.success) {
			return HttpResponse.json(
				{ success: false, error: 'Validation error', details: parsed.error.issues },
				{ status: 400 }
			);
		}
		// Unsaved edits are tested as the server would: laid over what is stored.
		const tested = { ...ldapSettingsState, ...parsed.data.settings };
		const step =
			!tested.url || !tested.searchBase
				? { step: 'connect', ok: false, message: 'Enter a server URL and a search base first.' }
				: { step: 'connect', ok: false, message: 'The playground has no directory server to connect to.' };
		return HttpResponse.json({ success: true, data: { ok: false, latencyMs: 0, steps: [step], user: null } });
	}),

	// ==================== ALERTS ====================
	http.get(`${API_BASE}/alerts`, ({ request }) => {
		// Timed silences expire lazily on read (mirrors the server sweep).
		const now = nowIso();
		for (const alert of playgroundState.alerts) {
			if (alert.isSilenced && alert.silencedUntil && alert.silencedUntil <= now) {
				alert.isSilenced = false;
				alert.silencedUntil = null;
				pushAlertEvent(alert.id, {
					date: now,
					eventType: AlertHistoryEventType.UNSILENCED,
					description: 'Silence expired',
				});
			}
		}
		return mockAlertsList(request, playgroundState.alerts.map(withAppliedEnrichments).map(withLastComment));
	}),

	http.get(`${API_BASE}/alerts/groups`, ({ request }) =>
		mockGroupSummaries(request, playgroundState.alerts.map(withAppliedEnrichments).map(withLastComment))
	),

	http.get(`${API_BASE}/alerts/resolved/groups`, ({ request }) =>
		mockGroupSummaries(request, playgroundState.resolvedAlerts.map(withLastComment))
	),

	http.get(`${API_BASE}/alerts/facets`, ({ request }) => {
		const url = new URL(request.url);
		const params = parseFacetsParams(url);
		if (!params) return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		const alerts = playgroundState.alerts.map(withAppliedEnrichments).map(withLastComment);
		return HttpResponse.json({
			success: true,
			data: computeAlertFacets(alerts, params.filters, params.fields, playgroundState.users, params.window),
		});
	}),

	http.get(`${API_BASE}/alerts/resolved/facets`, ({ request }) => {
		const url = new URL(request.url);
		const params = parseFacetsParams(url);
		if (!params) return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		const alerts = playgroundState.resolvedAlerts.map(withLastComment);
		return HttpResponse.json({
			success: true,
			data: computeAlertFacets(alerts, params.filters, params.fields, playgroundState.users, params.window),
		});
	}),

	http.get(`${API_BASE}/alerts/resolved`, ({ request }) => {
		return mockAlertsList(request, playgroundState.resolvedAlerts.map(withLastComment));
	}),

	// The Insights page: the REAL analytics engine (shared with the server) over
	// deterministic episode histories derived from the mock alerts, so every chart
	// and metric behaves exactly like production.
	http.get(`${API_BASE}/alerts/analytics`, ({ request }) => {
		const url = new URL(request.url);
		// Mirror the server's zod schema: a PRESENT but malformed bound (or an
		// inverted window) is a 400, never silently patched; only an ABSENT `to`
		// defaults to now.
		const from = url.searchParams.get('from');
		const toParam = url.searchParams.get('to');
		const invalidBound = (value: string | null) => value !== null && Number.isNaN(Date.parse(value));
		if (invalidBound(from) || invalidBound(toParam)) {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		const to = toParam ?? nowIso();
		if (from && Date.parse(from) > Date.parse(to)) {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		const timeZone = url.searchParams.get('tz') ?? undefined;
		const tagKey = url.searchParams.get('tagKey') ?? undefined;
		// lastComment rides along like on the server's snapshots, so a dashboard
		// whose search matches only a comment scopes analytics like the lists.
		const activeAlerts = playgroundState.alerts.map(withAppliedEnrichments).map(withLastComment);
		const resolvedAlerts = playgroundState.resolvedAlerts.map(withLastComment);

		// Dashboard scoping: same filter/search semantics as the list endpoints.
		let allowedAlertIds: Set<string> | undefined;
		try {
			const filters = JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, string[]>;
			const search = url.searchParams.get('search') ?? undefined;
			if (Object.keys(filters).length > 0 || search?.trim()) {
				const { items } = applyAlertListQuery([...activeAlerts, ...resolvedAlerts], playgroundState.users, {
					filters,
					search,
				});
				allowedAlertIds = new Set(items.map((a) => a.id));
			}
		} catch {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}

		const episodes = [
			...activeAlerts.flatMap((alert) => generateEpisodeRows(alert, true)),
			...resolvedAlerts.flatMap((alert) => generateEpisodeRows(alert, false)),
		];
		return HttpResponse.json({
			success: true,
			data: computeAlertAnalytics({
				episodes,
				events: analyticsEvents([...activeAlerts, ...resolvedAlerts]),
				activeAlerts,
				resolvedAlerts,
				from,
				to,
				timeZone,
				allowedAlertIds,
				tagKey,
			}),
		});
	}),

	http.patch(`${API_BASE}/alerts/:alertId/silence`, async ({ params, request }) => {
		// Optional duration + note in the body (mirrors the server).
		const body = (await request.json().catch(() => null)) as {
			silencedUntil?: string | null;
			comment?: string;
		} | null;
		const alert = silencePlaygroundAlert(params.alertId as string, body?.silencedUntil ?? null, body?.comment);
		if (!alert) {
			return HttpResponse.json({ success: false, error: 'Alert not found' }, { status: 404 });
		}
		return HttpResponse.json({ success: true, data: { alert } });
	}),

	http.patch(`${API_BASE}/alerts/:alertId/unsilence`, ({ params }) => {
		const alert = unsilencePlaygroundAlert(params.alertId as string);
		if (!alert) {
			return HttpResponse.json({ success: false, error: 'Alert not found' }, { status: 404 });
		}
		return HttpResponse.json({ success: true, data: { alert } });
	}),

	http.patch(`${API_BASE}/alerts/:alertId/read`, ({ params }) => {
		const alertId = params.alertId as string;
		const alert = playgroundState.alerts.find((a) => a.id === alertId);
		if (!alert) {
			return HttpResponse.json({ success: false, error: 'Alert not found' }, { status: 404 });
		}
		alert.isRead = true;
		return HttpResponse.json({ success: true, data: { alert } });
	}),

	http.patch(`${API_BASE}/alerts/:alertId/owner`, async ({ params, request }) => {
		const body = (await request.json()) as { ownerId: string | null };
		const alert = assignPlaygroundAlertOwner(params.alertId as string, body.ownerId);
		if (!alert) {
			return HttpResponse.json({ success: false, error: 'Alert not found' }, { status: 404 });
		}
		return HttpResponse.json({ success: true, data: { alert } });
	}),

	http.patch(`${API_BASE}/alerts/resolved/:alertId/owner`, async ({ params, request }) => {
		const alertId = params.alertId as string;
		const body = (await request.json()) as { ownerId: string | null };
		const alert = playgroundState.resolvedAlerts.find((a) => a.id === alertId);

		if (!alert) {
			return HttpResponse.json({ success: false, error: 'Alert not found' }, { status: 404 });
		}

		alert.ownerId = body.ownerId;
		alert.updatedAt = nowIso();
		pushAlertEvent(alertId, recordOwnerEvent(body.ownerId));

		return HttpResponse.json({ success: true, data: { alert } });
	}),

	http.delete(`${API_BASE}/alerts/:alertId`, async ({ params, request }) => {
		// Optional resolve note in the body (mirrors the server: stored as a comment).
		const body = (await request.json().catch(() => null)) as { comment?: string } | null;
		const refused = autoFixRefusal([params.alertId as string]);
		if (refused) return refused;
		if (!resolvePlaygroundAlert(params.alertId as string, body?.comment)) {
			return HttpResponse.json({ success: true, message: 'Alert not found, nothing to resolve' });
		}
		return HttpResponse.json({ success: true, message: 'Alert resolved successfully' });
	}),

	// One request over many alerts — by explicit ids or by a query resolved against the
	// full playground dataset (mirrors the server, where bulk loops the single-alert ops).
	http.post(`${API_BASE}/alerts/bulk`, async ({ request }) => {
		const body = (await request.json().catch(() => null)) as Partial<AlertBulkActionRequest> | null;
		// Same validation contract the server's AlertBulkActionSchema enforces: exactly
		// one scope, a comment action needs a body, assignOwner needs a numeric-or-null
		// ownerId — the playground must reject what production rejects.
		if (
			!body?.action ||
			(body.ids == null) === (body.query == null) ||
			(body.action === 'comment' && !body.comment?.trim()) ||
			(body.action === 'assignOwner' &&
				(body.ownerId === undefined || (body.ownerId !== null && !/^\d+$/.test(body.ownerId))))
		) {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		let targetIds: string[];
		if (body.ids) {
			targetIds = [...new Set(body.ids)];
		} else {
			const alerts = playgroundState.alerts.map(withAppliedEnrichments).map(withLastComment);
			const { items } = applyAlertListQuery(alerts, playgroundState.users, {
				filters: body.query?.filters ?? {},
				from: body.query?.from ?? null,
				to: body.query?.to ?? null,
				search: body.query?.search,
			});
			targetIds = items.map((a) => a.id);
		}
		if (body.action === 'resolve') {
			const refused = autoFixRefusal(targetIds);
			if (refused) return refused;
		}
		let succeeded = 0;
		for (const id of targetIds) {
			const applied = (() => {
				switch (body.action) {
					case 'silence':
						return silencePlaygroundAlert(id, body.silencedUntil ?? null, body.comment) != null;
					case 'unsilence':
						return unsilencePlaygroundAlert(id) != null;
					case 'resolve':
						return resolvePlaygroundAlert(id, body.comment);
					case 'assignOwner':
						return assignPlaygroundAlertOwner(id, body.ownerId ?? null) != null;
					case 'comment':
						return body.comment ? commentPlaygroundAlert(id, body.comment) : false;
				}
			})();
			if (applied) succeeded++;
		}
		return HttpResponse.json({
			success: true,
			data: { matched: targetIds.length, succeeded, failed: targetIds.length - succeeded },
		});
	}),

	http.patch(`${API_BASE}/alerts/resolved/:alertId/unresolve`, ({ params }) => {
		const alertId = params.alertId as string;
		const alertIndex = playgroundState.resolvedAlerts.findIndex((a) => a.id === alertId);

		if (alertIndex === -1) {
			return HttpResponse.json({ success: false, error: 'Resolved alert not found' }, { status: 404 });
		}

		const alert = { ...playgroundState.resolvedAlerts[alertIndex] };
		alert.status = AlertStatus.FIRING;
		alert.isSilenced = false;
		alert.silencedUntil = null;
		alert.isRead = false;
		alert.updatedAt = nowIso();

		playgroundState.resolvedAlerts.splice(alertIndex, 1);
		playgroundState.alerts.unshift(alert);
		pushAlertEvent(alertId, {
			date: nowIso(),
			eventType: AlertHistoryEventType.UNRESOLVED,
			actorName: PLAYGROUND_ACTOR,
			description: 'Alert moved back to firing',
		});

		return HttpResponse.json({ success: true, data: { alert } });
	}),

	http.delete(`${API_BASE}/alerts/resolved/:alertId`, ({ params }) => {
		const alertId = params.alertId as string;
		playgroundState.resolvedAlerts = playgroundState.resolvedAlerts.filter((a) => a.id !== alertId);
		return HttpResponse.json({ success: true, message: 'Resolved alert deleted permanently' });
	}),

	http.get(`${API_BASE}/alerts/:alertId/history`, ({ params }) => {
		const alertId = params.alertId as string;
		const live = playgroundState.alertHistoryEvents[alertId] ?? [];
		const data = [...live, ...generateBaseHistory(alertId)].sort(
			(a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
		);
		return HttpResponse.json({ success: true, data: { alertId, data } });
	}),

	// ==================== ALERT COMMENTS ====================
	http.get(`${API_BASE}/alerts/:alertId/root-cause`, ({ params }) => {
		const rootCause = playgroundState.rootCauses.find((rc) => rc.alertId === params.alertId) ?? null;
		return HttpResponse.json({ success: true, data: { rootCause } });
	}),

	http.post(`${API_BASE}/alerts/:alertId/root-cause/rating`, async ({ params, request }) => {
		// Mirror the server's zod validation: only 'up'/'down' mutate state.
		const body = (await request.json().catch(() => null)) as RateRootCauseBody | null;
		const rating = body?.rating;
		if (rating !== 'up' && rating !== 'down') {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		// Present-but-not-a-string is a 400 on the server (zod), so it is here too.
		if (body?.comment !== undefined && typeof body.comment !== 'string') {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		const comment = typeof body?.comment === 'string' ? body.comment.trim() : '';
		if (comment.length > ROOT_CAUSE_RATING_COMMENT_MAX) {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		const rootCause = playgroundState.rootCauses.find((rc) => rc.alertId === params.alertId);
		if (!rootCause) {
			return HttpResponse.json({ success: false, error: 'No root cause for this alert' }, { status: 404 });
		}
		rootCause.rating = rating;
		rootCause.ratedBy = getPlaygroundUser().fullName;
		rootCause.ratedAt = new Date().toISOString();
		// Mirrors the server: the comment only ever accompanies a thumbs-down.
		rootCause.ratingComment = rating === 'down' && comment ? comment : null;
		return HttpResponse.json({ success: true, data: { rootCause, callbackDelivered: null } });
	}),

	http.get(`${API_BASE}/alerts/:alertId/comments`, ({ params }) => {
		const alertId = params.alertId as string;
		const comments = playgroundState.alertComments.filter((c) => c.alertId === alertId);
		return HttpResponse.json({ success: true, data: { comments } });
	}),

	http.post(`${API_BASE}/alerts/:alertId/comments`, async ({ params, request }) => {
		const alertId = params.alertId as string;
		const body = (await request.json()) as { userId: string; comment: string };

		const newComment = {
			id: `comment-${randomId()}`,
			alertId,
			userId: body.userId,
			comment: body.comment,
			createdAt: nowIso(),
			updatedAt: nowIso(),
		};

		playgroundState.alertComments.push(newComment);
		// Comments are not recorded in the alert history timeline.
		return HttpResponse.json({ success: true, data: { comment: newComment } });
	}),

	http.patch(`${API_BASE}/alerts/comments/:commentId`, async ({ params, request }) => {
		const commentId = params.commentId as string;
		const body = (await request.json()) as { comment: string };
		const comment = playgroundState.alertComments.find((c) => c.id === commentId);

		if (!comment) {
			return HttpResponse.json({ success: false, error: 'Comment not found' }, { status: 404 });
		}

		comment.comment = body.comment;
		comment.updatedAt = nowIso();

		return HttpResponse.json({ success: true, data: { comment } });
	}),

	http.delete(`${API_BASE}/alerts/comments/:commentId`, ({ params }) => {
		const commentId = params.commentId as string;
		playgroundState.alertComments = playgroundState.alertComments.filter((c) => c.id !== commentId);
		return HttpResponse.json({ success: true, message: 'Comment deleted successfully' });
	}),

	// ==================== TAGS ====================
	http.get(`${API_BASE}/tags`, () => {
		return HttpResponse.json({
			success: true,
			data: playgroundState.tags,
		});
	}),

	http.post(`${API_BASE}/tags`, async ({ request }) => {
		const body = (await request.json()) as { name: string; color: string };
		const newTag = {
			id: randomId(),
			name: body.name,
			color: body.color,
			createdAt: nowIso(),
		};

		playgroundState.tags.push(newTag);
		return HttpResponse.json({ success: true, data: newTag });
	}),

	http.delete(`${API_BASE}/tags/:id`, ({ params }) => {
		const id = Number(params.id);
		playgroundState.tags = playgroundState.tags.filter((t) => t.id !== id);
		return HttpResponse.json({ success: true });
	}),

	// ==================== INTEGRATIONS ====================
	http.get(`${API_BASE}/integrations`, () => {
		return HttpResponse.json({
			success: true,
			data: { integrations: playgroundState.integrations },
		});
	}),

	// ==================== DASHBOARDS ====================
	http.get(`${API_BASE}/dashboards`, () => {
		return HttpResponse.json({
			success: true,
			data: playgroundState.dashboards,
		});
	}),

	http.post(`${API_BASE}/dashboards`, async ({ request }) => {
		const body = (await request.json()) as Partial<(typeof playgroundState.dashboards)[0]>;
		const newDashboard = {
			...body,
			id: String(randomId()),
			createdAt: nowIso(),
		} as (typeof playgroundState.dashboards)[0];

		playgroundState.dashboards.push(newDashboard);
		return HttpResponse.json({ success: true, data: { id: newDashboard.id } });
	}),

	http.put(`${API_BASE}/dashboards/:id`, async ({ params, request }) => {
		const id = params.id as string;
		const body = (await request.json()) as Partial<(typeof playgroundState.dashboards)[0]>;
		const dashboard = playgroundState.dashboards.find((d) => d.id === id);

		if (!dashboard) {
			return HttpResponse.json({ success: false, error: 'Dashboard not found' }, { status: 404 });
		}

		Object.assign(dashboard, body);
		return HttpResponse.json({ success: true, data: null });
	}),

	http.delete(`${API_BASE}/dashboards/:id`, ({ params }) => {
		const id = params.id as string;
		const dashboardIndex = playgroundState.dashboards.findIndex((d) => d.id === id);

		if (dashboardIndex === -1) {
			return HttpResponse.json({ success: false, error: 'Dashboard not found' }, { status: 404 });
		}

		playgroundState.dashboards.splice(dashboardIndex, 1);
		return HttpResponse.json({ success: true, message: 'Dashboard deleted successfully' });
	}),

	// Dashboard Tags
	http.get(`${API_BASE}/dashboards/tags`, () => {
		const dashboardTags: Array<{ dashboardId: string; tags: typeof playgroundState.tags }> = [];
		for (const dashboard of playgroundState.dashboards) {
			const tagIds = playgroundState.dashboardTags[dashboard.id] || [];
			const tags = playgroundState.tags.filter((t) => tagIds.includes(t.id));
			dashboardTags.push({
				dashboardId: dashboard.id,
				tags,
			});
		}
		return HttpResponse.json({
			success: true,
			data: dashboardTags,
		});
	}),

	http.get(`${API_BASE}/dashboards/:dashboardId/tags`, ({ params }) => {
		const dashboardId = params.dashboardId as string;
		const dashboard = playgroundState.dashboards.find((d) => d.id === dashboardId);
		if (!dashboard) {
			return HttpResponse.json({ success: false, error: 'Dashboard not found' }, { status: 404 });
		}
		const tagIds = playgroundState.dashboardTags[dashboardId] || [];
		const tags = playgroundState.tags.filter((t) => tagIds.includes(t.id));
		return HttpResponse.json({
			success: true,
			data: tags,
		});
	}),

	http.post(`${API_BASE}/dashboards/:dashboardId/tags`, async ({ params, request }) => {
		const dashboardId = params.dashboardId as string;
		const body = (await request.json()) as { tagId: number };
		const dashboard = playgroundState.dashboards.find((d) => d.id === dashboardId);
		if (!dashboard) {
			return HttpResponse.json({ success: false, error: 'Dashboard not found' }, { status: 404 });
		}
		const tag = playgroundState.tags.find((t) => t.id === body.tagId);
		if (!tag) {
			return HttpResponse.json({ success: false, error: 'Tag not found' }, { status: 404 });
		}
		if (!playgroundState.dashboardTags[dashboardId]) {
			playgroundState.dashboardTags[dashboardId] = [];
		}
		if (!playgroundState.dashboardTags[dashboardId].includes(body.tagId)) {
			playgroundState.dashboardTags[dashboardId].push(body.tagId);
		}
		return HttpResponse.json({ success: true });
	}),

	http.delete(`${API_BASE}/dashboards/:dashboardId/tags/:tagId`, ({ params }) => {
		const dashboardId = params.dashboardId as string;
		const tagId = Number(params.tagId);
		const dashboard = playgroundState.dashboards.find((d) => d.id === dashboardId);
		if (!dashboard) {
			return HttpResponse.json({ success: false, error: 'Dashboard not found' }, { status: 404 });
		}
		const tag = playgroundState.tags.find((t) => t.id === tagId);
		if (!tag) {
			return HttpResponse.json({ success: false, error: 'Tag not found' }, { status: 404 });
		}
		if (playgroundState.dashboardTags[dashboardId]) {
			playgroundState.dashboardTags[dashboardId] = playgroundState.dashboardTags[dashboardId].filter(
				(id) => id !== tagId
			);
		}
		return HttpResponse.json({ success: true });
	}),

	// ==================== SAVED VIEWS ====================
	http.get(`${API_BASE}/views`, () => {
		return HttpResponse.json({
			success: true,
			data: playgroundState.views,
		});
	}),

	http.post(`${API_BASE}/views`, async ({ request }) => {
		const body = (await request.json()) as Partial<(typeof playgroundState.views)[0]>;
		const newView = {
			...body,
			id: `v-${randomId()}`,
			createdAt: nowIso(),
		} as (typeof playgroundState.views)[0];

		playgroundState.views.push(newView);
		return HttpResponse.json({ success: true, data: { view: newView } });
	}),

	http.put(`${API_BASE}/views/:id`, async ({ params, request }) => {
		const id = params.id as string;
		const body = (await request.json()) as Partial<(typeof playgroundState.views)[0]>;
		const view = playgroundState.views.find((v) => v.id === id);

		if (!view) {
			return HttpResponse.json({ success: false, error: 'View not found' }, { status: 404 });
		}

		Object.assign(view, body);
		return HttpResponse.json({ success: true, data: { view } });
	}),

	http.delete(`${API_BASE}/views/:id`, ({ params }) => {
		const id = params.id as string;
		playgroundState.views = playgroundState.views.filter((v) => v.id !== id);
		return HttpResponse.json({ success: true });
	}),

	// ==================== USERS ====================
	http.get(`${API_BASE}/users`, () => {
		return HttpResponse.json({
			success: true,
			data: playgroundState.users,
		});
	}),

	http.get(`${API_BASE}/users/exists`, () => {
		return HttpResponse.json({ success: true, exists: true });
	}),

	http.get(`${API_BASE}/users/me`, () => {
		return HttpResponse.json({
			success: true,
			data: getPlaygroundUser(),
		});
	}),

	http.get(`${API_BASE}/users/profile`, () => {
		// Serve from state so seeded/edited fields (e.g. phone number) show up.
		const user = playgroundState.users.find((u) => u.id === getPlaygroundUser().id) ?? getPlaygroundUser();
		return HttpResponse.json({
			success: true,
			data: user,
		});
	}),

	http.patch(`${API_BASE}/users/profile`, async ({ request }) => {
		const body = (await request.json()) as { fullName: string; phoneNumber?: string; newPassword?: string };
		const user = playgroundState.users.find((u) => u.id === getPlaygroundUser().id);
		if (user) {
			user.fullName = body.fullName;
			user.phoneNumber = body.phoneNumber || null;
		}
		return HttpResponse.json({
			success: true,
			data: { user: { ...getPlaygroundUser(), fullName: body.fullName, phoneNumber: body.phoneNumber || null } },
		});
	}),

	// ==================== ON-CALL ====================
	http.get(`${API_BASE}/oncall/teams`, () => {
		return HttpResponse.json({
			success: true,
			data: { teams: playgroundState.oncallTeams.map(toOncallTeam) },
		});
	}),

	http.post(`${API_BASE}/oncall/teams`, async ({ request }) => {
		const body = (await request.json()) as { name: string; rotationIntervalDays?: number | null };
		if (playgroundState.oncallTeams.some((t) => t.name.toLowerCase() === body.name.toLowerCase())) {
			return HttpResponse.json(
				{ success: false, error: `A team named "${body.name}" already exists` },
				{ status: 409 }
			);
		}
		const team = {
			id: randomId(),
			name: body.name,
			rotationIntervalDays: body.rotationIntervalDays || null,
			rotationAnchor: nowIso(),
			userIds: [],
		};
		playgroundState.oncallTeams.push(team);
		return HttpResponse.json({ success: true, data: { team: toOncallTeam(team) } }, { status: 201 });
	}),

	http.patch(`${API_BASE}/oncall/teams/:teamId`, async ({ params, request }) => {
		const team = playgroundState.oncallTeams.find((t) => t.id === Number(params.teamId));
		if (!team) {
			return HttpResponse.json({ success: false, error: 'Team not found' }, { status: 404 });
		}
		const body = (await request.json()) as { name?: string; rotationIntervalDays?: number | null };
		if (
			body.name !== undefined &&
			playgroundState.oncallTeams.some(
				(t) => t.id !== team.id && t.name.toLowerCase() === body.name!.toLowerCase()
			)
		) {
			return HttpResponse.json(
				{ success: false, error: `A team named "${body.name}" already exists` },
				{ status: 409 }
			);
		}
		if (body.name !== undefined) team.name = body.name;
		if (body.rotationIntervalDays !== undefined) {
			team.rotationIntervalDays = body.rotationIntervalDays || null;
			team.rotationAnchor = nowIso();
		}
		return HttpResponse.json({ success: true, data: { team: toOncallTeam(team) } });
	}),

	http.delete(`${API_BASE}/oncall/teams/:teamId`, ({ params }) => {
		playgroundState.oncallTeams = playgroundState.oncallTeams.filter((t) => t.id !== Number(params.teamId));
		return HttpResponse.json({ success: true, message: 'Team deleted' });
	}),

	http.put(`${API_BASE}/oncall/teams/:teamId/members`, async ({ params, request }) => {
		const team = playgroundState.oncallTeams.find((t) => t.id === Number(params.teamId));
		if (!team) {
			return HttpResponse.json({ success: false, error: 'Team not found' }, { status: 404 });
		}
		const body = (await request.json()) as { userIds: (string | number)[] };
		team.userIds = body.userIds.map(String);
		team.rotationAnchor = nowIso();
		return HttpResponse.json({ success: true, data: { team: toOncallTeam(team) } });
	}),

	// ==================== AUDIT ====================
	http.get(`${API_BASE}/audit`, ({ request }) => {
		const url = new URL(request.url);
		const page = Number(url.searchParams.get('page') || 1);
		const pageSize = Number(url.searchParams.get('pageSize') || 10);
		const start = (page - 1) * pageSize;
		const sliced = playgroundState.auditLogs.slice(start, start + pageSize);
		return HttpResponse.json({
			success: true,
			data: {
				logs: sliced,
				total: playgroundState.auditLogs.length,
			},
		});
	}),

	// ==================== SECRETS (stub) ====================
	http.get(`${API_BASE}/secrets`, () => {
		return HttpResponse.json({ success: true, data: { secrets: [] } });
	}),

	// ==================== CUSTOM FIELDS (stub) ====================
	http.get(`${API_BASE}/custom-fields`, () => {
		return HttpResponse.json({ success: true, data: { fields: [] } });
	}),

	// ==================== MUTE POLICIES ====================
	http.get(`${API_BASE}/mute-policies`, () => {
		return HttpResponse.json({ success: true, data: playgroundState.mutePolicies });
	}),

	http.post(`${API_BASE}/mute-policies`, async ({ request }) => {
		const body = (await request.json()) as Partial<(typeof playgroundState.mutePolicies)[0]>;
		const newMutePolicy = {
			labelMatchers: [],
			...body,
			id: randomId(),
			createdAt: nowIso(),
			updatedAt: nowIso(),
		} as (typeof playgroundState.mutePolicies)[0];
		playgroundState.mutePolicies.unshift(newMutePolicy);
		return HttpResponse.json({ success: true, data: newMutePolicy });
	}),

	http.put(`${API_BASE}/mute-policies/:id`, async ({ params, request }) => {
		const id = Number(params.id);
		const body = (await request.json()) as Partial<(typeof playgroundState.mutePolicies)[0]>;
		const mutePolicy = playgroundState.mutePolicies.find((s) => s.id === id);
		if (!mutePolicy) {
			return HttpResponse.json({ success: false, error: 'Mute policy not found' }, { status: 404 });
		}
		Object.assign(mutePolicy, body, { updatedAt: nowIso() });
		return HttpResponse.json({ success: true, data: mutePolicy });
	}),

	http.delete(`${API_BASE}/mute-policies/:id`, ({ params }) => {
		const id = Number(params.id);
		playgroundState.mutePolicies = playgroundState.mutePolicies.filter((s) => s.id !== id);
		return HttpResponse.json({ success: true, message: 'Mute policy deleted' });
	}),

	// ==================== ACTIONS ====================
	http.get(`${API_BASE}/actions`, () => {
		return HttpResponse.json({ success: true, data: playgroundState.actions });
	}),

	http.post(`${API_BASE}/actions/test`, () => {
		return HttpResponse.json({
			success: true,
			data: { ok: true, message: 'Test sent (playground — no real call made).' },
		});
	}),

	http.post(`${API_BASE}/actions/:id/preview`, ({ params }) => {
		const id = Number(params.id);
		const action = playgroundState.actions.find((a) => a.id === id);
		if (!action) {
			return HttpResponse.json({ success: false, error: 'Action not found' }, { status: 404 });
		}
		const cfg: AnyActionConfig = action.config;
		const preview =
			action.type === 'slack'
				? {
						type: 'slack',
						message: cfg.messageTemplate || 'Alert fired',
						channel: cfg.channel,
						webhookUrl: cfg.webhookUrl,
					}
				: action.type === 'teams'
					? {
							type: 'teams',
							title: cfg.titleTemplate || 'Alert',
							message: cfg.messageTemplate || 'Alert fired',
							webhookUrl: cfg.webhookUrl,
						}
					: action.type === 'jira'
						? {
								type: 'jira',
								summary: cfg.summaryTemplate || 'Alert',
								description: cfg.descriptionTemplate || '',
								baseUrl: cfg.baseUrl,
								projectKey: cfg.projectKey,
								issueType: cfg.issueType,
							}
						: { type: 'http', method: cfg.method || 'POST', url: cfg.url, body: cfg.bodyTemplate || '' };
		return HttpResponse.json({ success: true, data: preview });
	}),

	http.post(`${API_BASE}/actions/:id/run`, async ({ params, request }) => {
		const actionId = Number(params.id);
		const body = (await request.json().catch(() => ({}))) as { alert?: { id?: string } };
		const action = playgroundState.actions.find((a) => a.id === actionId);
		const alertId = body.alert?.id;
		if (alertId) {
			pushAlertEvent(alertId, {
				date: nowIso(),
				eventType: AlertHistoryEventType.ACTION_RUN,
				actorName: PLAYGROUND_ACTOR,
				description: `Ran action "${action?.name ?? 'action'}"`,
			});
		}
		return HttpResponse.json({
			success: true,
			data: { ok: true, message: 'Action sent (playground — no real call made).' },
		});
	}),

	http.post(`${API_BASE}/actions`, async ({ request }) => {
		const body = (await request.json()) as Partial<(typeof playgroundState.actions)[0]>;
		const newAction = {
			nameContains: null,
			labelMatchers: [],
			...body,
			id: randomId(),
			createdAt: nowIso(),
			updatedAt: nowIso(),
		} as (typeof playgroundState.actions)[0];
		playgroundState.actions.unshift(newAction);
		return HttpResponse.json({ success: true, data: newAction });
	}),

	http.put(`${API_BASE}/actions/:id`, async ({ params, request }) => {
		const id = Number(params.id);
		const body = (await request.json()) as Partial<(typeof playgroundState.actions)[0]>;
		const action = playgroundState.actions.find((a) => a.id === id);
		if (!action) {
			return HttpResponse.json({ success: false, error: 'Action not found' }, { status: 404 });
		}
		Object.assign(action, body, { updatedAt: nowIso() });
		return HttpResponse.json({ success: true, data: action });
	}),

	http.delete(`${API_BASE}/actions/:id`, ({ params }) => {
		const id = Number(params.id);
		playgroundState.actions = playgroundState.actions.filter((a) => a.id !== id);
		return HttpResponse.json({ success: true, message: 'Action deleted' });
	}),

	// ==================== CALLBACKS ====================
	// Configuration only: the sandbox has no server to send from, so nothing is delivered.
	http.get(`${API_BASE}/callbacks`, () => {
		return HttpResponse.json({ success: true, data: playgroundState.callbacks });
	}),

	// Like the server, the secret is returned on create and on a rotation only.
	http.post(`${API_BASE}/callbacks`, async ({ request }) => {
		const body = (await request.json()) as Partial<AlertCallbackWithSecret>;
		const callback: AlertCallback = {
			id: randomId(),
			name: body.name ?? 'Callback',
			url: body.url ?? '',
			method: body.method ?? 'POST',
			headers: body.headers ?? null,
			bodyTemplate: body.bodyTemplate ?? null,
			events: body.events ?? [],
			enabled: body.enabled ?? false,
			lastStatus: null,
			lastError: null,
			lastSentAt: null,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		playgroundState.callbacks = [callback, ...playgroundState.callbacks];
		const created: AlertCallbackWithSecret = {
			...callback,
			secret: body.secret ?? `playground-secret-${randomId()}`,
		};
		return HttpResponse.json({ success: true, data: created, message: 'Callback created' }, { status: 201 });
	}),

	http.post(`${API_BASE}/callbacks/test`, () => {
		return HttpResponse.json({
			success: true,
			data: { ok: true, statusCode: 200, message: 'Test sent (playground — no real request made).' },
		});
	}),

	http.put(`${API_BASE}/callbacks/:id`, async ({ params, request }) => {
		const id = Number(params.id);
		const existing = playgroundState.callbacks.find((c) => c.id === id);
		if (!existing) {
			return HttpResponse.json({ success: false, error: 'Callback not found' }, { status: 404 });
		}
		const { secret, ...body } = (await request.json()) as Partial<AlertCallbackWithSecret>;
		const updated: AlertCallback = { ...existing, ...body, updatedAt: new Date().toISOString() };
		playgroundState.callbacks = playgroundState.callbacks.map((c) => (c.id === id ? updated : c));
		return HttpResponse.json({
			success: true,
			data: secret !== undefined ? { ...updated, secret } : updated,
			message: 'Callback updated',
		});
	}),

	http.delete(`${API_BASE}/callbacks/:id`, ({ params }) => {
		const id = Number(params.id);
		playgroundState.callbacks = playgroundState.callbacks.filter((c) => c.id !== id);
		return HttpResponse.json({ success: true, message: 'Callback deleted' });
	}),

	// ==================== ENRICHMENTS ====================
	http.get(`${API_BASE}/enrichments`, () => {
		return HttpResponse.json({ success: true, data: playgroundState.enrichments });
	}),

	http.get(`${API_BASE}/enrichments/:id/history`, ({ params }) => {
		const enrichment = playgroundState.enrichments.find((item) => item.id === Number(params.id));
		if (!enrichment) {
			return HttpResponse.json({ success: false, error: 'Enrichment not found' }, { status: 404 });
		}
		return HttpResponse.json({
			success: true,
			data: playgroundState.enrichmentVersions[enrichment.id] ?? [],
		});
	}),

	http.post(`${API_BASE}/enrichments`, async ({ request }) => {
		const body = (await request.json()) as Partial<(typeof playgroundState.enrichments)[0]>;
		const newEnrichment = {
			labelMatchers: [],
			addFields: [],
			priority: 0,
			...body,
			id: randomId(),
			createdAt: nowIso(),
			updatedAt: nowIso(),
		} as (typeof playgroundState.enrichments)[0];
		playgroundState.enrichments.unshift(newEnrichment);
		playgroundState.enrichmentVersions[newEnrichment.id] = [createEnrichmentVersion(newEnrichment, 1)];
		return HttpResponse.json({ success: true, data: newEnrichment });
	}),

	http.put(`${API_BASE}/enrichments/:id`, async ({ params, request }) => {
		const id = Number(params.id);
		const body = (await request.json()) as Partial<(typeof playgroundState.enrichments)[0]>;
		const enrichment = playgroundState.enrichments.find((e) => e.id === id);
		if (!enrichment) {
			return HttpResponse.json({ success: false, error: 'Enrichment not found' }, { status: 404 });
		}
		Object.assign(enrichment, body, { updatedAt: nowIso() });
		const versions = playgroundState.enrichmentVersions[id] ?? [];
		const nextVersion = (versions[0]?.version ?? 0) + 1;
		playgroundState.enrichmentVersions[id] = [createEnrichmentVersion(enrichment, nextVersion), ...versions];
		return HttpResponse.json({ success: true, data: enrichment });
	}),

	http.delete(`${API_BASE}/enrichments/:id`, ({ params }) => {
		const id = Number(params.id);
		playgroundState.enrichments = playgroundState.enrichments.filter((e) => e.id !== id);
		delete playgroundState.enrichmentVersions[id];
		return HttpResponse.json({ success: true, message: 'Enrichment deleted' });
	}),
];
