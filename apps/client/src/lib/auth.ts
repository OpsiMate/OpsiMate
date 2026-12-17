import { Logger, Role } from '@OpsiMate/shared';
import { jwtDecode } from 'jwt-decode';
import { getPlaygroundUser, isPlaygroundMode } from './playground';
import { ROUTES } from './routes';

export const AUTH_TOKEN_STORAGE_KEY = 'jwt';
// When the token in AUTH_TOKEN_STORAGE_KEY was stored, by this browser's clock. The token's
// own iat/exp are server time; this is what lets its remaining lifetime be measured here
// without trusting the two clocks to agree.
export const AUTH_TOKEN_STORED_AT_KEY = 'jwt_stored_at';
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

// Every place that receives a login token (login, register, a password change) stores it
// through here, with the moment it arrived, so the session's remaining lifetime can be
// measured on this clock. Clearing goes through clearSessionToken for the same reason.
export function storeSessionToken(token: string): void {
	localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
	localStorage.setItem(AUTH_TOKEN_STORED_AT_KEY, String(Date.now()));
}

export function clearSessionToken(): void {
	localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
	localStorage.removeItem(AUTH_TOKEN_STORED_AT_KEY);
}

// When the current login token stops being accepted, in ms since the epoch on this
// browser's clock; null without a token, in the playground, or for a token without exp.
//
// The token's iat and exp are the server's clock. A workstation's clock is routinely
// minutes off, and judging exp against Date.now() would then warn too early, too late or
// never. So the lifetime is taken from the token (exp - iat) and counted from the moment
// the token was stored here — both ends on the same clock. A token stored before this
// record existed falls back to exp as given.
export function getSessionExpiresAt(): number | null {
	if (isPlaygroundMode()) return null;
	const user = getCurrentUser();
	if (!user || typeof user.exp !== 'number' || !Number.isFinite(user.exp) || user.exp <= 0) return null;
	const storedAt = Number(localStorage.getItem(AUTH_TOKEN_STORED_AT_KEY));
	const lifetimeMs = typeof user.iat === 'number' && Number.isFinite(user.iat) ? (user.exp - user.iat) * 1000 : NaN;
	if (Number.isFinite(storedAt) && storedAt > 0 && Number.isFinite(lifetimeMs) && lifetimeMs > 0) {
		return storedAt + lifetimeMs;
	}
	return user.exp * 1000;
}

// Where to send the person after they log in again: only a same-origin path is honoured,
// and the auth pages themselves are never a destination. The value is parsed the way the
// browser will parse it when it is assigned to location.href — a prefix check is not
// enough: "/\n/evil.example" starts with a single slash, but the URL parser drops the
// newline and reads a protocol-relative "//evil.example". What comes back is rebuilt from
// the parsed parts, so it carries nothing the parser would have stripped.
export function safeReturnPath(raw: string | null | undefined): string {
	if (!raw) return ROUTES.home;
	let url: URL;
	try {
		url = new URL(raw, window.location.origin);
	} catch {
		return ROUTES.home;
	}
	if (url.origin !== window.location.origin) return ROUTES.home;
	// The rebuilt path is itself assigned to location.href later, and a pathname may
	// legitimately begin with "//" ("/.//evil.example" resolves to one) — which the
	// browser would then read as a protocol-relative URL. Such a path is never a page here.
	if (/^[/\\]{2}/.test(url.pathname)) return ROUTES.home;
	// Compared the way the router matches: case-insensitively, trailing slash or not —
	// "/LOGIN/" is the login page too.
	const pathname = url.pathname.toLowerCase().replace(/\/+$/, '') || '/';
	const authPages: string[] = [ROUTES.login, ROUTES.register, ROUTES.forgotPassword, ROUTES.resetPassword];
	if (authPages.includes(pathname)) return ROUTES.home;
	return url.pathname + url.search + url.hash;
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
	clearSessionToken();
	window.location.href = ROUTES.login;
}

// The session ended (the token expired, or the server stopped accepting it): drop it and
// go to the login page with the notice and the way back. Same full navigation as logout.
export function endExpiredSession(): void {
	clearSessionToken();
	window.location.href = loginUrlForExpiredSession();
}
