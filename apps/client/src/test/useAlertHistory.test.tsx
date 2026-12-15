import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AlertHistory, AlertHistoryEventType, AlertHistoryPage } from '@OpsiMate/shared';
import { AlertHistoryWalk, useAlertHistory } from '@/components/Alerts/AlertDetails/hooks/useAlertHistory';

interface HistoryResponse {
	success: boolean;
	data?: AlertHistory;
}

const { getAlertHistory } = vi.hoisted(() => ({
	getAlertHistory: vi.fn<(alertId: string, page?: AlertHistoryPage) => Promise<HistoryResponse>>(),
}));
vi.mock('@/lib/api', () => ({ alertsApi: { getAlertHistory } }));

const entry = (minute: number) => ({
	date: `2026-01-01T00:${String(minute).padStart(2, '0')}:00.000Z`,
	eventType: AlertHistoryEventType.COMMENT_ADDED,
	description: `event ${minute}`,
});

// Three pages of two entries, newest first, served by cursor.
const pages: Record<string, AlertHistory> = {
	'': { alertId: 'a', data: [entry(9), entry(8)], total: 6, nextCursor: 'c1' },
	c1: { alertId: 'a', data: [entry(7), entry(6)], total: 6, nextCursor: 'c2' },
	c2: { alertId: 'a', data: [entry(5), entry(4)], total: 6, nextCursor: null },
};

let queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrapper = ({ children }: { children: ReactNode }) => (
	<QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

afterEach(() => {
	getAlertHistory.mockReset();
	queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

describe('useAlertHistory paging', () => {
	test('loads the newest page first, then older pages on loadMore, newest first throughout', async () => {
		getAlertHistory.mockImplementation(async (_id, page) => ({ success: true, data: pages[page?.cursor ?? ''] }));
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });

		await waitFor(() => expect(result.current.data).not.toBeNull());
		expect(getAlertHistory).toHaveBeenCalledWith('a', undefined);
		expect(result.current.data?.data.map((e) => e.description)).toEqual(['event 9', 'event 8']);
		expect(result.current.data?.total).toBe(6);
		expect(result.current.hasMore).toBe(true);

		act(() => result.current.loadMore?.());
		await waitFor(() => expect(result.current.data?.data).toHaveLength(4));
		expect(getAlertHistory).toHaveBeenLastCalledWith('a', { cursor: 'c1' });
		expect(result.current.hasMore).toBe(true);

		act(() => result.current.loadMore?.());
		await waitFor(() => expect(result.current.data?.data).toHaveLength(6));
		expect(result.current.hasMore).toBe(false);
		expect(result.current.data?.data.map((e) => e.description)).toEqual([
			'event 9',
			'event 8',
			'event 7',
			'event 6',
			'event 5',
			'event 4',
		]);
	});

	test('loadAll walks every remaining page and resolves with the whole timeline', async () => {
		getAlertHistory.mockImplementation(async (_id, page) => ({ success: true, data: pages[page?.cursor ?? ''] }));
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		await waitFor(() => expect(result.current.data).not.toBeNull());

		let walk: AlertHistoryWalk = { entries: [], complete: false };
		await act(async () => {
			walk = (await result.current.loadAll?.()) ?? walk;
		});
		expect(walk.complete).toBe(true);
		expect(walk.entries).toHaveLength(6);
		expect(getAlertHistory).toHaveBeenCalledTimes(3);
		// The drawer keeps only the page the user loaded: the walk is not stored, so a
		// later invalidation refetches one page, not the whole timeline.
		expect(result.current.data?.data).toHaveLength(2);
		expect(result.current.hasMore).toBe(true);
		getAlertHistory.mockClear();
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: ['alertHistory', 'a'] });
		});
		expect(getAlertHistory).toHaveBeenCalledTimes(1);
		expect(getAlertHistory).toHaveBeenCalledWith('a', undefined);
	});

	test('loadAll stops at a failed older page and hands back every page that did load', async () => {
		getAlertHistory.mockImplementation(async (_id, page) =>
			page?.cursor === 'c2' ? { success: false } : { success: true, data: pages[page?.cursor ?? ''] }
		);
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		await waitFor(() => expect(result.current.data).not.toBeNull());

		let walk: AlertHistoryWalk = { entries: [], complete: true };
		await act(async () => {
			walk = (await result.current.loadAll?.()) ?? walk;
		});
		expect(walk.complete).toBe(false);
		// Page 1 (loaded) plus page 2 (fetched by the walk); page 3 failed once, no loop.
		expect(walk.entries.map((e) => e.description)).toEqual(['event 9', 'event 8', 'event 7', 'event 6']);
		expect(getAlertHistory).toHaveBeenCalledTimes(3);
	});

	test('loadAll stays with the alert it started on when another alert is selected mid-walk', async () => {
		const bPage: AlertHistory = {
			alertId: 'b',
			data: [{ ...entry(1), description: 'b event' }],
			total: 1,
			nextCursor: null,
		};
		let releaseSecondPage: () => void = () => {};
		const secondPageGate = new Promise<void>((resolve) => {
			releaseSecondPage = resolve;
		});
		getAlertHistory.mockImplementation(async (id, page) => {
			if (id === 'b') return { success: true, data: bPage };
			if (page?.cursor === 'c1') await secondPageGate;
			return { success: true, data: pages[page?.cursor ?? ''] };
		});
		const { result, rerender } = renderHook(({ id }) => useAlertHistory(id), {
			wrapper,
			initialProps: { id: 'a' },
		});
		await waitFor(() => expect(result.current.data?.alertId).toBe('a'));

		let walk: Promise<AlertHistoryWalk> | undefined;
		act(() => {
			walk = result.current.loadAll?.();
		});
		rerender({ id: 'b' });
		await waitFor(() => expect(result.current.data?.alertId).toBe('b'));
		releaseSecondPage();
		const done = await walk;
		expect(done?.complete).toBe(true);
		expect(done?.entries.map((e) => e.description)).toEqual([
			'event 9',
			'event 8',
			'event 7',
			'event 6',
			'event 5',
			'event 4',
		]);
	});

	test('a first page refreshed during the walk stays: the walk never touches the query', async () => {
		const refreshedFirst: AlertHistory = {
			alertId: 'a',
			data: [{ ...entry(10), description: 'event 10' }, entry(9), entry(8)],
			total: 7,
			nextCursor: 'c1',
		};
		let releaseSecondPage: () => void = () => {};
		const secondPageGate = new Promise<void>((resolve) => {
			releaseSecondPage = resolve;
		});
		let firstPageCalls = 0;
		getAlertHistory.mockImplementation(async (_id, page) => {
			if (!page?.cursor) return { success: true, data: ++firstPageCalls === 1 ? pages[''] : refreshedFirst };
			if (page.cursor === 'c1') await secondPageGate;
			return { success: true, data: pages[page.cursor] };
		});
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		await waitFor(() => expect(result.current.data?.data).toHaveLength(2));

		let walk: Promise<AlertHistoryWalk> | undefined;
		act(() => {
			walk = result.current.loadAll?.();
		});
		// A mutation refreshes the newest page while the walk is on page 2.
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: ['alertHistory', 'a'] });
		});
		await waitFor(() => expect(result.current.data?.data[0]?.description).toBe('event 10'));
		releaseSecondPage();
		const done = await walk;
		// The export still carries the pages the walk started from; the drawer shows the refresh.
		expect(done?.complete).toBe(true);
		expect(done?.entries).toHaveLength(6);
		expect(result.current.data?.data[0]?.description).toBe('event 10');
		expect(result.current.data?.data).toHaveLength(3);
	});

	test('an older page that fails keeps the loaded entries and reports loadMoreFailed', async () => {
		getAlertHistory.mockImplementation(async (_id, page) =>
			page?.cursor ? { success: false } : { success: true, data: pages[''] }
		);
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		await waitFor(() => expect(result.current.data).not.toBeNull());

		act(() => result.current.loadMore?.());
		await waitFor(() => expect(result.current.loadMoreFailed).toBe(true));
		expect(result.current.isError).toBe(false);
		expect(result.current.data?.data).toHaveLength(2);
		expect(result.current.hasMore).toBe(true);
	});

	test('loadMore does not interrupt a fetch already in flight', async () => {
		let releaseFirst: () => void = () => {};
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		getAlertHistory.mockImplementation(async (_id, page) => {
			if (!page?.cursor) await firstGate;
			return { success: true, data: pages[page?.cursor ?? ''] };
		});
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		// First page still loading: a loadMore now must be a no-op.
		act(() => result.current.loadMore?.());
		releaseFirst();
		await waitFor(() => expect(result.current.data).not.toBeNull());
		expect(getAlertHistory).toHaveBeenCalledTimes(1);
	});

	test('a failed fetch is an error, not an empty timeline', async () => {
		getAlertHistory.mockResolvedValue({ success: false });
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(result.current.data).toBeNull();
	});
});
