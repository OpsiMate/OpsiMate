import { sessionSettingsApi } from '@/lib/api';
import { SessionSettings, UpdateSessionSettings } from '@OpsiMate/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '../queryKeys';

export const useSessionSettings = () => {
	return useQuery({
		queryKey: queryKeys.sessionSettings,
		queryFn: async (): Promise<SessionSettings> => {
			const response = await sessionSettingsApi.getSettings();
			if (!response.success || !response.data) {
				throw new Error(response.error || 'Failed to fetch the session settings');
			}
			return response.data;
		},
	});
};

export const useUpdateSessionSettings = () => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async (updates: UpdateSessionSettings): Promise<SessionSettings> => {
			const response = await sessionSettingsApi.updateSettings(updates);
			if (!response.success || !response.data) {
				throw new Error(response.error || 'Failed to update the session settings');
			}
			return response.data;
		},
		onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.sessionSettings }),
	});
};
