import { queryKeys } from '@/hooks/queries/queryKeys';
import { alertsApi } from '@/lib/api';
import { AlertHistory, AlertHistoryData } from '@OpsiMate/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

const fetchHistoryPage = async (alertId: string, before?: string): Promise<AlertHistory> => {
	const response = await alertsApi.getAlertHistory(alertId, before ? { before } : undefined);
	if (!response.success) {
		throw new Error(response.error || 'Failed to fetch alert history');
	}
	return response.data ?? { alertId, data: [], total: 0, nextBefore: null };
};

// The one definition of "fetch this alert's newest history page": the incident panel
// fans it out over every member (useMergedIncidentHistory). The details panel pages
// through the same endpoint with useAlertHistory below; both keys start with
// queryKeys.alertHistory(id), so a mutation that invalidates it refreshes whichever
// view is open.
export const alertHistoryQueryOptions = (alertId: string) => ({
	queryKey: queryKeys.alertHistory(alertId),
	queryFn: async (): Promise<AlertHistory | null> => fetchHistoryPage(alertId),
});

export interface AlertHistoryQueryState {
	// null until the first successful fetch (or when the server sent nothing). `data`
	// holds every page loaded so far, newest first.
	data: AlertHistory | null;
	isLoading: boolean;
	isError: boolean;
	// Older entries exist on the server beyond what is loaded.
	hasMore?: boolean;
	isLoadingMore?: boolean;
	loadMore?: () => void;
	// Fetches every remaining page and resolves with the whole timeline (for export).
	loadAll?: () => Promise<AlertHistoryData[]>;
}

const pagesKey = (alertId: string) => [...queryKeys.alertHistory(alertId), 'pages'] as const;

// Fetches an alert's history timeline one page at a time, newest first. A flapping
// alert has thousands of transitions; the drawer paints the first page at once and
// offers "Load older". Backed by React Query under the alert's history key, so any
// mutation that records a history event (ownership, silence, action run) invalidates
// queryKeys.alertHistory(...) and the open panel refreshes immediately — no need to
// reopen it. Loading and error are surfaced separately from "no data" so the History
// tab can say which one it is instead of showing a loading message forever after a
// failed fetch.
export const useAlertHistory = (alertId: string | undefined): AlertHistoryQueryState => {
	const id = alertId ?? 'none';
	const query = useInfiniteQuery({
		queryKey: pagesKey(id),
		queryFn: ({ pageParam }) => fetchHistoryPage(id, pageParam || undefined),
		initialPageParam: '',
		getNextPageParam: (lastPage) => lastPage.nextBefore ?? null,
		enabled: !!alertId,
	});

	const data = useMemo((): AlertHistory | null => {
		const pages = query.data?.pages;
		if (!pages || pages.length === 0) return null;
		return {
			alertId: pages[0].alertId,
			data: pages.flatMap((page) => page.data),
			total: pages[0].total,
			nextBefore: pages[pages.length - 1].nextBefore ?? null,
		};
	}, [query.data]);

	const { fetchNextPage, hasNextPage, isFetchingNextPage } = query;
	const loadMore = useCallback(() => {
		if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
	}, [fetchNextPage, hasNextPage, isFetchingNextPage]);

	// Walks the remaining pages through the same query, so the loaded timeline and the
	// export agree afterwards.
	const loadAll = useCallback(async (): Promise<AlertHistoryData[]> => {
		let result = query.data;
		let more = hasNextPage;
		while (more) {
			const next = await fetchNextPage();
			result = next.data;
			more = next.hasNextPage;
		}
		return result?.pages.flatMap((page) => page.data) ?? [];
	}, [fetchNextPage, hasNextPage, query.data]);

	return {
		data,
		isLoading: query.isLoading,
		isError: query.isError,
		hasMore: !!hasNextPage,
		isLoadingMore: isFetchingNextPage,
		loadMore,
		loadAll,
	};
};

// The newest page only, for callers that show a summary rather than the whole drawer.
export const useAlertHistoryFirstPage = (alertId: string | undefined) =>
	useQuery({ ...alertHistoryQueryOptions(alertId ?? 'none'), enabled: !!alertId });
