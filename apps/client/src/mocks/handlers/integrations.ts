import { http, HttpResponse } from 'msw';
import { playgroundState } from '../state';
import { API_BASE } from './shared';

export const integrationHandlers = [
	// ==================== INTEGRATIONS ====================
	http.get(`${API_BASE}/integrations`, () => {
		return HttpResponse.json({
			success: true,
			data: { integrations: playgroundState.integrations },
		});
	}),
];
