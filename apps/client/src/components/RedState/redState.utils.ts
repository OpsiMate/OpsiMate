import { AlertRedState, RED_STATE_EXPRESSION } from '@OpsiMate/shared';
import { ROUTES } from '@/lib/routes';

// Helpers for the app-wide red state (an emergency alert is firing): where the Open
// button goes, how long the band may be collapsed, and the browser-tab chrome (title
// prefix and a red favicon) so the state is seen from another tab too.

export const RED_STATE_COLLAPSED_UNTIL_KEY = 'opsimate-red-state-collapsed-until';
export const RED_STATE_COLLAPSE_MS = 30 * 60 * 1000;

// The alerts page with the advanced filter set to the emergency alerts.
export const redStateAlertsHref = (): string =>
	`${ROUTES.alerts}?${new URLSearchParams({ expression: RED_STATE_EXPRESSION }).toString()}`;

export const isRedStateCollapsed = (now = Date.now()): boolean => {
	const until = localStorage.getItem(RED_STATE_COLLAPSED_UNTIL_KEY);
	return until !== null && Date.parse(until) > now;
};

export const collapseRedState = (now = Date.now()): void => {
	localStorage.setItem(RED_STATE_COLLAPSED_UNTIL_KEY, new Date(now + RED_STATE_COLLAPSE_MS).toISOString());
};

export const expandRedState = (): void => {
	localStorage.removeItem(RED_STATE_COLLAPSED_UNTIL_KEY);
};

// "12 minutes" / "3 hours" / "2 days" since the first emergency started.
export const redStateDuration = (since: string, now = Date.now()): string => {
	const minutes = Math.max(0, Math.round((now - Date.parse(since)) / 60_000));
	if (minutes < 1) return 'just now';
	if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
	const days = Math.round(hours / 24);
	return `${days} day${days === 1 ? '' : 's'}`;
};

export const redStateTitlePrefix = (state: AlertRedState): string => `🔴 EMERGENCY (${state.count}) · `;

// A red disc with a white mark, drawn once; null where there is no canvas (jsdom).
let redFavicon: string | null | undefined;
const drawRedFavicon = (): string | null => {
	if (redFavicon !== undefined) return redFavicon;
	const canvas = document.createElement('canvas');
	canvas.width = 32;
	canvas.height = 32;
	const ctx = canvas.getContext('2d');
	if (!ctx) {
		redFavicon = null;
		return null;
	}
	ctx.fillStyle = '#dc2626';
	ctx.beginPath();
	ctx.arc(16, 16, 15, 0, Math.PI * 2);
	ctx.fill();
	ctx.fillStyle = '#ffffff';
	ctx.font = 'bold 22px sans-serif';
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText('!', 16, 17);
	redFavicon = canvas.toDataURL('image/png');
	return redFavicon;
};

interface SavedChrome {
	title: string;
	icons: Array<{ link: HTMLLinkElement; href: string }>;
}
let saved: SavedChrome | null = null;

// Puts the red state on the tab: title prefix and favicon. Idempotent; `clearRedStateChrome`
// restores what was there.
export const applyRedStateChrome = (state: AlertRedState): void => {
	if (!saved) {
		const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')];
		saved = { title: document.title, icons: links.map((link) => ({ link, href: link.href })) };
	}
	document.title = `${redStateTitlePrefix(state)}${saved.title}`;
	const icon = drawRedFavicon();
	if (icon) for (const { link } of saved.icons) link.href = icon;
};

export const clearRedStateChrome = (): void => {
	if (!saved) return;
	document.title = saved.title;
	for (const { link, href } of saved.icons) link.href = href;
	saved = null;
};
