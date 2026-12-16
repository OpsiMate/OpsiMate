import { dailyResetApi } from '@/lib/api';
import { DailyResetSettings, UpdateDailyResetSettings } from '@OpsiMate/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '../queryKeys';

export const useDailyResetSettings = () => {
	return useQuery({
		queryKey: queryKeys.dailyReset,
		queryFn: async (): Promise<DailyResetSettings> => {
			const response = await dailyResetApi.getSettings();
			if (!response.success || !response.data) {
				throw new Error(response.error || 'Failed to fetch daily reset settings');
			}
			return response.data;
		},
	});
};

export const useUpdateDailyResetSettings = () => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (updates: UpdateDailyResetSettings) => {
			const response = await dailyResetApi.updateSettings(updates);
			if (!response.success || !response.data) {
				throw new Error(response.error || 'Failed to update daily reset settings');
			}
			return response.data;
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.dailyReset }),
	});
};
