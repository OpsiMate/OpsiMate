import { http, HttpResponse } from 'msw';
import { API_BASE } from './shared';

export const secretHandlers = [
	// ==================== SECRETS (stub) ====================
	http.get(`${API_BASE}/secrets`, () => {
		return HttpResponse.json({ success: true, data: { secrets: [] } });
	}),
];
