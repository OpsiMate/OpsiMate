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
// never waits on it. Leaving browser fullscreen by any route (Esc, F11, the browser's
// control) also leaves this mode — the user asked for the chrome back.
//
// F toggles it from the keyboard, the way video players do — but never while typing:
// a text field, a textarea, anything contentEditable, or any modifier held, is left alone.
// Best effort: absent in some browsers/embeds, and the promise rejects when the gesture
// does not qualify. Neither outcome is an error for the page layout.
const requestBrowserFullscreen = (): void => {
	const request = document.documentElement.requestFullscreen as (() => Promise<void>) | undefined;
	if (!request) return;
	request.call(document.documentElement).catch((): void => undefined);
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

export const useFullScreen = () => {
	const [fullScreen, setFullScreen] = useState(() => localStorage.getItem(FULL_SCREEN_STORAGE_KEY) === 'true');

	const apply = (next: boolean) => {
		localStorage.setItem(FULL_SCREEN_STORAGE_KEY, String(next));
		setFullScreen(next);
	};

	const toggleFullScreen = (): void => {
		const next = !fullScreen;
		apply(next);
		if (next) requestBrowserFullscreen();
		else if (document.fullscreenElement) exitBrowserFullscreen();
	};

	useEffect(() => {
		if (!fullScreen) return;
		const onFullscreenChange = () => {
			if (!document.fullscreenElement) apply(false);
		};
		document.addEventListener('fullscreenchange', onFullscreenChange);
		return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
	}, [fullScreen]);

	const latestToggle = useRef(toggleFullScreen);
	latestToggle.current = toggleFullScreen;
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'f' && event.key !== 'F') return;
			if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
			if (event.defaultPrevented || event.repeat || isTyping(event.target)) return;
			event.preventDefault();
			latestToggle.current();
		};
		document.addEventListener('keydown', onKeyDown);
		return () => document.removeEventListener('keydown', onKeyDown);
	}, []);

	return { fullScreen, toggleFullScreen };
};
