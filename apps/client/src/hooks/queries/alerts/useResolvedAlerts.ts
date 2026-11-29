import { alertsApi, AlertListResponse, AlertQueryParams } from '@/lib/api';
import { RESOLVED_ALERTS_POLL_MS } from '@/lib/pollIntervals';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { queryKeys } from '../queryKeys';

// Mirror of useAlerts over the resolved list — see that hook for the single-path
// design; only the poll cadence differs (resolved alerts change less).
export const useResolvedAlerts = (query?: AlertQueryParams, options?: { refetchIntervalMs?: number }) => {
	const result = useInfiniteQuery({
		queryKey: [...queryKeys.resolvedAlerts, query ?? null],
		queryFn: async ({ pageParam }): Promise<AlertListResponse> => {
			const response = await alertsApi.getAllResolvedAlerts(
				query ? { ...query, cursor: pageParam || undefined } : undefined
			);
			if (!response.success) {
				throw new Error(response.error || 'Failed to fetch resolved alerts');
			}
			return response.data ?? { alerts: [] };
		},
		initialPageParam: '',
		getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
		staleTime: 30 * 1000,
		refetchInterval: options?.refetchIntervalMs ?? RESOLVED_ALERTS_POLL_MS,
		// See useAlerts: previous rows stay on screen while a changed query refetches.
		placeholderData: keepPreviousData,
	});

	const alerts = useMemo(() => result.data?.pages.flatMap((page) => page.alerts) ?? [], [result.data]);
	const total = result.data?.pages[0]?.total ?? alerts.length;

	return {
		data: alerts,
		total,
		isLoading: result.isLoading,
		refetch: result.refetch,
		isFetching: result.isFetching,
		isError: result.isError,
		fetchNextPage: result.fetchNextPage,
		hasNextPage: result.hasNextPage,
		isFetchingNextPage: result.isFetchingNextPage,
	};
};
