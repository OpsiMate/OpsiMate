import { toast } from '@/hooks/use-toast';
import { endExpiredSession, getSessionExpiresAt } from '@/lib/auth';
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

// A login lasts one shift (auth.session_ttl, 7h by default), so a session now ends in the
// middle of a working day. Without this the first sign would be a request failing with a
// 401 — often the one saving a comment someone just typed — and the full-page redirect
// that follows takes the typed text with it. So: a heads-up toast shortly before the token
// expires, and when it does, the redirect to the login page happens at once, with the
// notice and the way back, instead of at the next failing request.

export const SESSION_WARNING_BEFORE_MS = 5 * 60 * 1000;
export const SESSION_WARNING_TITLE = 'Your session ends in 5 minutes';
export const SESSION_WARNING_DESCRIPTION =
	'Finish and save what you are working on — you will be asked to log in again, and anything not saved is lost.';
// setTimeout overflows above this and fires immediately; a token that lives longer than
// ~24.8 days is re-armed when the timer wakes.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

// The token whose warning already showed: a route change re-arms the timers, and must not
// repeat the toast for the same session.
let warnedForExpiry: number | null = null;

export const useSessionExpiry = () => {
	const { pathname } = useLocation();

	useEffect(() => {
		const expiresAt = getSessionExpiresAt();
		if (expiresAt === null) return;

		const now = Date.now();
		const untilExpiry = expiresAt - now;
		if (untilExpiry <= 0) {
			endExpiredSession();
			return;
		}

		const warn = () => {
			if (warnedForExpiry === expiresAt) return;
			warnedForExpiry = expiresAt;
			toast({
				title: SESSION_WARNING_TITLE,
				description: SESSION_WARNING_DESCRIPTION,
				duration: Math.max(expiresAt - Date.now(), 1000),
			});
		};

		const timers: ReturnType<typeof setTimeout>[] = [];
		const untilWarning = untilExpiry - SESSION_WARNING_BEFORE_MS;
		if (untilWarning <= 0) warn();
		else timers.push(setTimeout(warn, Math.min(untilWarning, MAX_TIMEOUT_MS)));
		timers.push(setTimeout(endExpiredSession, Math.min(untilExpiry, MAX_TIMEOUT_MS)));

		return () => timers.forEach(clearTimeout);
		// Re-armed on navigation: a new token (login, password change) is followed by one.
	}, [pathname]);
};
