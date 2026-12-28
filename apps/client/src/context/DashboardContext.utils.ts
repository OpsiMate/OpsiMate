import { DashboardTimeRange, isQuickTimePreset, Logger } from '@OpsiMate/shared';
import type { DashboardState, TimeRange } from './DashboardContext.types';

const logger = new Logger('DashboardContext.utils');

export const DASHBOARD_STORAGE_KEY = 'OpsiMate-active-dashboard';
// The open dashboard as it was last loaded or saved — what "unsaved changes" compares the
// draft above against. Kept next to the draft because a reload rebuilds both from storage:
// with the draft alone, an edit survived F5 but no longer counted as unsaved, so the Save
// icon vanished and switching dashboards discarded it without asking.
export const DASHBOARD_BASELINE_STORAGE_KEY = 'OpsiMate-active-dashboard-saved';

// Where "Severity colors" lived before it became a dashboard field: a per-browser flag.
// It survives as the fallback for anything with no dashboard value of its own, so users
// who had it on don't lose it on upgrade.
const LEGACY_SEVERITY_COLORS_KEY = 'opsimate-alerts-severity-colors';

export const readLegacySeverityColors = (): boolean => {
	try {
		return localStorage.getItem(LEGACY_SEVERITY_COLORS_KEY) === 'true';
	} catch (e) {
		logger.warn('Failed to read the legacy severity-colors preference:', { extraArgs: { err: e } });
		return false;
	}
};

// The window a dashboard starts with on a first visit or "New dashboard": today. An
// installation with months of alerts then opens on what fired or was updated today
// instead of the newest thousand of everything; "All time" is one click away in the
// picker, and a saved dashboard keeps whatever window it stored.
export const DEFAULT_TIME_RANGE: TimeRange = { from: null, to: null, preset: 'today' };

// The state for a dashboard with no stored values of its own — first visit, or "New
// dashboard". Every such path goes through here so they agree: the legacy per-browser
// severity-colors preference applied everywhere, so a fresh draft keeps honouring it.
export const createFreshState = (defaultState: DashboardState): DashboardState => ({
	...defaultState,
	severityColors: readLegacySeverityColors(),
});

// Tolerates a missing timeRange: dashboard states built by older code paths (or persisted
// before the field existed) can lack it, and this runs inside DashboardProvider — above
// the router-scoped ErrorBoundary — where an exception used to mean a blank white page.
export const serializeTimeRange = (timeRange: TimeRange | undefined | null): DashboardTimeRange => ({
	from: timeRange?.from?.toISOString() ?? null,
	to: timeRange?.to?.toISOString() ?? null,
	preset: timeRange?.preset ?? null,
});

export const deserializeTimeRange = (stored: DashboardTimeRange | undefined): TimeRange => {
	if (!stored) {
		return { from: null, to: null, preset: null };
	}
	// Quick presets are rolling windows resolved at filter time; drop any absolute dates
	// that older versions froze in at click time (a saved "Today" from last week would
	// otherwise keep filtering last week forever). Only 'custom' keeps its dates. A preset
	// name this build doesn't know can't be resolved, so it reads back as no preset.
	if (isQuickTimePreset(stored.preset)) {
		return { from: null, to: null, preset: stored.preset };
	}
	return {
		from: stored.from ? new Date(stored.from) : null,
		to: stored.to ? new Date(stored.to) : null,
		preset: stored.preset === 'custom' ? 'custom' : null,
	};
};

const isValidDate = (date: Date | null): boolean => date === null || !isNaN(date.getTime());

// A dashboard state stored under `key`, or null when there is none (or it is unreadable).
// Unreadable: not JSON, or a custom time range with a date that does not parse.
const readStored = (key: string, defaultState: DashboardState): DashboardState | null => {
	try {
		const stored = localStorage.getItem(key);
		if (stored) {
			const parsed = JSON.parse(stored);
			const timeRange = deserializeTimeRange(parsed.timeRange);
			// A custom range whose dates do not parse is unreadable too: serializing such a
			// date throws, and the draft and the saved version are compared while the app
			// starts, where a throw would be a blank page on every load until storage is
			// cleared.
			if (!isValidDate(timeRange.from) || !isValidDate(timeRange.to)) return null;
			return {
				...defaultState,
				...parsed,
				timeRange,
				// A state stored before severity colors became a dashboard field has no
				// opinion on it; inherit the old per-browser flag rather than silently
				// turning it off. Once the state carries the field, it wins.
				severityColors:
					typeof parsed.severityColors === 'boolean' ? parsed.severityColors : readLegacySeverityColors(),
			};
		}
	} catch (e) {
		logger.warn('Failed to load dashboard from localStorage:', { extraArgs: { err: e } });
	}
	return null;
};

const writeStored = (key: string, state: DashboardState): void => {
	try {
		localStorage.setItem(key, JSON.stringify({ ...state, timeRange: serializeTimeRange(state.timeRange) }));
	} catch (e) {
		logger.warn('Failed to save dashboard to localStorage:', { extraArgs: { err: e } });
	}
};

// The draft: the open dashboard with whatever the user changed. No stored draft (or an
// unreadable one) is a fresh dashboard.
export const loadFromStorage = (defaultState: DashboardState): DashboardState =>
	readStored(DASHBOARD_STORAGE_KEY, defaultState) ?? createFreshState(defaultState);

export const saveToStorage = (state: DashboardState): void => writeStored(DASHBOARD_STORAGE_KEY, state);

// The baseline the draft is compared against, or null when none was stored (a draft
// written before the baseline existed: it then reads as saved, as it always did).
export const loadBaselineFromStorage = (defaultState: DashboardState): DashboardState | null =>
	readStored(DASHBOARD_BASELINE_STORAGE_KEY, defaultState);

export const saveBaselineToStorage = (state: DashboardState): void =>
	writeStored(DASHBOARD_BASELINE_STORAGE_KEY, state);

export const clearStorage = (): void => {
	try {
		localStorage.removeItem(DASHBOARD_STORAGE_KEY);
		localStorage.removeItem(DASHBOARD_BASELINE_STORAGE_KEY);
	} catch (e) {
		logger.warn('Failed to clear the stored dashboard:', { extraArgs: { err: e } });
	}
};

// Everything the user can change and save. Not compared: id and type (identity, not
// edits), and timeRange (compared on its serialized form below).
const SAVED_FIELDS = [
	'name',
	'description',
	'query',
	'expression',
	'splitByAssignment',
	'severityColors',
	'groupBy',
	'filters',
	'visibleColumns',
	'columnOrder',
	'columnWidths',
] as const satisfies readonly (keyof DashboardState)[];

// True when `current` differs from `saved` in anything the user can save.
export const dashboardsDiffer = (current: DashboardState, saved: DashboardState): boolean =>
	SAVED_FIELDS.some((field) => JSON.stringify(current[field]) !== JSON.stringify(saved[field])) ||
	// serializeTimeRange fixes the property order (and turns Dates into ISO strings), so
	// the stringified comparison is stable.
	JSON.stringify(serializeTimeRange(current.timeRange)) !== JSON.stringify(serializeTimeRange(saved.timeRange));
