import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	AUTH_TOKEN_STORAGE_KEY,
	AUTH_TOKEN_STORED_AT_KEY,
	getSessionExpiresAt,
	loginUrlForExpiredSession,
	safeReturnPath,
	storeSessionToken,
} from '@/lib/auth';
import {
	SESSION_RECHECK_MS,
	SESSION_WARNING_BEFORE_MS,
	SESSION_WARNING_TITLE,
	useSessionExpiry,
} from '@/hooks/useSessionExpiry';
import { AllTheProviders } from './TestProviders';

// A login lasts one shift (7h by default), so a session now ends during the working day.
// The client warns shortly before the token expires and, when it is due, asks the server;
// a 401 ends the session with the login page told why (?expired=true) and where to come
// back to (?next=...). The server's answer, not this browser's clock, is what logs out.

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { toast } from '@/hooks/use-toast';

// An unsigned token is enough: the client only decodes the payload.
const tokenFor = (payload: Record<string, unknown>) =>
	['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify(payload)).replace(/=+$/, ''), 'sig'].join('.');

const jsonResponse = (body: unknown, status: number) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// The server's verdict on the token when the client thinks it is due.
const serverSays = (status: 200 | 401) =>
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				status === 200
					? jsonResponse({ success: true, data: { id: 7 } }, 200)
					: jsonResponse({ success: false, error: 'Invalid or expired JWT token' }, 401)
			)
		)
	);

const profileChecks = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/users/profile'));

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = new Date('2026-12-16T09:00:00.000Z').getTime();

// A token issued by a server whose clock is `serverSkewMs` away from this browser's,
// stored the way the app stores it (with the arrival time on this clock).
const storeTokenExpiringIn = (expiresInMs: number, serverSkewMs = 0) => {
	const serverNow = Date.now() + serverSkewMs;
	storeSessionToken(
		tokenFor({
			id: 7,
			username: 'shift1',
			role: 'editor',
			iat: Math.floor(serverNow / 1000),
			exp: Math.floor((serverNow + expiresInMs) / 1000),
		})
	);
};

const renderGuardHook = () => renderHook(() => useSessionExpiry(), { wrapper: AllTheProviders });

describe('safeReturnPath', () => {
	test('keeps a same-origin path with its query and hash, sends everything else home', () => {
		expect(safeReturnPath('/mute-policies?tab=rules')).toBe('/mute-policies?tab=rules');
		expect(safeReturnPath('/alerts#details')).toBe('/alerts#details');
		expect(safeReturnPath('/')).toBe('/');
		expect(safeReturnPath(null)).toBe('/');
		expect(safeReturnPath('')).toBe('/');
		expect(safeReturnPath('https://evil.example/')).toBe('/');
		expect(safeReturnPath(`${window.location.origin}/alerts`)).toBe('/alerts');
		expect(safeReturnPath('//evil.example/')).toBe('/');
		expect(safeReturnPath('/\\evil.example')).toBe('/');
	});

	test('is judged the way the browser parses it: control characters cannot hide a second slash', () => {
		expect(safeReturnPath('/\n/evil.example/')).toBe('/');
		expect(safeReturnPath('/\t/evil.example/')).toBe('/');
		expect(safeReturnPath('/\r\n/evil.example/')).toBe('/');
		expect(safeReturnPath(' //evil.example/')).toBe('/');
		expect(safeReturnPath('/\n\\evil.example/')).toBe('/');
		expect(safeReturnPath('javascript:alert(1)')).toBe('/');
	});

	test('a same-origin path whose pathname begins with two slashes is refused: assigned, it would read as protocol-relative', () => {
		expect(safeReturnPath('/.//evil.example/path')).toBe('/');
		expect(safeReturnPath('/..//evil.example/path')).toBe('/');
		expect(safeReturnPath('/./\\evil.example/path')).toBe('/');
		expect(safeReturnPath('/a/..//evil.example')).toBe('/');
		// A single leading slash after normalisation is fine.
		expect(safeReturnPath('/./alerts/../mute-policies?tab=rules')).toBe('/mute-policies?tab=rules');
	});

	test('never returns to an auth page, however the router would spell it', () => {
		expect(safeReturnPath('/login')).toBe('/');
		expect(safeReturnPath('/login?expired=true')).toBe('/');
		expect(safeReturnPath('/LOGIN')).toBe('/');
		expect(safeReturnPath('/login/')).toBe('/');
		expect(safeReturnPath('/Login//?next=x')).toBe('/');
		expect(safeReturnPath('/Register/')).toBe('/');
		expect(safeReturnPath('/register')).toBe('/');
		expect(safeReturnPath('/forgot-password')).toBe('/');
		expect(safeReturnPath('/reset-password?token=x')).toBe('/');
	});
});

describe('loginUrlForExpiredSession', () => {
	test('carries the notice flag and, when there is somewhere to go back to, the path', () => {
		expect(loginUrlForExpiredSession('/mute-policies?tab=rules')).toBe(
			'/login?expired=true&next=%2Fmute-policies%3Ftab%3Drules'
		);
		expect(loginUrlForExpiredSession('/')).toBe('/login?expired=true');
		expect(loginUrlForExpiredSession('/login')).toBe('/login?expired=true');
	});
});

describe('getSessionExpiresAt', () => {
	afterEach(() => localStorage.clear());

	test('is null without a usable token', () => {
		expect(getSessionExpiresAt()).toBeNull();
		localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'not-a-token');
		expect(getSessionExpiresAt()).toBeNull();
		localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, tokenFor({ id: 1, role: 'viewer', iat: 1, exp: 0 }));
		expect(getSessionExpiresAt()).toBeNull();
	});

	test('counts the token lifetime (exp - iat) from when it was stored on this clock', () => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		// Server clock 10 minutes behind this browser: iat/exp are both "early".
		storeTokenExpiringIn(7 * HOUR, -10 * MINUTE);
		expect(localStorage.getItem(AUTH_TOKEN_STORED_AT_KEY)).toBe(String(NOW));
		expect(getSessionExpiresAt()).toBe(NOW + 7 * HOUR);
		// Server clock 3 hours ahead: still 7 hours from now, here.
		storeTokenExpiringIn(7 * HOUR, 3 * HOUR);
		expect(getSessionExpiresAt()).toBe(NOW + 7 * HOUR);
		vi.useRealTimers();
	});

	test('a token stored before the arrival time was recorded falls back to its exp', () => {
		localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, tokenFor({ id: 1, role: 'viewer', iat: 1, exp: 1_765_000_000 }));
		expect(getSessionExpiresAt()).toBe(1_765_000_000_000);
		localStorage.setItem(AUTH_TOKEN_STORED_AT_KEY, 'garbage');
		expect(getSessionExpiresAt()).toBe(1_765_000_000_000);
	});
});

describe('useSessionExpiry', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(NOW);
		window.location.pathname = '/mute-policies';
		window.location.search = '?tab=rules';
		window.location.href = 'http://localhost/mute-policies?tab=rules';
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.mocked(toast).mockReset();
		localStorage.clear();
		window.location.pathname = '/';
		window.location.search = '';
	});

	const advance = async (ms: number) => {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(ms);
		});
	};

	test('warns five minutes before the token expires, then asks the server and ends the session on its 401', async () => {
		serverSays(401);
		storeTokenExpiringIn(20 * MINUTE);
		renderGuardHook();

		await advance(15 * MINUTE - 1000);
		expect(toast).not.toHaveBeenCalled();

		await advance(1000);
		expect(toast).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({ title: SESSION_WARNING_TITLE, duration: SESSION_WARNING_BEFORE_MS })
		);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();

		await advance(SESSION_WARNING_BEFORE_MS - 1000);
		expect(profileChecks()).toHaveLength(0);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();

		await advance(1000);
		expect(profileChecks()).toHaveLength(1);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
		expect(window.location.href).toBe('/login?expired=true&next=%2Fmute-policies%3Ftab%3Drules');
	});

	test('a token already inside the warning window warns at once, and only once', async () => {
		serverSays(401);
		storeTokenExpiringIn(2 * MINUTE);
		renderGuardHook();
		await advance(0);
		expect(toast).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ duration: 2 * MINUTE }));

		await advance(MINUTE);
		expect(toast).toHaveBeenCalledTimes(1);
	});

	test('a token that already expired is checked with the server immediately', async () => {
		serverSays(401);
		storeTokenExpiringIn(-MINUTE);
		renderGuardHook();
		await advance(0);
		expect(profileChecks()).toHaveLength(1);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
		expect(window.location.href).toBe('/login?expired=true&next=%2Fmute-policies%3Ftab%3Drules');
		expect(toast).not.toHaveBeenCalled();
	});

	test('a browser clock behind the server still gets the warning five minutes before the end', async () => {
		serverSays(401);
		// Server 10 minutes ahead of this browser; by exp alone the warning would come 10
		// minutes late — after the token is already refused.
		storeTokenExpiringIn(20 * MINUTE, 10 * MINUTE);
		renderGuardHook();
		await advance(15 * MINUTE - 1000);
		expect(toast).not.toHaveBeenCalled();
		await advance(1000);
		expect(toast).toHaveBeenCalledTimes(1);
		expect(profileChecks()).toHaveLength(0);
	});

	test('a browser clock ahead of the server: no false warning, the end is checked on time', async () => {
		serverSays(401);
		// 25 minutes, not 20: the warning is shown once per expiry instant, and the previous
		// test's token expired at the same moment on this (fake) clock.
		storeTokenExpiringIn(25 * MINUTE, -3 * HOUR);
		renderGuardHook();
		await advance(19 * MINUTE);
		expect(toast).not.toHaveBeenCalled();
		await advance(MINUTE);
		expect(toast).toHaveBeenCalledTimes(1);
		await advance(SESSION_WARNING_BEFORE_MS);
		expect(profileChecks()).toHaveLength(1);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
	});

	test('when the token looks due here but the server still accepts it, nobody is logged out: it is asked again later', async () => {
		serverSays(200);
		// A token stored before arrival times were recorded, judged by its exp alone, on a
		// browser whose clock is far ahead.
		localStorage.setItem(
			AUTH_TOKEN_STORAGE_KEY,
			tokenFor({
				id: 7,
				role: 'editor',
				iat: Math.floor((NOW - 10 * HOUR) / 1000),
				exp: Math.floor((NOW - 3 * HOUR) / 1000),
			})
		);
		renderGuardHook();
		await advance(0);
		expect(profileChecks()).toHaveLength(1);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();
		expect(window.location.href).toBe('http://localhost/mute-policies?tab=rules');

		await advance(SESSION_RECHECK_MS);
		expect(profileChecks()).toHaveLength(2);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();
	});

	test('a storage event while the server is being asked does not start a second polling chain', async () => {
		// The server answers only when released, so the check is pending for a while.
		let release: (() => void) | null = null;
		vi.stubGlobal(
			'fetch',
			vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						release = () => resolve(jsonResponse({ success: true, data: { id: 7 } }, 200));
					})
			)
		);
		localStorage.setItem(
			AUTH_TOKEN_STORAGE_KEY,
			tokenFor({
				id: 7,
				role: 'editor',
				iat: Math.floor((NOW - 10 * HOUR) / 1000),
				exp: Math.floor((NOW - 3 * HOUR) / 1000),
			})
		);
		renderGuardHook();
		await advance(0);
		expect(profileChecks()).toHaveLength(1);

		// Another tab writes to localStorage (any key) while the check is pending.
		act(() => {
			window.dispatchEvent(new StorageEvent('storage', { key: 'sidebar' }));
		});
		await advance(0);
		expect(profileChecks()).toHaveLength(1);

		await act(async () => {
			release?.();
			await Promise.resolve();
		});
		await advance(0);
		// The restart requested meanwhile judged the token again: one more check, no more.
		expect(profileChecks()).toHaveLength(2);
		await act(async () => {
			release?.();
			await Promise.resolve();
		});
		await advance(SESSION_RECHECK_MS);
		// One chain: one check per recheck interval, not two.
		expect(profileChecks()).toHaveLength(3);
	});

	test('a replacement token stored during a slow server check still gets its warning on time', async () => {
		let release: (() => void) | null = null;
		vi.stubGlobal(
			'fetch',
			vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						release = () => resolve(jsonResponse({ success: true, data: { id: 7 } }, 200));
					})
			)
		);
		localStorage.setItem(
			AUTH_TOKEN_STORAGE_KEY,
			tokenFor({
				id: 7,
				role: 'editor',
				iat: Math.floor((NOW - 10 * HOUR) / 1000),
				exp: Math.floor((NOW - 3 * HOUR) / 1000),
			})
		);
		renderGuardHook();
		await advance(0);
		expect(profileChecks()).toHaveLength(1);

		// Another tab logs in; the new token has 8 minutes left. The check is still stalled.
		storeTokenExpiringIn(8 * MINUTE);
		act(() => {
			window.dispatchEvent(new StorageEvent('storage', { key: AUTH_TOKEN_STORAGE_KEY }));
		});
		await advance(3 * MINUTE);
		expect(toast).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ duration: 5 * MINUTE }));
		// Still only the one, stalled, check.
		expect(profileChecks()).toHaveLength(1);

		await act(async () => {
			release?.();
			await Promise.resolve();
		});
		await advance(0);
		expect(profileChecks()).toHaveLength(1);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();
	});

	test('a check that completes keeps the warning timer a replacement token armed meanwhile', async () => {
		let release: (() => void) | null = null;
		vi.stubGlobal(
			'fetch',
			vi.fn(
				() =>
					new Promise<Response>((resolve) => {
						release = () => resolve(jsonResponse({ success: true, data: { id: 7 } }, 200));
					})
			)
		);
		localStorage.setItem(
			AUTH_TOKEN_STORAGE_KEY,
			tokenFor({
				id: 7,
				role: 'editor',
				iat: Math.floor((NOW - 10 * HOUR) / 1000),
				exp: Math.floor((NOW - 3 * HOUR) / 1000),
			})
		);
		renderGuardHook();
		await advance(0);

		// Replacement with 5m30s left: its warning is due in 30 seconds.
		storeTokenExpiringIn(5 * MINUTE + 30 * 1000);
		act(() => {
			window.dispatchEvent(new StorageEvent('storage', { key: AUTH_TOKEN_STORAGE_KEY }));
		});
		// The stalled check completes 10 seconds later, before the warning boundary.
		await advance(10 * 1000);
		await act(async () => {
			release?.();
			await Promise.resolve();
		});
		await advance(0);
		expect(toast).not.toHaveBeenCalled();

		// The warning still comes at its own time, not a minute later.
		await advance(20 * 1000);
		expect(toast).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ duration: 5 * MINUTE }));
		expect(profileChecks()).toHaveLength(1);
	});

	test('a token re-issued before the timer fires is re-armed, not ended', async () => {
		serverSays(401);
		storeTokenExpiringIn(20 * MINUTE);
		renderGuardHook();
		await advance(10 * MINUTE);

		// A password change stores a fresh 7h token without navigating.
		storeTokenExpiringIn(7 * HOUR);
		await advance(10 * MINUTE + 1000);
		expect(toast).not.toHaveBeenCalled();
		expect(profileChecks()).toHaveLength(0);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();

		// The new token is watched from where it stands: warned at its own T-5m.
		await advance(7 * HOUR - 10 * MINUTE - 1000 - SESSION_WARNING_BEFORE_MS);
		expect(toast).toHaveBeenCalledTimes(1);
	});

	test('a login in another tab re-arms through the storage event', async () => {
		serverSays(401);
		storeTokenExpiringIn(20 * MINUTE);
		renderGuardHook();

		storeTokenExpiringIn(3 * MINUTE);
		act(() => {
			window.dispatchEvent(new StorageEvent('storage', { key: AUTH_TOKEN_STORAGE_KEY }));
		});
		await advance(0);
		expect(toast).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ duration: 3 * MINUTE }));
	});

	test('a session longer than the timer ceiling is re-armed when the clamped timer fires, not ended', async () => {
		serverSays(401);
		storeTokenExpiringIn(30 * 24 * HOUR);
		renderGuardHook();
		await advance(2 ** 31);
		expect(toast).not.toHaveBeenCalled();
		expect(profileChecks()).toHaveLength(0);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();
	});

	test('without a token nothing is scheduled', async () => {
		serverSays(401);
		renderGuardHook();
		await advance(8 * HOUR);
		expect(toast).not.toHaveBeenCalled();
		expect(profileChecks()).toHaveLength(0);
		expect(window.location.href).toBe('http://localhost/mute-policies?tab=rules');
	});

	test('unmounting clears the timer', async () => {
		serverSays(401);
		storeTokenExpiringIn(20 * MINUTE);
		const { unmount } = renderGuardHook();
		unmount();
		await advance(30 * MINUTE);
		expect(toast).not.toHaveBeenCalled();
		expect(profileChecks()).toHaveLength(0);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();
	});
});
