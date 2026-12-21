import { useEffect, useRef, useState } from 'react';

export const FULL_SCREEN_STORAGE_KEY = 'opsimate-alerts-full-screen';

// Full screen for the alerts page: only the toolbar, the table and the details panel
// stay; the navigation, the dashboard header, the filter sidebar and the playground
// banner go. Made for a NOC screen, where every row on view is one fewer to scroll to.
// Remembered across sessions like expandRows, so a wallboard comes back the way it was
// left.
//
// The browser's own fullscreen is asked for too, best effort: it needs a user gesture
// (the toolbar click or the F key is one) and some embeds refuse it, so the page layout
// never waits on it. It is an add-on, not the mode itself: the browser drops its
// fullscreen on EVERY Esc — including the one that closes a dialog, a menu or the time
// picker — so following it out would make the wallboard collapse on routine use. The
// layout mode stays until the user leaves it on purpose: the icon, F, or Esc with no
// overlay open and the browser already out of fullscreen.
//
// F toggles it from the keyboard, the way video players do — but never while typing:
// a text field, a textarea, anything contentEditable, or any modifier held, is left alone.
// Best effort: absent in some browsers/embeds, and the promise rejects when the gesture
// does not qualify. Neither outcome is an error for the page layout. The settled
// promise is returned so a disable can wait for a request still in flight.
const requestBrowserFullscreen = (): Promise<void> => {
	const request = document.documentElement.requestFullscreen as (() => Promise<void>) | undefined;
	if (!request) return Promise.resolve();
	return request.call(document.documentElement).catch((): void => undefined);
};

const exitBrowserFullscreen = (): void => {
	const exit = document.exitFullscreen as (() => Promise<void>) | undefined;
	if (!exit) return;
	exit.call(document).catch((): void => undefined);
};

// Keystrokes meant for a field, a menu or a dialog are not a shortcut.
const isTyping = (target: EventTarget | null): boolean => {
	const el = target as HTMLElement | null;
	if (!el || !(el instanceof HTMLElement)) return false;
	if (el.isContentEditable) return true;
	const tag = el.tagName;
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
	// Inside an open menu or dialog the key belongs to that surface (type-ahead, forms).
	return el.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') !== null;
};

// Storage can be blocked outright (a locked-down kiosk, a private window in some
// browsers), and then even reading throws. The page must still render — without the
// preference, not without the table.
const readStoredPreference = (): boolean => {
	try {
		return localStorage.getItem(FULL_SCREEN_STORAGE_KEY) === 'true';
	} catch {
		return false;
	}
};

export const useFullScreen = () => {
	const [fullScreen, setFullScreen] = useState(readStoredPreference);

	const apply = (next: boolean) => {
		// The preference is a convenience; a full or blocked storage must not stop the toggle.
		try {
			localStorage.setItem(FULL_SCREEN_STORAGE_KEY, String(next));
		} catch {
			// remembered next time, if storage allows
		}
		setFullScreen(next);
	};

	// The browser request still in flight, if any: an enable followed at once by a disable
	// must not leave the browser in fullscreen with the mode off, so the disable waits for
	// the request to settle and then exits if it went through.
	const pendingRequest = useRef<Promise<void>>(Promise.resolve());

	const toggleFullScreen = (): void => {
		const next = !fullScreen;
		apply(next);
		if (next) {
			pendingRequest.current = requestBrowserFullscreen();
			return;
		}
		// Already in browser fullscreen: leave it now. Otherwise a request may still be in
		// flight; leave once it has settled, if it went through.
		if (document.fullscreenElement) {
			exitBrowserFullscreen();
			return;
		}
		void pendingRequest.current.then(() => {
			if (document.fullscreenElement) exitBrowserFullscreen();
		});
	};

	const latest = useRef({ fullScreen, toggleFullScreen });
	latest.current = { fullScreen, toggleFullScreen };
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.repeat || isTyping(event.target)) return;
			if (event.key === 'f' || event.key === 'F') {
				if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
				event.preventDefault();
				latest.current.toggleFullScreen();
				return;
			}
			// Esc: while the browser is in fullscreen the key is the browser's and only
			// leaves that; the next Esc — or the first, when the layout is in this mode on
			// its own (restored after a reload, the browser refused) — leaves the mode.
			// Not with a dialog or menu open: Esc is theirs (isTyping, and Radix marks the
			// event handled before it reaches here).
			if (event.key === 'Escape' && latest.current.fullScreen && !document.fullscreenElement) {
				event.preventDefault();
				latest.current.toggleFullScreen();
			}
		};
		document.addEventListener('keydown', onKeyDown);
		return () => document.removeEventListener('keydown', onKeyDown);
	}, []);

	return { fullScreen, toggleFullScreen };
};
