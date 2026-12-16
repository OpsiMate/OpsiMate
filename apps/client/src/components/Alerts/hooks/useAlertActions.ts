import { useDeleteAlert, useSilenceAlert, useUnresolveAlert, useUnsilenceAlert } from '@/hooks/queries/alerts';
import { useToast } from '@/hooks/use-toast';

// Single-alert actions. Every bulk action goes through useBulkAlertAction — one server
// request over ids or over every alert matching a query.
export const useAlertActions = () => {
	const silenceAlertMutation = useSilenceAlert();
	const unsilenceAlertMutation = useUnsilenceAlert();
	const deleteAlertMutation = useDeleteAlert();
	const unresolveAlertMutation = useUnresolveAlert();
	const { toast } = useToast();

	const handleSilenceAlert = async (alertId: string, silencedUntil?: string | null, comment?: string) => {
		try {
			await silenceAlertMutation.mutateAsync({ alertId, silencedUntil, comment });
		} catch {
			toast({
				title: 'Error silencing alert',
				description: 'Failed to silence alert',
				variant: 'destructive',
			});
		}
	};

	const handleUnsilenceAlert = async (alertId: string) => {
		try {
			await unsilenceAlertMutation.mutateAsync(alertId);
		} catch {
			toast({
				title: 'Error unsilencing alert',
				description: 'Failed to unsilence alert',
				variant: 'destructive',
			});
		}
	};

	// Deleting an active alert IS resolving it (the DELETE route resolves; permanent
	// deletion is API-only and not offered in the UI), so the feedback speaks in resolve
	// terms.
	const handleDeleteAlert = async (alertId: string, comment?: string) => {
		try {
			await deleteAlertMutation.mutateAsync({ alertId, comment });
			toast({
				title: 'Alert resolved',
				description: 'The alert was moved to Resolved.',
			});
		} catch (error) {
			toast({
				title: 'Error resolving alert',
				// The server's reason when it gave one (an auto-fixed alert, for instance).
				description: error instanceof Error && error.message ? error.message : 'Failed to resolve alert',
				variant: 'destructive',
			});
		}
	};

	const handleUnresolveAlert = async (alertId: string) => {
		try {
			await unresolveAlertMutation.mutateAsync(alertId);
			toast({
				title: 'Alert unresolved',
				description: 'The alert was moved back to firing.',
			});
		} catch {
			toast({
				title: 'Error unresolving alert',
				description: 'Failed to move the alert back to firing',
				variant: 'destructive',
			});
		}
	};

	return {
		handleSilenceAlert,
		handleUnsilenceAlert,
		handleDeleteAlert,
		handleUnresolveAlert,
	};
};
