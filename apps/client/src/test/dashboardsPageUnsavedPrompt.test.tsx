import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Dashboards } from '@/components/Dashboards/Dashboards';
import type { Dashboard, DashboardTagsResponse } from '@/hooks/queries/dashboards/dashboards.types';
import { DashboardProvider, DashboardState } from '@/context/DashboardContext';
import { useDashboard } from '@/context/useDashboard';
import { DASHBOARD_BASELINE_STORAGE_KEY, saveToStorage } from '@/context/DashboardContext.utils';

// Opening a dashboard from the Dashboards page replaces the open one. With unsaved changes
// it must ask first — the same prompt the Alerts page's picker shows — instead of dropping
// them. Here the unsaved change is one left behind by a reload, the case that lost edits.

const dashboards: Dashboard[] = [
	{
		id: '1',
		name: 'Repro A',
		type: 'alerts',
		description: '',
		filters: {},
		visibleColumns: [],
		query: '',
		expression: '',
		groupBy: [],
	},
	{
		id: '2',
		name: 'Repro B',
		type: 'alerts',
		description: '',
		filters: {},
		visibleColumns: [],
		query: '',
		expression: '',
		groupBy: [],
	},
];

vi.mock('@/hooks/queries/dashboards', () => ({
	useGetDashboards: () => ({ data: dashboards, isLoading: false }),
	useDeleteDashboard: () => ({ mutateAsync: vi.fn() }),
	useGetAllDashboardTags: () => ({ data: [] as DashboardTagsResponse[] }),
	useAddTagToDashboard: () => ({ mutateAsync: vi.fn() }),
	useRemoveTagFromDashboard: () => ({ mutateAsync: vi.fn() }),
}));
// The table is virtualized and jsdom has no layout, so it would render no rows: every row
// is "visible" here.
vi.mock('@tanstack/react-virtual', async (importOriginal) => ({
	...(await importOriginal<typeof import('@tanstack/react-virtual')>()),
	useVirtualizer: ({ count }: { count: number }) => ({
		getTotalSize: () => count * 40,
		getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 40 })),
		measureElement: (): void => undefined,
	}),
}));
vi.mock('@/components/DashboardLayout', () => ({
	DashboardLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const savedA: DashboardState = {
	id: '1',
	name: 'Repro A',
	type: 'alerts',
	description: '',
	visibleColumns: [],
	filters: {},
	columnOrder: [],
	columnWidths: {},
	splitByAssignment: false,
	severityColors: false,
	groupBy: [],
	query: '',
	expression: '',
	timeRange: { from: null, to: null, preset: null },
};

// What the context says, read off the screen so the test sees what the app sees — plus the
// two answers to the prompt, which the app mounts globally (App.tsx) and this page relies on.
const Probe = () => {
	const { showUnsavedChangesDialog, dashboardState, isDirty, confirmNavigation, cancelNavigation } = useDashboard();
	const { pathname } = useLocation();
	return (
		<>
			<output data-testid="probe">
				{JSON.stringify({
					prompt: showUnsavedChangesDialog,
					open: dashboardState.id,
					dirty: isDirty,
					preset: dashboardState.timeRange.preset,
					path: pathname,
				})}
			</output>
			<button onClick={confirmNavigation}>Discard Changes</button>
			<button onClick={cancelNavigation}>Cancel</button>
		</>
	);
};
const probe = () => JSON.parse(screen.getByTestId('probe').textContent ?? '{}');

const renderPage = () =>
	render(
		<QueryClientProvider client={new QueryClient()}>
			<MemoryRouter initialEntries={['/dashboards']}>
				<DashboardProvider>
					<Dashboards />
					<Probe />
				</DashboardProvider>
			</MemoryRouter>
		</QueryClientProvider>
	);

beforeEach(() => localStorage.clear());

describe('Dashboards page with unsaved changes', () => {
	test('opening another dashboard asks first and keeps the edit until confirmed', () => {
		// A, edited (time filter) and not saved, as a reload leaves it.
		saveToStorage({ ...savedA, timeRange: { from: null, to: null, preset: 'last24h' } });
		localStorage.setItem(
			DASHBOARD_BASELINE_STORAGE_KEY,
			JSON.stringify({ ...savedA, timeRange: { preset: null } })
		);
		renderPage();
		expect(probe()).toMatchObject({ open: '1', dirty: true, prompt: false });

		fireEvent.click(screen.getAllByText('Repro B')[0]);
		expect(probe()).toMatchObject({ open: '1', dirty: true, prompt: true, path: '/dashboards' });

		// Cancel: still A, the edit still there, still on this page.
		fireEvent.click(screen.getByText('Cancel'));
		expect(probe()).toMatchObject({
			open: '1',
			dirty: true,
			preset: 'last24h',
			prompt: false,
			path: '/dashboards',
		});

		// Discard: B opens on the Alerts page, clean.
		fireEvent.click(screen.getAllByText('Repro B')[0]);
		fireEvent.click(screen.getByText('Discard Changes'));
		expect(probe()).toMatchObject({ open: '2', dirty: false, preset: null, prompt: false, path: '/alerts' });
	});

	test('"New Dashboard" asks too, and discarding starts a fresh one', () => {
		saveToStorage({ ...savedA, query: 'disk' });
		localStorage.setItem(DASHBOARD_BASELINE_STORAGE_KEY, JSON.stringify(savedA));
		renderPage();
		fireEvent.click(screen.getByRole('button', { name: /New Dashboard/ }));
		expect(probe()).toMatchObject({ open: '1', dirty: true, prompt: true });
		fireEvent.click(screen.getByText('Discard Changes'));
		expect(probe()).toMatchObject({ open: null, dirty: false, prompt: false, path: '/alerts' });
	});

	test('with nothing unsaved, a click opens the dashboard straight away', () => {
		renderPage();
		fireEvent.click(screen.getAllByText('Repro B')[0]);
		expect(probe()).toMatchObject({ open: '2', dirty: false, prompt: false, path: '/alerts' });
	});
});
