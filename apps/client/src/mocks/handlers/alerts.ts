import {
	AlertBulkActionRequest,
	AlertHistoryEventType,
	AlertStatus,
	applyAlertListQuery,
	computeAlertAnalytics,
	computeAlertFacets,
	computeAlertRedState,
} from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { playgroundState } from '../state';
import { API_BASE, nowIso, PLAYGROUND_ACTOR, pushAlertEvent, recordOwnerEvent } from './shared';
import {
	generateBaseHistory,
	generateEpisodeRows,
	analyticsEvents,
	withAppliedEnrichments,
	withLastComment,
	expressionParam,
	parseFacetsParams,
	mockGroupSummaries,
	mockAlertsList,
} from './alert-helpers';
import {
	silencePlaygroundAlert,
	unsilencePlaygroundAlert,
	assignPlaygroundAlertOwner,
	autoFixRefusal,
	resolvePlaygroundAlert,
	commentPlaygroundAlert,
} from './alert-mutations';

interface SilenceAlertBody {
	silencedUntil?: string | null;
	comment?: string;
}

interface AssignOwnerBody {
	ownerId: string | null;
}

interface ResolveAlertBody {
	comment?: string;
}

export const alertHandlers = [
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

	// The app-wide red state, over the same alerts the list shows (enrichments applied,
	// since a rule can promote an alert to emergency).
	http.get(`${API_BASE}/alerts/red-state`, () =>
		HttpResponse.json({
			success: true,
			data: computeAlertRedState(playgroundState.alerts.map(withAppliedEnrichments)),
		})
	),

	http.get(`${API_BASE}/alerts/facets`, ({ request }) => {
		const url = new URL(request.url);
		const params = parseFacetsParams(url);
		if (!params) return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		const alerts = playgroundState.alerts.map(withAppliedEnrichments).map(withLastComment);
		return HttpResponse.json({
			success: true,
			data: computeAlertFacets(
				alerts,
				params.filters,
				params.fields,
				playgroundState.users,
				params.window,
				params.expression
			),
		});
	}),

	http.get(`${API_BASE}/alerts/resolved/facets`, ({ request }) => {
		const url = new URL(request.url);
		const params = parseFacetsParams(url);
		if (!params) return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		const alerts = playgroundState.resolvedAlerts.map(withLastComment);
		return HttpResponse.json({
			success: true,
			data: computeAlertFacets(
				alerts,
				params.filters,
				params.fields,
				playgroundState.users,
				params.window,
				params.expression
			),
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
			const expression = expressionParam(url);
			if (Object.keys(filters).length > 0 || search?.trim() || expression) {
				const { items } = applyAlertListQuery([...activeAlerts, ...resolvedAlerts], playgroundState.users, {
					filters,
					expression,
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
		const body = (await request.json().catch((): null => null)) as SilenceAlertBody | null;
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
		const body = (await request.json()) as AssignOwnerBody;
		const alert = assignPlaygroundAlertOwner(params.alertId as string, body.ownerId);
		if (!alert) {
			return HttpResponse.json({ success: false, error: 'Alert not found' }, { status: 404 });
		}
		return HttpResponse.json({ success: true, data: { alert } });
	}),

	http.patch(`${API_BASE}/alerts/resolved/:alertId/owner`, async ({ params, request }) => {
		const alertId = params.alertId as string;
		const body = (await request.json()) as AssignOwnerBody;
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
		const body = (await request.json().catch((): null => null)) as ResolveAlertBody | null;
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
		const body = (await request.json().catch((): null => null)) as Partial<AlertBulkActionRequest> | null;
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
				expression: body.query?.expression,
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
];
