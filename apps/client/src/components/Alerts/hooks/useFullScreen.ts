import { useEffect, useState } from 'react';

export const FULL_SCREEN_STORAGE_KEY = 'opsimate-alerts-full-screen';

// Full screen for the alerts page: only the toolbar, the table and the details panel
// stay; the navigation, the dashboard header, the filter sidebar and the playground
// banner go. Made for a NOC screen, where every row on view is one fewer to scroll to.
// Remembered across sessions like expandRows, so a wallboard comes back the way it was
// left.
//
// The browser's own fullscreen is asked for too, best effort: it needs a user gesture
// (the toolbar click is one) and some embeds refuse it, so the page layout never waits
// on it. Leaving browser fullscreen by any route (Esc, F11, the browser's control) also
// leaves this mode — the user asked for the chrome back.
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

	return { fullScreen, toggleFullScreen };
};
