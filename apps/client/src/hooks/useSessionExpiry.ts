import { toast } from '@/hooks/use-toast';
import { apiRequest } from '@/lib/api';
import { getSessionExpiresAt } from '@/lib/auth';
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

// A login lasts one shift (auth.session_ttl, 7h by default), so a session now ends in the
// middle of a working day. Without this the first sign would be a request failing with a
// 401 — often the one saving a comment someone just typed — and the full-page redirect
// that follows takes the typed text with it. So: a heads-up toast shortly before the token
// expires, and when it does, the session ends at once, with the login page told why and
// where to come back to, instead of at the next failing request.
//
// Everything hangs off one timer that, each time it fires, re-reads the token and the
// clock and decides again. That is what makes it safe: a token re-issued meanwhile (a
// password change, a login in another tab) is simply re-armed, never ended by a timer set
// for its predecessor; a delay clamped under setTimeout's ceiling just comes back for
// another look. The deadline itself is measured on this clock (see getSessionExpiresAt),
// and when it arrives whether the token has really expired is still the server's call —
// a workstation whose clock disagrees with the server's must not lock its operator out.

export const SESSION_WARNING_BEFORE_MS = 5 * 60 * 1000;
export const SESSION_WARNING_TITLE = 'Your session ends in 5 minutes';
export const SESSION_WARNING_DESCRIPTION =
	'Finish and save what you are working on — you will be asked to log in again, and anything not saved is lost.';
// When the token looks expired here but the server still accepts it (its clock is behind
// this one), or the check could not reach the server at all: ask again after this long.
export const SESSION_RECHECK_MS = 60 * 1000;
// setTimeout overflows above this and fires immediately.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

// The token whose warning already showed: it must not repeat for the same session when a
// route change re-arms the timer.
let warnedForExpiry: number | null = null;

// Does the server still accept the current token? A 401 is handled inside lib/api — it
// drops the token and sends the browser to the login page with the notice — so this
// only has to say whether to keep waiting.
const sessionStillAccepted = async (): Promise<boolean> => {
	const response = await apiRequest('/users/profile', 'GET');
	return response.success;
};

export const useSessionExpiry = () => {
	const { pathname } = useLocation();

	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | null = null;
		let cancelled = false;
		// One chain at a time: a tick that is waiting on the server must not be joined by a
		// second one (a storage event can arrive meanwhile), or both would arm a timer and
		// the server would be asked twice as often from then on. A restart while a check is
		// pending is noted and the chain picks it up when the check returns.
		let checking = false;
		let restartWanted = false;

		const arm = (delayMs: number) => {
			timer = setTimeout(() => void tick(), Math.min(Math.max(delayMs, 0), MAX_TIMEOUT_MS));
		};

		const tick = async () => {
			if (cancelled) return;
			if (checking) {
				restartWanted = true;
				return;
			}
			const expiresAt = getSessionExpiresAt();
			// No token (logged out, or the playground): nothing to watch.
			if (expiresAt === null) return;

			const untilExpiry = expiresAt - Date.now();
			if (untilExpiry > SESSION_WARNING_BEFORE_MS) {
				arm(untilExpiry - SESSION_WARNING_BEFORE_MS);
				return;
			}
			if (untilExpiry > 0) {
				if (warnedForExpiry !== expiresAt) {
					warnedForExpiry = expiresAt;
					toast({
						title: SESSION_WARNING_TITLE,
						description: SESSION_WARNING_DESCRIPTION,
						duration: Math.max(untilExpiry, 1000),
					});
				}
				arm(untilExpiry);
				return;
			}
			// Due by this clock. If the server agrees, lib/api has already ended the session;
			// if it still accepts the token, or could not be reached, look again in a while.
			checking = true;
			const accepted = await sessionStillAccepted().finally(() => {
				checking = false;
			});
			if (cancelled) return;
			if (restartWanted) {
				// The token changed while the server was being asked: judge the new one now.
				restartWanted = false;
				void tick();
				return;
			}
			if (accepted || getSessionExpiresAt() !== null) arm(SESSION_RECHECK_MS);
		};

		void tick();
		// A login or logout in another tab changes the token under this one.
		const onStorage = () => {
			if (timer !== null) clearTimeout(timer);
			void tick();
		};
		window.addEventListener('storage', onStorage);

		return () => {
			cancelled = true;
			if (timer !== null) clearTimeout(timer);
			window.removeEventListener('storage', onStorage);
		};
		// Re-armed on navigation too: a new token issued in this tab is usually followed by one.
	}, [pathname]);
};
