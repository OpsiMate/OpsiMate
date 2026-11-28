import { useToast } from '@/hooks/use-toast';
import { QueryObserverResult, RefetchOptions } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

export interface UseAlertsRefreshOptions {
	// The query's dataUpdatedAt: every successful fetch, polled or manual, moves the
	// "last refreshed" stamp. 0 (no data yet) leaves the mount time in place.
	dataUpdatedAt?: number;
}

// The manual refresh button and the "last refreshed" stamp. Polling itself is the
// query's refetchInterval (useAlerts / useResolvedAlerts): this hook used to run its
// own 5 s timer on top, which doubled every list request.
export const useAlertsRefresh = (
	refetch: (options?: RefetchOptions) => Promise<QueryObserverResult>,
	options?: UseAlertsRefreshOptions
) => {
	const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
	const [isRefreshing, setIsRefreshing] = useState(false);
	const { toast } = useToast();
	const dataUpdatedAt = options?.dataUpdatedAt ?? 0;

	useEffect(() => {
		if (dataUpdatedAt > 0) setLastRefresh(new Date(dataUpdatedAt));
	}, [dataUpdatedAt]);

	const handleManualRefresh = async () => {
		setIsRefreshing(true);
		try {
			// refetch() resolves with an error result instead of throwing, so check it here.
			const result = await refetch();
			if (result.isError) throw result.error;
			setLastRefresh(new Date());
			toast({
				title: 'Alerts refreshed',
				description: 'The alerts list has been updated.',
			});
		} catch {
			toast({
				title: 'Error refreshing alerts',
				description: 'Failed to refresh alerts',
				variant: 'destructive',
			});
		} finally {
			setIsRefreshing(false);
		}
	};

	return {
		lastRefresh,
		isRefreshing,
		handleManualRefresh,
	};
};
