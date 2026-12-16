import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import Login, { SESSION_EXPIRED_MESSAGE } from '@/pages/Login';
import { AUTH_TOKEN_STORAGE_KEY, AUTH_TOKEN_STORED_AT_KEY } from '@/lib/auth';
import { render, screen, waitFor } from './test-utils';

// Sent to the login page by an expired session, a person is told why — not left with a
// bare form or a generic error — and after signing in lands back where the session ended.

const jsonResponse = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const stubRequests = () =>
	vi.stubGlobal(
		'fetch',
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith('/users/login')) {
				return Promise.resolve(jsonResponse({ success: true, data: { id: 1 }, token: 'new.session.token' }));
			}
			return Promise.resolve(jsonResponse({ success: true, data: { isEmailEnabled: false } }));
		})
	);

const openLoginAt = (search: string) => {
	window.location.pathname = '/login';
	window.location.search = search;
	window.location.href = `http://localhost/login${search}`;
};

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	vi.unstubAllGlobals();
	window.location.pathname = '/';
	window.location.search = '';
});

describe('Login after a session expired', () => {
	test('says the session expired and, after signing in, returns to where it ended', async () => {
		stubRequests();
		openLoginAt('?expired=true&next=%2Fmute-policies%3Ftab%3Drules');
		const user = userEvent.setup();
		render(<Login />);

		expect(screen.getByRole('alert')).toHaveTextContent(SESSION_EXPIRED_MESSAGE);

		await user.type(screen.getByLabelText('Username or email'), 'shift1');
		await user.type(screen.getByPlaceholderText('Password'), 'shift-password');
		await user.click(screen.getByRole('button', { name: 'Login' }));

		await waitFor(() => expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBe('new.session.token'));
		expect(Number(localStorage.getItem(AUTH_TOKEN_STORED_AT_KEY))).toBeGreaterThan(0);
		expect(window.location.href).toBe('/mute-policies?tab=rules');
	});

	test('an off-site or auth-page next is ignored in favour of home', async () => {
		stubRequests();
		openLoginAt('?expired=true&next=https%3A%2F%2Fevil.example%2F');
		const user = userEvent.setup();
		render(<Login />);

		await user.type(screen.getByLabelText('Username or email'), 'shift1');
		await user.type(screen.getByPlaceholderText('Password'), 'shift-password');
		await user.click(screen.getByRole('button', { name: 'Login' }));

		await waitFor(() => expect(window.location.href).toBe('/'));
	});

	test('a plain visit shows no notice', async () => {
		stubRequests();
		openLoginAt('');
		render(<Login />);
		await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});
});
