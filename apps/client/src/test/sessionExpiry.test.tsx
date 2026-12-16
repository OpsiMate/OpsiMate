import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AUTH_TOKEN_STORAGE_KEY, getSessionExpiresAt, loginUrlForExpiredSession, safeReturnPath } from '@/lib/auth';
import { SESSION_WARNING_BEFORE_MS, SESSION_WARNING_TITLE, useSessionExpiry } from '@/hooks/useSessionExpiry';
import { AllTheProviders } from './TestProviders';

// A login lasts one shift (7h by default), so a session now ends during the working day.
// The client warns shortly before the token expires and ends the session on time, with
// the login page told why (?expired=true) and where to come back to (?next=...).

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { toast } from '@/hooks/use-toast';

// An unsigned token is enough: the client only decodes the payload.
const tokenFor = (payload: Record<string, unknown>) =>
	['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify(payload)).replace(/=+$/, ''), 'sig'].join('.');

const MINUTE = 60 * 1000;
const NOW = new Date('2026-12-16T09:00:00.000Z').getTime();

const loginAt = (expiresInMs: number) => {
	localStorage.setItem(
		AUTH_TOKEN_STORAGE_KEY,
		tokenFor({
			id: 7,
			username: 'shift1',
			role: 'editor',
			iat: Math.floor(NOW / 1000),
			exp: Math.floor((NOW + expiresInMs) / 1000),
		})
	);
};

const renderGuardHook = () => renderHook(() => useSessionExpiry(), { wrapper: AllTheProviders });

describe('safeReturnPath', () => {
	test('keeps a same-origin path with its query, sends everything else home', () => {
		expect(safeReturnPath('/mute-policies?tab=rules')).toBe('/mute-policies?tab=rules');
		expect(safeReturnPath(null)).toBe('/');
		expect(safeReturnPath('')).toBe('/');
		expect(safeReturnPath('https://evil.example/')).toBe('/');
		expect(safeReturnPath('//evil.example/')).toBe('/');
		expect(safeReturnPath('/\\evil.example')).toBe('/');
	});

	test('never returns to an auth page', () => {
		expect(safeReturnPath('/login')).toBe('/');
		expect(safeReturnPath('/login?expired=true')).toBe('/');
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

	test('is the token exp in ms, or null without a usable token', () => {
		expect(getSessionExpiresAt()).toBeNull();
		localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, 'not-a-token');
		expect(getSessionExpiresAt()).toBeNull();
		localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, tokenFor({ id: 1, role: 'viewer', iat: 1, exp: 0 }));
		expect(getSessionExpiresAt()).toBeNull();
		localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, tokenFor({ id: 1, role: 'viewer', iat: 1, exp: 1_765_000_000 }));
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
		vi.mocked(toast).mockReset();
		localStorage.clear();
		window.location.pathname = '/';
		window.location.search = '';
	});

	test('warns five minutes before the token expires, then ends the session on time with the way back', () => {
		loginAt(20 * MINUTE);
		renderGuardHook();

		act(() => vi.advanceTimersByTime(15 * MINUTE - 1000));
		expect(toast).not.toHaveBeenCalled();

		act(() => vi.advanceTimersByTime(1000));
		expect(toast).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({ title: SESSION_WARNING_TITLE, duration: SESSION_WARNING_BEFORE_MS })
		);
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();

		act(() => vi.advanceTimersByTime(SESSION_WARNING_BEFORE_MS - 1000));
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();

		act(() => vi.advanceTimersByTime(1000));
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
		expect(window.location.href).toBe('/login?expired=true&next=%2Fmute-policies%3Ftab%3Drules');
	});

	test('a token already inside the warning window warns at once, and only once across re-renders', () => {
		loginAt(2 * MINUTE);
		const { rerender } = renderGuardHook();
		expect(toast).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ duration: 2 * MINUTE }));

		rerender();
		expect(toast).toHaveBeenCalledTimes(1);
	});

	test('a token that already expired ends the session immediately', () => {
		loginAt(-MINUTE);
		renderGuardHook();
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
		expect(window.location.href).toBe('/login?expired=true&next=%2Fmute-policies%3Ftab%3Drules');
		expect(toast).not.toHaveBeenCalled();
	});

	test('without a token nothing is scheduled', () => {
		renderGuardHook();
		act(() => vi.advanceTimersByTime(8 * 60 * MINUTE));
		expect(toast).not.toHaveBeenCalled();
		expect(window.location.href).toBe('http://localhost/mute-policies?tab=rules');
	});

	test('unmounting clears the timers', () => {
		loginAt(20 * MINUTE);
		const { unmount } = renderGuardHook();
		unmount();
		act(() => vi.advanceTimersByTime(30 * MINUTE));
		expect(toast).not.toHaveBeenCalled();
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).not.toBeNull();
	});
});
