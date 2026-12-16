import { AlertCallback, AlertCallbackWithSecret } from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { playgroundState, randomId } from '../state';
import { API_BASE } from './shared';

export const callbackHandlers = [
	// ==================== CALLBACKS ====================
	// Configuration only: the sandbox has no server to send from, so nothing is delivered.
	http.get(`${API_BASE}/callbacks`, () => {
		return HttpResponse.json({ success: true, data: playgroundState.callbacks });
	}),

	// Like the server, the secret is returned on create and on a rotation only.
	http.post(`${API_BASE}/callbacks`, async ({ request }) => {
		const body = (await request.json()) as Partial<AlertCallbackWithSecret>;
		const callback: AlertCallback = {
			id: randomId(),
			name: body.name ?? 'Callback',
			url: body.url ?? '',
			method: body.method ?? 'POST',
			headers: body.headers ?? null,
			bodyTemplate: body.bodyTemplate ?? null,
			events: body.events ?? [],
			enabled: body.enabled ?? false,
			lastStatus: null,
			lastError: null,
			lastSentAt: null,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		playgroundState.callbacks = [callback, ...playgroundState.callbacks];
		const created: AlertCallbackWithSecret = {
			...callback,
			secret: body.secret ?? `playground-secret-${randomId()}`,
		};
		return HttpResponse.json({ success: true, data: created, message: 'Callback created' }, { status: 201 });
	}),

	http.post(`${API_BASE}/callbacks/test`, () => {
		return HttpResponse.json({
			success: true,
			data: { ok: true, statusCode: 200, message: 'Test sent (playground — no real request made).' },
		});
	}),

	http.put(`${API_BASE}/callbacks/:id`, async ({ params, request }) => {
		const id = Number(params.id);
		const existing = playgroundState.callbacks.find((c) => c.id === id);
		if (!existing) {
			return HttpResponse.json({ success: false, error: 'Callback not found' }, { status: 404 });
		}
		const { secret, ...body } = (await request.json()) as Partial<AlertCallbackWithSecret>;
		const updated: AlertCallback = { ...existing, ...body, updatedAt: new Date().toISOString() };
		playgroundState.callbacks = playgroundState.callbacks.map((c) => (c.id === id ? updated : c));
		return HttpResponse.json({
			success: true,
			data: secret !== undefined ? { ...updated, secret } : updated,
			message: 'Callback updated',
		});
	}),

	http.delete(`${API_BASE}/callbacks/:id`, ({ params }) => {
		const id = Number(params.id);
		playgroundState.callbacks = playgroundState.callbacks.filter((c) => c.id !== id);
		return HttpResponse.json({ success: true, message: 'Callback deleted' });
	}),
];
