import { http, HttpResponse } from 'msw';
import { API_BASE } from './shared';

export const customFieldHandlers = [
	// ==================== CUSTOM FIELDS (stub) ====================
	http.get(`${API_BASE}/custom-fields`, () => {
		return HttpResponse.json({ success: true, data: { fields: [] } });
	}),
];
