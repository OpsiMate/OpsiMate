import { http, HttpResponse } from 'msw';
import { playgroundState, randomId } from '../state';
import { API_BASE, nowIso } from './shared';

export const mutePolicyHandlers = [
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
];
