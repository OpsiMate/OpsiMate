import {
	AlertHistoryEventType,
	HttpActionConfig,
	JiraActionConfig,
	SlackActionConfig,
	TeamsActionConfig,
} from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { playgroundState, randomId } from '../state';
import { API_BASE, nowIso, PLAYGROUND_ACTOR, pushAlertEvent } from './shared';

// The preview handler reads whichever template fields the action's type carries; a
// Partial over every config shape types that lookup without narrowing the union.
type AnyActionConfig = Partial<SlackActionConfig & TeamsActionConfig & JiraActionConfig & HttpActionConfig>;

interface RunActionAlertRef {
	id?: string;
}

interface RunActionBody {
	alert?: RunActionAlertRef;
}

export const actionHandlers = [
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
		const body = (await request.json().catch(() => ({}))) as RunActionBody;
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
];
