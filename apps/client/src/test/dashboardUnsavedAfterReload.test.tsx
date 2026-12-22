import { act, renderHook } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DashboardProvider, DashboardState } from '@/context/DashboardContext';
import { useDashboard } from '@/context/useDashboard';
import {
	DASHBOARD_BASELINE_STORAGE_KEY,
	DASHBOARD_STORAGE_KEY,
	dashboardsDiffer,
	saveToStorage,
} from '@/context/DashboardContext.utils';

// An unsaved change survives a reload as an unsaved change. Every edit is kept in
// localStorage so F5 doesn't lose it — but the saved version it is compared against used to
// be rebuilt from that same draft, so after F5 the change was still on screen, the Save
// icon was gone, and switching dashboards discarded it without the "unsaved changes"
// prompt. A remount of the provider over the same storage is the reload.

const saved: DashboardState = {
	id: '7',
	name: 'Payments',
	type: 'alerts',
	description: 'what payments on-call watches',
	visibleColumns: ['alertName', 'summary'],
	filters: { severity: ['critical'] },
	columnOrder: ['alertName', 'summary'],
	columnWidths: {},
	splitByAssignment: false,
	severityColors: false,
	groupBy: [],
	query: '',
	expression: '',
	timeRange: { from: null, to: null, preset: null },
};

const wrapper = ({ children }: { children: ReactNode }) => <DashboardProvider>{children}</DashboardProvider>;
const mount = () => renderHook(() => useDashboard(), { wrapper });

// Open a saved dashboard and make one change to it, then "press F5".
const editThenReload = (edit: (ctx: ReturnType<typeof useDashboard>) => void, { dirtyBefore = true } = {}) => {
	const first = mount();
	act(() => first.result.current.setInitialState(saved));
	act(() => edit(first.result.current));
	expect(first.result.current.isDirty).toBe(dirtyBefore);
	first.unmount();
	return mount();
};

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('after a reload', () => {
	test('a changed time filter is still on screen AND still an unsaved change', () => {
		const { result } = editThenReload((ctx) =>
			ctx.updateDashboardField('timeRange', { from: null, to: null, preset: 'last24h' })
		);
		expect(result.current.dashboardState.timeRange.preset).toBe('last24h');
		expect(result.current.isDirty).toBe(true);
		// The baseline is still the saved dashboard, so leaving it can still warn, and
		// the saved version is what it would go back to.
		expect(result.current.initialState.timeRange.preset).toBeNull();
		expect(result.current.initialState.id).toBe('7');
	});

	test.each([
		[
			'a filter',
			(ctx: ReturnType<typeof useDashboard>) => ctx.updateDashboardField('filters', { severity: ['warning'] }),
		],
		[
			'an added column',
			(ctx: ReturnType<typeof useDashboard>) =>
				ctx.updateDashboardField('visibleColumns', ['alertName', 'summary', 'owner']),
		],
		['the search', (ctx: ReturnType<typeof useDashboard>) => ctx.updateDashboardField('query', 'disk')],
	])('%s stays an unsaved change', (_label, edit) => {
		expect(editThenReload(edit).result.current.isDirty).toBe(true);
	});

	test('an edited new (never saved) dashboard stays unsaved', () => {
		const first = mount();
		act(() => first.result.current.resetDashboard());
		act(() => first.result.current.updateDashboardField('name', 'Draft board'));
		first.unmount();
		expect(mount().result.current.isDirty).toBe(true);
	});

	test('the first edit after the first save of a new dashboard stays unsaved', () => {
		// The save returns the new id, which has to land in the saved version too: a saved
		// version without it reads, after a reload, as belonging to another dashboard.
		const first = mount();
		act(() => first.result.current.resetDashboard());
		act(() => first.result.current.updateDashboardField('name', 'Brand new'));
		act(() => first.result.current.markAsClean({ id: '42' }));
		expect(first.result.current.dashboardState.id).toBe('42');
		expect(first.result.current.initialState.id).toBe('42');
		expect(first.result.current.isDirty).toBe(false);
		act(() => first.result.current.updateDashboardField('query', 'disk'));
		expect(first.result.current.isDirty).toBe(true);
		first.unmount();

		const { result } = mount();
		expect(result.current.dashboardState.query).toBe('disk');
		expect(result.current.isDirty).toBe(true);
	});
});

describe('after a reload, nothing is pending when', () => {
	test('the change was saved', () => {
		const first = mount();
		act(() => first.result.current.setInitialState(saved));
		act(() => first.result.current.updateDashboardField('query', 'disk'));
		act(() => first.result.current.markAsClean());
		expect(first.result.current.isDirty).toBe(false);
		first.unmount();

		const { result } = mount();
		expect(result.current.dashboardState.query).toBe('disk');
		expect(result.current.isDirty).toBe(false);
	});

	test('the change was undone before the reload', () => {
		const { result } = editThenReload(
			(ctx) => {
				ctx.updateDashboardField('query', 'disk');
				ctx.updateDashboardField('query', '');
			},
			{ dirtyBefore: false }
		);
		expect(result.current.isDirty).toBe(false);
	});

	test('the user switched to another dashboard and back (the saved version shows)', () => {
		const { result } = editThenReload((ctx) => ctx.updateDashboardField('query', 'disk'));
		// Opening another dashboard (after the prompt) replaces both, then opening the
		// first one again starts from its saved state.
		act(() => result.current.setInitialState({ ...saved, id: '8', name: 'Other' }));
		act(() => result.current.setInitialState(saved));
		expect(result.current.dashboardState.query).toBe('');
		expect(result.current.isDirty).toBe(false);
	});
});

describe('stored state from before this fix, or from elsewhere', () => {
	test('a draft with no stored baseline reads as saved, as it always did', () => {
		saveToStorage({ ...saved, query: 'from an older version' });
		const { result } = mount();
		expect(result.current.dashboardState.query).toBe('from an older version');
		expect(result.current.isDirty).toBe(false);
	});

	test('a baseline stored for a different dashboard is ignored', () => {
		saveToStorage({ ...saved, query: 'disk' });
		localStorage.setItem(DASHBOARD_BASELINE_STORAGE_KEY, JSON.stringify({ ...saved, id: '99' }));
		expect(mount().result.current.isDirty).toBe(false);
	});

	test('an unreadable baseline is ignored', () => {
		saveToStorage({ ...saved, query: 'disk' });
		localStorage.setItem(DASHBOARD_BASELINE_STORAGE_KEY, '{not json');
		expect(mount().result.current.isDirty).toBe(false);
	});

	test('a custom time range with a date that does not parse is unreadable, not a crash', () => {
		// Comparing the draft with the saved version serializes the dates; an invalid one
		// would throw while the provider starts, before anything is on screen.
		const timeRange: Record<string, string | null> = {
			from: '+999999-01-01T00:00:00.000Z',
			to: null,
			preset: 'custom',
		};
		const broken = { ...saved, timeRange };
		localStorage.setItem(DASHBOARD_STORAGE_KEY, JSON.stringify({ ...saved, query: 'disk' }));
		localStorage.setItem(DASHBOARD_BASELINE_STORAGE_KEY, JSON.stringify(broken));
		const withBrokenBaseline = mount();
		expect(withBrokenBaseline.result.current.dashboardState.query).toBe('disk');
		expect(withBrokenBaseline.result.current.isDirty).toBe(false);
		withBrokenBaseline.unmount();

		localStorage.setItem(DASHBOARD_STORAGE_KEY, JSON.stringify(broken));
		localStorage.setItem(DASHBOARD_BASELINE_STORAGE_KEY, JSON.stringify(saved));
		const withBrokenDraft = mount();
		// The draft falls back to a fresh dashboard, as an unreadable draft always did.
		expect(withBrokenDraft.result.current.dashboardState.id).toBeNull();
		expect(withBrokenDraft.result.current.isDirty).toBe(false);
	});

	test('starting a new dashboard clears both stored states', () => {
		const first = mount();
		act(() => first.result.current.setInitialState(saved));
		act(() => first.result.current.resetDashboard());
		first.unmount();
		const { result } = mount();
		expect(result.current.dashboardState.id).toBeNull();
		expect(result.current.isDirty).toBe(false);
		expect(JSON.parse(localStorage.getItem(DASHBOARD_STORAGE_KEY) ?? '{}').id).toBeNull();
	});
});

describe('dashboardsDiffer', () => {
	test.each<[keyof DashboardState, unknown]>([
		['name', 'Renamed'],
		['description', 'new words'],
		['query', 'disk'],
		['splitByAssignment', true],
		['severityColors', true],
		['groupBy', ['severity']],
		['filters', {}],
		['visibleColumns', ['alertName']],
		['columnOrder', ['summary', 'alertName']],
		['columnWidths', { summary: 300 }],
		['timeRange', { from: null, to: null, preset: 'today' }],
	])('notices a change to %s', (field, value) => {
		expect(dashboardsDiffer({ ...saved, [field]: value }, saved)).toBe(true);
	});

	test('is false for an identical copy, and ignores id and type', () => {
		expect(dashboardsDiffer(structuredClone(saved), saved)).toBe(false);
		expect(dashboardsDiffer({ ...saved, id: '8', type: 'services' }, saved)).toBe(false);
	});
});
