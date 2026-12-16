import { http, HttpResponse } from 'msw';
import { getPlaygroundUser, playgroundState } from '../state';
import { API_BASE } from './shared';

interface UpdateProfileBody {
	fullName: string;
	phoneNumber?: string;
	newPassword?: string;
}

export const userHandlers = [
	// ==================== USERS ====================
	http.get(`${API_BASE}/users`, () => {
		return HttpResponse.json({
			success: true,
			data: playgroundState.users,
		});
	}),

	http.get(`${API_BASE}/users/exists`, () => {
		return HttpResponse.json({ success: true, exists: true });
	}),

	http.get(`${API_BASE}/users/me`, () => {
		return HttpResponse.json({
			success: true,
			data: getPlaygroundUser(),
		});
	}),

	http.get(`${API_BASE}/users/profile`, () => {
		// Serve from state so seeded/edited fields (e.g. phone number) show up.
		const user = playgroundState.users.find((u) => u.id === getPlaygroundUser().id) ?? getPlaygroundUser();
		return HttpResponse.json({
			success: true,
			data: user,
		});
	}),

	http.patch(`${API_BASE}/users/profile`, async ({ request }) => {
		const body = (await request.json()) as UpdateProfileBody;
		const user = playgroundState.users.find((u) => u.id === getPlaygroundUser().id);
		if (user) {
			user.fullName = body.fullName;
			user.phoneNumber = body.phoneNumber || null;
		}
		return HttpResponse.json({
			success: true,
			data: { user: { ...getPlaygroundUser(), fullName: body.fullName, phoneNumber: body.phoneNumber || null } },
		});
	}),
];
