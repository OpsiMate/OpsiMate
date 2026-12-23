import {
	ALERT_COMMENT_MAX_LENGTH,
	decodeAlertHistoryCursor,
	parseAlertExpression,
	ALERT_EXPRESSION_MAX_LENGTH,
} from '@OpsiMate/shared';
import { z } from 'zod';

export const GcpIncidentSchema = z.object({
	policy_user_labels: z.record(z.string(), z.string()).optional(),
	incident_id: z.string(),
	resource_id: z.string().optional(),
	resource_name: z.string().optional(),
	policy_name: z.string().optional(),
	condition_name: z.string().optional(),
	// Any state string: the handler only distinguishes 'closed' (resolve) from the
	// rest (firing), and GCP emits states beyond open/closed (e.g. incident_updated).
	state: z.string(),
	started_at: z.union([z.string(), z.number()]),
	url: z.string(),
	summary: z.string().optional(),
	documentation: z
		.object({
			content: z.string().optional(),
		})
		.optional(),
});

export const GcpAlertWebhookSchema = z.object({
	version: z.union([z.string(), z.number()]).optional(),
	incident: GcpIncidentSchema,
});

const isoDateString = z.string().refine(
	(s) => {
		return !Number.isNaN(Date.parse(s));
	},
	{
		message: 'Invalid date string (expected ISO date/time)',
	}
);

// Attached links: label + url, with an optional icon slug matched against the client's
// integration icon set (grafana, uptimekuma, gcp, ...); '' or unknown = generic icon.
export const AlertLinkSchema = z.object({
	label: z.string().min(1),
	icon: z.string().optional(),
	url: z.string().url(),
});

// A custom-webhook status is lenient on purpose: senders have always been free to put
// whatever they like here (it used to be ignored entirely — numbers, long strings), so
// only a string that normalizes to "resolved" means anything; everything else —
// "firing", "active", 42, absent — is a firing alert.
export const isResolvedWebhookStatus = (status: unknown): boolean =>
	typeof status === 'string' && status.trim().toLowerCase() === 'resolved';

// The part of a webhook body that decides what it is. A resolve needs only the id:
// the alert already exists, and nothing else in the body is looked at.
export const HttpAlertWebhookHeadSchema = z.object({
	id: z.string(),
	status: z.unknown().optional(),
});

export const HttpAlertWebhookSchema = z.object({
	id: z.string(),
	// "resolved" resolves the alert with this id (the POST equivalent of the manual
	// DELETE /alerts/:id); anything else, or absent, fires it. See isResolvedWebhookStatus.
	status: z.unknown().optional(),
	tags: z.record(z.string(), z.string()),
	startsAt: isoDateString.optional(),
	updatedAt: isoDateString.optional(),
	// When the source says the alert ended — read only with status "resolved", as the
	// resolve moment of an episode OpsiMate never saw firing. Defaults to now.
	endsAt: isoDateString.optional(),
	// Deprecated in favor of `links` — still accepted; folds into the links UI as the
	// "Source" entry when `links` is absent.
	alertUrl: z.string().url().optional(),
	alertName: z.string(),
	summary: z.string().optional(),
	// Who owns the alert: an email, or a bare name completed with login.default_email_domain.
	// Optional. A name fills an EMPTY owner only (a person's assignment is never replaced);
	// sent empty ("" or null) it REMOVES the owner; omitted, the owner is left alone. An
	// `owner` tag does the same for sources whose payload has no field for it.
	owner: z.string().trim().max(320).nullable().optional(),
	// Deprecated in favor of `links` — still accepted; folds in as the "Runbook" entry.
	runbookUrl: z.string().url().optional(),
	links: z.array(AlertLinkSchema).max(20).optional(),
	// Fix classification: manual or auto (free-form synonyms accepted — "manual fix",
	// "autofix", "automated", ...). Stored on the fix tag; unlike severity there is no
	// default — alerts without it show no fix classification.
	fix: z.string().optional(),
	createdAt: isoDateString.optional(),
	// Free-form; normalized onto the fixed critical/warning/info scale at ingestion
	// (unknown or missing values default to warning).
	severity: z.string().optional(),
	// Owning team; falls back to a `team` tag at ingestion, null when neither is present.
	team: z.string().optional(),
});

export type HttpAlertWebhook = z.infer<typeof HttpAlertWebhookSchema>;
// A custom-webhook alert without its times — what both the firing and the resolve paths
// map from; the times are handled per path.
export type HttpAlertWebhookFields = Omit<HttpAlertWebhook, 'startsAt' | 'endsAt'>;

// The start and end of a resolve as sent, unvalidated: on the resolve path a bad time is
// treated as absent rather than rejecting the whole episode.
export const HttpAlertWebhookTimesSchema = z.object({
	startsAt: z.string().optional().catch(undefined),
	endsAt: z.string().optional().catch(undefined),
});

// Optional body of the manual-resolve request (DELETE /alerts/:alertId).
export const ResolveAlertBodySchema = z.object({
	// Optional resolve note, stored as a regular alert comment by the acting user.
	comment: z.string().trim().max(ALERT_COMMENT_MAX_LENGTH).optional(),
});

// Optional body of the silence request (PATCH /alerts/:id/silence).
export const SilenceAlertBodySchema = z.object({
	// ISO time when the silence auto-expires; null or absent silences until manually
	// unsilenced. Always overwritten on re-silence, so the timer restarts each time.
	silencedUntil: isoDateString.nullable().optional(),
	// Optional note, stored as a regular alert comment by the acting user.
	comment: z.string().trim().max(ALERT_COMMENT_MAX_LENGTH).optional(),
});

/**
 * Datadog alerts webhook payload.
 *
 * This matches a recommended custom webhook payload configuration in Datadog, e.g.:
 *
 * {
 *   "title": "$EVENT_TITLE",
 *   "message": "$EVENT_MSG",
 *   "alert_id": "$ALERT_ID",
 *   "alert_transition": "$ALERT_TRANSITION",
 *   "link": "$LINK",
 *   "tags": "$TAGS",
 *   "priority": "$PRIORITY",
 *   "hostname": "$HOSTNAME",
 *   "org_name": "$ORG_NAME",
 *   "date": "$DATE",
 *   "alert_scope": "$ALERT_SCOPE",
 *   "alert_status": "$ALERT_STATUS",
 *   "event_type": "$EVENT_TYPE",
 *   "last_updated": "$LAST_UPDATED",
 *   "id": "$ID"
 * }
 */
export const DatadogAlertWebhookSchema = z
	.object({
		title: z.string(),
		id: z.string(),
		alert_id: z.string().optional(),
		message: z.string().optional(),
		alert_transition: z.string().optional(),
		link: z.string().url().optional(),
		tags: z.string().optional(),
		priority: z.string().optional(),
		hostname: z.string().optional(),
		org_name: z.string().optional(),
		date: z.string(),
		alert_scope: z.string().optional(),
		alert_status: z.string().optional(),
		event_type: z.string().optional(),
		last_updated: z.string().optional(),
		body: z.string().optional(),
		org: z.any().optional(),
	})
	.passthrough();

// Payload sent by a Grafana "Webhook" contact point (unified alerting). It carries a batch of
// alerts, each with its own firing/resolved status. This matches both real notifications and
// the "Test" button payload from Grafana.
export const GrafanaWebhookAlertSchema = z
	.object({
		status: z.string(), // 'firing' | 'resolved'
		labels: z.record(z.string(), z.string()).optional(),
		annotations: z.record(z.string(), z.string()).optional(),
		startsAt: z.string().optional(),
		endsAt: z.string().optional(),
		generatorURL: z.string().optional(),
		fingerprint: z.string().optional(),
		dashboardURL: z.string().optional(),
		panelURL: z.string().optional(),
		valueString: z.string().optional(),
	})
	.passthrough();

export const GrafanaWebhookSchema = z
	.object({
		// Group-level status; per-alert status is authoritative and used for firing/resolved.
		status: z.string().optional(),
		alerts: z.array(GrafanaWebhookAlertSchema).optional(),
		commonLabels: z.record(z.string(), z.string()).optional(),
		commonAnnotations: z.record(z.string(), z.string()).optional(),
		externalURL: z.string().optional(),
		title: z.string().optional(),
		message: z.string().optional(),
	})
	.passthrough();

export const SetAlertOwnerSchema = z.object({
	ownerId: z.string().nullable(),
});

const dateString = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date');

export const UptimeKumaHeartbeatSchema = z.object({
	monitorID: z.number(),
	// z.enum is string-only — numeric literals must be a union or every real
	// heartbeat (status 0/1/2) fails validation.
	status: z.union([z.literal(0), z.literal(1), z.literal(2)]), // 0 = down, 1 = up, 2 = pending
	time: dateString, // "2025-11-29 15:20:31.368"
	msg: z.string(),
	important: z.boolean(),
	retries: z.number(),
	timezone: z.string(),
	timezoneOffset: z.string(),
	localDateTime: dateString,
});

export const UptimeKumaTagSchema = z.object({
	id: z.number(),
	name: z.string(),
	value: z.string().optional(),
});

// Only the fields the handler reads are required. Uptime Kuma's monitor object
// carries 40+ type-specific fields (mqttTopic, databaseQuery, dns_resolve_server, ...)
// that are simply absent for other monitor types — requiring them rejected every
// real webhook. Unknown keys pass through (z.object strips them by default).
export const UptimeKumaMonitorSchema = z.object({
	id: z.number(),
	name: z.string().nullable().optional(),
	pathName: z.string().nullable().optional(),
	tags: z.array(UptimeKumaTagSchema).optional().default([]),
});

export const UptimeKumaWebhookPayloadSchema = z.object({
	heartbeat: UptimeKumaHeartbeatSchema,
	monitor: UptimeKumaMonitorSchema,
	msg: z.string(),
});

/**
 * Zabbix webhook payload
 *
 * Zabbix sends alerts via media type webhooks. The payload structure
 * depends on the webhook configuration in Zabbix.
 *
 * Default Zabbix webhook payload (configurable in Media Type):
 * {
 *   "event_id": "{EVENT.ID}",
 *   "event_name": "{EVENT.NAME}",
 *   "host_name": "{HOST.NAME}",
 *   "host_ip": "{HOST.IP}",
 *   "trigger_id": "{TRIGGER.ID}",
 *   "trigger_name": "{TRIGGER.NAME}",
 *   "trigger_severity": "{TRIGGER.SEVERITY}",
 *   "trigger_status": "{TRIGGER.STATUS}",
 *   "event_date": "{EVENT.DATE}",
 *   "event_time": "{EVENT.TIME}",
 *   "event_value": "{EVENT.VALUE}",
 *   "event_tags": "{EVENT.TAGS}",
 *   "item_name": "{ITEM.NAME}",
 *   "item_value": "{ITEM.VALUE}",
 *   "alert_message": "{ALERT.MESSAGE}",
 *   "event_recovery_date": "{EVENT.RECOVERY.DATE}",
 *   "event_recovery_time": "{EVENT.RECOVERY.TIME}",
 *   "zabbix_url": "https://your-zabbix-server",
 *   "trigger_url": "{TRIGGER.URL}"
 * }
 */
export const ZabbixWebhookPayloadSchema = z
	.object({
		event_id: z.string().optional(),
		event_name: z.string().optional(),
		host_name: z.string().optional(),
		host_ip: z.string().optional(),
		trigger_id: z.string().optional(),
		trigger_name: z.string().optional(),
		trigger_severity: z.string().optional(),
		trigger_status: z.string().optional(), // "PROBLEM" or "OK"
		event_date: z.string().optional(),
		event_time: z.string().optional(),
		event_value: z.string().optional(), // "1" for problem, "0" for resolved
		event_tags: z.string().optional(),
		item_name: z.string().optional(),
		item_value: z.string().optional(),
		alert_message: z.string().optional(),
		event_recovery_date: z.string().optional(),
		event_recovery_time: z.string().optional(),
		zabbix_url: z.string().optional(), // Base URL of the Zabbix server
		trigger_url: z.string().optional(), // Direct URL to the trigger (from {TRIGGER.URL} macro)
	})
	.catchall(z.string().optional());

// ---------- list-query params (Phase 1: server-side filtering/paging) ----------

// JSON-in-a-param: the sidebar filter record and the facet field list are structured
// values; encoding them as JSON strings keeps the URL contract simple and lossless
// (tag keys may contain any character, so comma-lists are not safe).
const jsonParam = <T>(parse: (raw: unknown) => T) =>
	z.string().transform((raw, ctx): T => {
		try {
			return parse(JSON.parse(raw));
		} catch {
			ctx.addIssue({ code: 'custom', message: 'invalid JSON parameter' });
			return z.NEVER;
		}
	});

export const FiltersParamSchema = jsonParam((value) => z.record(z.string(), z.array(z.string())).parse(value));
const FieldsParamSchema = jsonParam((value) => z.array(z.string()).parse(value));

// An advanced filter in the alertExpression grammar. Validated here so a typo is a 400
// naming the position, not a silently unconstrained page (the engine ignores what it
// cannot parse). A blank value means "no expression".
export const ExpressionParamSchema = z
	.string()
	.max(ALERT_EXPRESSION_MAX_LENGTH)
	.transform((raw, ctx): string | undefined => {
		if (raw.trim() === '') return undefined;
		const parsed = parseAlertExpression(raw);
		if (!parsed.ok) {
			ctx.addIssue({ code: 'custom', message: `expression: ${parsed.message} (at ${parsed.position})` });
			return z.NEVER;
		}
		return raw;
	});

export const AlertListQueryParamsSchema = z.object({
	filters: FiltersParamSchema.optional(),
	expression: ExpressionParamSchema.optional(),
	// Unparseable datetimes must be a 400, not a silently-empty 200 page.
	from: z.iso.datetime({ offset: true }).optional(),
	to: z.iso.datetime({ offset: true }).optional(),
	search: z.string().optional(),
	sort: z.string().optional(),
	dir: z.enum(['asc', 'desc']).optional(),
	limit: z.coerce.number().int().min(1).max(1000).optional(),
	cursor: z.string().optional(),
});

// Insights endpoint params. from<=to is enforced here so the handler never sees an
// inverted window.
export const AlertAnalyticsParamsSchema = z
	.object({
		from: z.iso.datetime({ offset: true }).optional(),
		to: z.iso.datetime({ offset: true }).optional(),
		tz: z.string().max(64).optional(),
		filters: FiltersParamSchema.optional(),
		expression: ExpressionParamSchema.optional(),
		search: z.string().optional(),
		// Tag key to research; adds the tagInsights section to the response.
		tagKey: z.string().max(200).optional(),
	})
	.refine((params) => !params.from || !params.to || Date.parse(params.from) <= Date.parse(params.to), {
		message: 'from must not be after to',
	});

// History drawer paging: newest first, `limit` entries (default 200, the drawer's page),
// continuing from `cursor` (the previous page's nextCursor; see decodeAlertHistoryCursor).
// A flapping alert has thousands of transitions; sending them all made the drawer "take
// forever" to paint.
export const DEFAULT_HISTORY_PAGE = 200;
export const AlertHistoryParamsSchema = z.object({
	limit: z.coerce.number().int().min(1).max(1000).optional(),
	cursor: z
		.string()
		.max(400)
		.optional()
		.refine((value) => value === undefined || decodeAlertHistoryCursor(value) !== null, {
			message: 'Invalid history cursor',
		}),
});

export const AlertFacetsParamsSchema = z
	.object({
		filters: FiltersParamSchema.optional(),
		expression: ExpressionParamSchema.optional(),
		fields: FieldsParamSchema.optional(),
		// The list's time window, so the sidebar counts match the rows under it.
		from: z.iso.datetime({ offset: true }).optional(),
		to: z.iso.datetime({ offset: true }).optional(),
	})
	.refine((params) => !params.from || !params.to || Date.parse(params.from) <= Date.parse(params.to), {
		message: 'from must not be after to',
	});

export const AlertGroupsParamsSchema = z.object({
	groupBy: FieldsParamSchema,
	filters: FiltersParamSchema.optional(),
	expression: ExpressionParamSchema.optional(),
	from: z.iso.datetime({ offset: true }).optional(),
	to: z.iso.datetime({ offset: true }).optional(),
	search: z.string().optional(),
	// The viewer's IANA timezone, so date grouping buckets by THEIR day boundaries.
	timeZone: z.string().max(64).optional(),
});

// Any of these present means the caller speaks the query contract; none means the
// legacy full-snapshot response (older clients, playground harnesses).
export const ALERT_QUERY_PARAM_KEYS = [
	'filters',
	'expression',
	'from',
	'to',
	'search',
	'sort',
	'dir',
	'limit',
	'cursor',
] as const;

// ---------- bulk actions (Phase 2b: act on every alert matching a filter) ----------

// One request mutates many active alerts at once — scoped either by an explicit id list
// (the loaded selection, one request instead of N) or by the same query shape the list
// endpoints speak (filters + time window + search), which the server resolves against
// the full dataset. Exactly one scope must be present: accepting both would leave it
// ambiguous which set the caller meant to act on.
export const AlertBulkActionSchema = z
	.object({
		action: z.enum(['silence', 'unsilence', 'resolve', 'assignOwner', 'comment']),
		ids: z.array(z.string().min(1)).min(1).max(10000).optional(),
		query: z
			.object({
				filters: z.record(z.string(), z.array(z.string())).optional(),
				expression: ExpressionParamSchema.optional(),
				from: z.iso.datetime({ offset: true }).optional(),
				to: z.iso.datetime({ offset: true }).optional(),
				search: z.string().optional(),
			})
			.optional(),
		// silence: ISO auto-expiry; null or absent silences until manually unsilenced.
		silencedUntil: isoDateString.nullable().optional(),
		// silence/resolve: optional note stored as a comment on every alert.
		// comment action: the comment body itself (required there).
		comment: z.string().trim().max(ALERT_COMMENT_MAX_LENGTH).optional(),
		// assignOwner: numeric user id to assign (the DB stores owners as integers, and
		// a non-numeric string would parseInt to NaN), null to unassign.
		ownerId: z.string().regex(/^\d+$/, 'ownerId must be a numeric user id').nullable().optional(),
	})
	.refine((v) => (v.ids != null) !== (v.query != null), {
		message: 'Provide exactly one of ids or query',
	})
	.refine((v) => v.action !== 'comment' || (v.comment != null && v.comment.length > 0), {
		message: 'The comment action requires a non-empty comment',
	})
	.refine((v) => v.action !== 'assignOwner' || v.ownerId !== undefined, {
		message: 'The assignOwner action requires ownerId (null to unassign)',
	});
