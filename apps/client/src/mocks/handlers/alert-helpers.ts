import {
	Alert,
	AlertHistoryData,
	AlertHistoryEventType,
	AlertStatus,
	applyAlertListQuery,
	AlertFacetsWindow,
	computeAlertGroupSummaries,
	EpisodeRow,
	parseAlertExpression,
	UserEventRow,
} from '@OpsiMate/shared';
import { HttpResponse } from 'msw';
import { playgroundState } from '../state';
import { PLAYGROUND_ACTOR, SECONDARY_ACTOR, MINUTE, HOUR, DAY } from './shared';

export const hashAlertId = (id: string): number => {
	let h = 0;
	for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
	return h;
};

// Deterministic, time-spread base history per alert so the timeline is rich and the time
// filter is demonstrable: events range from ~25 minutes ago to ~2 weeks ago.
export const generateBaseHistory = (alertId: string): AlertHistoryData[] => {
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
export const generateEpisodeRows = (alert: Alert, active: boolean): EpisodeRow[] => {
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
export const analyticsEvents = (alerts: Alert[]): UserEventRow[] => {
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

// Mirrors the server's enrichment matching so the demo can show which rules decorated an alert.
export interface EnrichableAlert {
	alertName?: string;
	tags?: Record<string, string>;
}

export interface CommentableAlert {
	id: string;
}

export interface WithLastCommentFields {
	lastComment: string | null;
}

export const withAppliedEnrichments = <T extends EnrichableAlert>(alert: T): T => {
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

// Newest comment text per alert (the optional "Last Comment" column) — mirrors the
// server attaching it to every alerts listing.
export const withLastComment = <T extends CommentableAlert>(alert: T): T & WithLastCommentFields => {
	const comments = playgroundState.alertComments.filter((c) => c.alertId === alert.id);
	const newest = comments.length > 0 ? comments[comments.length - 1] : null;
	return { ...alert, lastComment: newest?.comment ?? null };
};

// Mirrors the server's facets param contract: malformed JSON is a 400, and an explicit
// fields list is honored, so the playground can't drift from production behavior.
export interface FacetsParams {
	filters: Record<string, string[]>;
	fields?: string[];
	window: AlertFacetsWindow;
	expression?: string;
}

// The server's ExpressionParamSchema: absent or blank is "none", anything else must
// parse — the engine itself would silently ignore an unparseable text, and the
// playground must 400 where production does.
export const expressionParam = (url: URL): string | undefined => {
	const raw = url.searchParams.get('expression');
	if (raw === null || raw.trim() === '') return undefined;
	const parsed = parseAlertExpression(raw);
	if (parsed.ok === false) throw new Error(`expression: ${parsed.message}`);
	return raw;
};

export const parseFacetsParams = (url: URL): FacetsParams | null => {
	try {
		const filters = JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, string[]>;
		const rawFields = url.searchParams.get('fields');
		const fields = rawFields ? (JSON.parse(rawFields) as string[]) : undefined;
		const window = { from: url.searchParams.get('from'), to: url.searchParams.get('to') };
		const expression = expressionParam(url);
		return { filters, fields, window, expression };
	} catch {
		return null;
	}
};

// Mirrors the server's group-summaries contract: the FULL query (filters, time window,
// search) constrains the summarized set — exactly what applyAlertListQuery does server-
// side — and malformed JSON is a 400.
export const mockGroupSummaries = (request: Request, alerts: Alert[]) => {
	const url = new URL(request.url);
	try {
		const groupBy = JSON.parse(url.searchParams.get('groupBy') ?? '[]') as string[];
		const filters = JSON.parse(url.searchParams.get('filters') ?? '{}') as Record<string, string[]>;
		const timeZone = url.searchParams.get('timeZone') ?? undefined;
		const { items } = applyAlertListQuery(alerts, playgroundState.users, {
			filters,
			expression: expressionParam(url),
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

// Mirrors the server's routing: any query param present means the caller speaks the
// list-query contract and gets a filtered/sorted/paged response with a true total;
// none means the legacy full-list response.
export const mockAlertsList = (request: Request, alerts: Alert[]) => {
	const url = new URL(request.url);
	const hasQueryParams = ['filters', 'expression', 'from', 'to', 'search', 'sort', 'dir', 'limit', 'cursor'].some(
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
			expression: expressionParam(url),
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
