import { http, HttpResponse } from 'msw';
import { playgroundState, randomId } from '../state';
import { API_BASE, nowIso } from './shared';

export const savedViewHandlers = [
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
];
