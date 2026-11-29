import { queryKeys } from '@/hooks/queries/queryKeys';
import { alertsApi } from '@/lib/api';
import { AlertHistory, AlertHistoryData } from '@OpsiMate/shared';
import { InfiniteData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

const fetchHistoryPage = async (alertId: string, cursor?: string): Promise<AlertHistory> => {
	const response = await alertsApi.getAlertHistory(alertId, cursor ? { cursor } : undefined);
	if (!response.success) {
		throw new Error(response.error || 'Failed to fetch alert history');
	}
	return response.data ?? { alertId, data: [], total: 0, nextCursor: null };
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

// What an export walk came back with: the entries it has, and whether it reached the
// oldest one. A page that fails ends the walk without losing what was loaded.
export interface AlertHistoryWalk {
	entries: AlertHistoryData[];
	complete: boolean;
}

export interface AlertHistoryQueryState {
	// null until the first successful fetch (or when the server sent nothing). `data`
	// holds every page loaded so far, newest first.
	data: AlertHistory | null;
	isLoading: boolean;
	// The timeline could not be loaded at all. An older page that fails is
	// loadMoreFailed instead: the loaded entries stay on screen.
	isError: boolean;
	// Older entries exist on the server beyond what is loaded.
	hasMore?: boolean;
	isLoadingMore?: boolean;
	loadMoreFailed?: boolean;
	loadMore?: () => void;
	// Fetches every remaining page of the alert the drawer showed when it was called,
	// for export. Bound to that alert: selecting another one mid-walk does not change
	// what comes back.
	loadAll?: () => Promise<AlertHistoryWalk>;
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
	const queryClient = useQueryClient();
	const query = useInfiniteQuery({
		queryKey: pagesKey(id),
		queryFn: ({ pageParam }) => fetchHistoryPage(id, pageParam || undefined),
		initialPageParam: '',
		getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
		enabled: !!alertId,
	});

	const data = useMemo((): AlertHistory | null => {
		const pages = query.data?.pages;
		if (!pages || pages.length === 0) return null;
		return {
			alertId: pages[0].alertId,
			data: pages.flatMap((page) => page.data),
			total: pages[0].total,
			nextCursor: pages[pages.length - 1].nextCursor ?? null,
		};
	}, [query.data]);

	const { fetchNextPage, hasNextPage, isFetching, isFetchingNextPage } = query;
	// Gated on every fetch, not only the next-page one: a mutation's refetch of the
	// newest page must not be cancelled by a page request landing on top of it.
	const loadMore = useCallback(() => {
		if (hasNextPage && !isFetching) void fetchNextPage();
	}, [fetchNextPage, hasNextPage, isFetching]);

	// Walks the remaining pages of THIS alert straight through the API, from the pages
	// already loaded, and then stores the whole timeline under the alert's own key so
	// the drawer (if it still shows this alert) holds everything the export did. Not
	// through fetchNextPage: that follows whichever alert the hook observes when it is
	// called, and the walk must stay with the alert it started on. A page that fails
	// ends the walk with what was gathered and complete = false.
	const loadedPages = query.data;
	const loadAll = useCallback(async (): Promise<AlertHistoryWalk> => {
		const walkId = id;
		const pages = [...(loadedPages?.pages ?? [])];
		let cursor = pages.length > 0 ? (pages[pages.length - 1].nextCursor ?? null) : null;
		if (pages.length === 0) {
			try {
				const first = await fetchHistoryPage(walkId);
				pages.push(first);
				cursor = first.nextCursor ?? null;
			} catch {
				return { entries: [], complete: false };
			}
		}
		let complete = true;
		while (cursor) {
			try {
				const page = await fetchHistoryPage(walkId, cursor);
				pages.push(page);
				cursor = page.nextCursor ?? null;
			} catch {
				complete = false;
				break;
			}
		}
		const pageParams = pages.map((page, index) => (index === 0 ? '' : (pages[index - 1].nextCursor ?? '')));
		// Stored only if the first page is still the one the walk started from: a refresh
		// during the walk (a dismiss, an owner change) wrote a newer first page, and the
		// walk's older copy must not take its place.
		const startedFrom = pages[0];
		queryClient.setQueryData<InfiniteData<AlertHistory, string>>(pagesKey(walkId), (current) =>
			current && current.pages[0] !== startedFrom && loadedPages ? current : { pages, pageParams }
		);
		return { entries: pages.flatMap((page) => page.data), complete };
	}, [id, loadedPages, queryClient]);

	return {
		data,
		isLoading: query.isLoading,
		isError: query.isError && !query.data,
		hasMore: !!hasNextPage,
		isLoadingMore: isFetchingNextPage,
		loadMoreFailed: query.isError && !!query.data,
		loadMore,
		loadAll,
	};
};
