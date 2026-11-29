import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AlertHistory, AlertHistoryEventType, AlertHistoryPage } from '@OpsiMate/shared';
import { useAlertHistory } from '@/components/Alerts/AlertDetails/hooks/useAlertHistory';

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

const wrapper = ({ children }: { children: ReactNode }) => (
	<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
		{children}
	</QueryClientProvider>
);

afterEach(() => getAlertHistory.mockReset());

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

		let all: Awaited<ReturnType<NonNullable<typeof result.current.loadAll>>> = [];
		await act(async () => {
			all = (await result.current.loadAll?.()) ?? [];
		});
		expect(all).toHaveLength(6);
		expect(getAlertHistory).toHaveBeenCalledTimes(3);
		await waitFor(() => expect(result.current.hasMore).toBe(false));
	});

	test('loadAll stops and rejects when an older page fails, instead of asking for it forever', async () => {
		getAlertHistory.mockImplementation(async (_id, page) =>
			page?.cursor ? { success: false } : { success: true, data: pages[''] }
		);
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		await waitFor(() => expect(result.current.data).not.toBeNull());

		await act(async () => {
			await expect(result.current.loadAll?.()).rejects.toThrow();
		});
		// One page call for the first page, one failed attempt at the second: no loop.
		expect(getAlertHistory).toHaveBeenCalledTimes(2);
	});

	test('a failed fetch is an error, not an empty timeline', async () => {
		getAlertHistory.mockResolvedValue({ success: false });
		const { result } = renderHook(() => useAlertHistory('a'), { wrapper });
		await waitFor(() => expect(result.current.isError).toBe(true));
		expect(result.current.data).toBeNull();
	});
});
