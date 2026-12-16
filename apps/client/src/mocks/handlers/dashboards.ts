import { http, HttpResponse } from 'msw';
import { playgroundState, randomId } from '../state';
import { API_BASE, nowIso } from './shared';

interface DashboardTagEntry {
	dashboardId: string;
	tags: typeof playgroundState.tags;
}

interface AddDashboardTagBody {
	tagId: number;
}

export const dashboardHandlers = [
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
		const dashboardTags: DashboardTagEntry[] = [];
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
		const body = (await request.json()) as AddDashboardTagBody;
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
];
