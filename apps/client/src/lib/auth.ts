import { Logger, Role } from '@OpsiMate/shared';
import { jwtDecode } from 'jwt-decode';
import { getPlaygroundUser, isPlaygroundMode } from './playground';
import { ROUTES } from './routes';

export const AUTH_TOKEN_STORAGE_KEY = 'jwt';
// Query parameters the login page reads: ?expired=true shows the "session expired" notice,
// ?next=/path brings the person back to where the session ended.
export const SESSION_EXPIRED_QUERY = 'expired';
export const LOGIN_NEXT_QUERY = 'next';

const logger = new Logger('auth');

export interface JWTPayload {
	id: number;
	// Absent on tokens issued before accounts had usernames; present on every new one.
	username?: string;
	// null for an account without a contact address (absent on old tokens too).
	email?: string | null;
	role: Role;
	iat: number;
	exp: number;
}

export function getCurrentUser(): JWTPayload | null {
	if (isPlaygroundMode()) {
		const playgroundUser = getPlaygroundUser();
		return {
			id: Number(playgroundUser.id) || 0,
			email: playgroundUser.email,
			role: playgroundUser.role,
			iat: 0,
			exp: 0,
		};
	}

	const token = localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
	if (!token) return null;

	try {
		return jwtDecode<JWTPayload>(token);
	} catch (error) {
		logger.error('Failed to decode JWT token:', error);
		return null;
	}
}

export function isAdmin(): boolean {
	const user = getCurrentUser();
	return user?.role === Role.Admin;
}

export function isEditor(): boolean {
	const user = getCurrentUser();
	return user?.role === Role.Admin || user?.role === Role.Editor;
}

export function isViewer(): boolean {
	const user = getCurrentUser();
	return user?.role === Role.Viewer;
}
export function isOperation(): boolean {
	const user = getCurrentUser();
	return user?.role === Role.Operation;
}
export function getUserRole(): Role | null {
	const user = getCurrentUser();
	return user?.role || null;
}

// When the current login token stops being accepted, in ms since the epoch; null without a
// token, in the playground, or for a token that carries no exp.
export function getSessionExpiresAt(): number | null {
	if (isPlaygroundMode()) return null;
	const user = getCurrentUser();
	if (!user || typeof user.exp !== 'number' || !Number.isFinite(user.exp) || user.exp <= 0) return null;
	return user.exp * 1000;
}

// Where to send the person after they log in again: only a same-origin path is honoured
// (anything else — an absolute URL, a protocol-relative "//evil" — goes home) and the
// auth pages themselves are never a destination.
export function safeReturnPath(raw: string | null | undefined): string {
	if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return ROUTES.home;
	const pathname = raw.split(/[?#]/)[0];
	const authPages: string[] = [ROUTES.login, ROUTES.register, ROUTES.forgotPassword, ROUTES.resetPassword];
	return authPages.includes(pathname) ? ROUTES.home : raw;
}

// The login page URL for a session that ended: the notice flag, plus where the person
// was so they land back there after signing in.
export function loginUrlForExpiredSession(from: string = window.location.pathname + window.location.search): string {
	const params = new URLSearchParams({ [SESSION_EXPIRED_QUERY]: 'true' });
	const next = safeReturnPath(from);
	if (next !== ROUTES.home) params.set(LOGIN_NEXT_QUERY, next);
	return `${ROUTES.login}?${params.toString()}`;
}

// Clears the session and sends the browser to the login page. A full navigation, not a
// router push: every in-memory cache (queries, dashboard state) must go with the token.
export function logout(): void {
	localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
	window.location.href = ROUTES.login;
}

// The session ended (the token expired, or the server stopped accepting it): drop it and
// go to the login page with the notice and the way back. Same full navigation as logout.
export function endExpiredSession(): void {
	localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
	window.location.href = loginUrlForExpiredSession();
}
