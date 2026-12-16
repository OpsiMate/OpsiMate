import { http, HttpResponse } from 'msw';
import { playgroundState, randomId } from '../state';
import { API_BASE, nowIso } from './shared';

interface CreateTagBody {
	name: string;
	color: string;
}

export const tagHandlers = [
	// ==================== TAGS ====================
	http.get(`${API_BASE}/tags`, () => {
		return HttpResponse.json({
			success: true,
			data: playgroundState.tags,
		});
	}),

	http.post(`${API_BASE}/tags`, async ({ request }) => {
		const body = (await request.json()) as CreateTagBody;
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
];
