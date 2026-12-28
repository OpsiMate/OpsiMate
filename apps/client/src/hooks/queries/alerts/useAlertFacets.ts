import { alertsApi, AlertFacetsOptions, AlertFacetsResponse } from '@/lib/api';
import { ALERT_FACETS_POLL_MS } from '@/lib/pollIntervals';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { queryKeys } from '../queryKeys';

export interface UseAlertFacetsOptions extends AlertFacetsOptions {
	// False keeps the request from being sent at all (a list the current tab does not
	// show); the hook then reports no data instead of fetching counts nobody reads.
	enabled?: boolean;
}

// Faceted sidebar counts, tag keys and the silenced total, computed server-side over
// the RAW dataset inside the dashboard's time window — the sidebar describes what
// filters WOULD show, so it must not be limited to the filtered page the table loaded,
// but it does follow the window so its counts match the rows. The playground serves
// this from a mock handler over the same shared engine.
export const useAlertFacets = (filters: Record<string, string[]>, options?: UseAlertFacetsOptions) => {
	const window = { from: options?.from ?? null, to: options?.to ?? null };
	return useQuery<AlertFacetsResponse>({
		queryKey: [
			...queryKeys.alerts,
			'facets',
			options?.resolved ? 'resolved' : 'active',
			filters,
			window,
			options?.expression ?? null,
		],
		enabled: options?.enabled ?? true,
		queryFn: async () => {
			const response = await alertsApi.getAlertFacets(filters, options);
			if (!response.success || !response.data) {
				throw new Error(response.error || 'Failed to fetch alert facets');
			}
			return response.data;
		},
		staleTime: 5 * 1000,
		refetchInterval: ALERT_FACETS_POLL_MS,
		// A filter click re-keys this query; keeping the previous counts avoids the whole
		// sidebar collapsing to empty for a frame.
		placeholderData: keepPreviousData,
	});
};
