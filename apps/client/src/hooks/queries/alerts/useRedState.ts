import { alertsApi } from '@/lib/api';
import { ACTIVE_ALERTS_POLL_MS } from '@/lib/pollIntervals';
import { AlertRedState } from '@OpsiMate/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { queryKeys } from '../queryKeys';

// Whether an emergency alert is firing; polled at the active-list cadence from the app
// shell so every page reacts, and deduplicated by react-query when the sidebar asks too.
export const useRedState = () =>
	useQuery<AlertRedState>({
		queryKey: [...queryKeys.alerts, 'red-state'],
		queryFn: async () => {
			const response = await alertsApi.getRedState();
			if (!response.success || !response.data) {
				throw new Error(response.error || 'Failed to fetch the red state');
			}
			return response.data;
		},
		staleTime: 4 * 1000,
		refetchInterval: ACTIVE_ALERTS_POLL_MS,
		placeholderData: keepPreviousData,
	});
