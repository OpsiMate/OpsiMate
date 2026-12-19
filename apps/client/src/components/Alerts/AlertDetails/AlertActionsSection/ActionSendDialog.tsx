import { ActionTypeIcon } from '@/components/Actions/ActionTypeIcon';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { usePreviewAction, useRunAction } from '@/hooks/queries/actions';
import { useToast } from '@/hooks/use-toast';
import { pluralize } from '@/lib/text';
import { Action, ActionOverrides, ActionPreview, Alert } from '@OpsiMate/shared';
import { Loader2, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { HttpPreviewFields, JiraPreviewFields, SlackPreviewFields, TeamsPreviewFields } from './ActionPreviewFields';
import {
	BulkSendFailure,
	BulkSendFields,
	BulkSendProgress,
	EditedHttpField,
	applyEditedHttpFields,
	buildSharedActionOverrides,
	clearUnresolvedFields,
	extractEditedHttpFields,
	formatBulkSendSummaryToast,
	httpConfigOf,
	initialFieldsFromPreview,
} from './bulkActionSend';

export interface ActionSendDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	action: Action | null;
	alert?: Alert;
	alerts?: Alert[];
}

interface ResolveBulkItemOverridesParams {
	targetAction: Action;
	target: Alert;
	index: number;
	sharedOverrides: ActionOverrides;
	httpFieldEdits: EditedHttpField[] | null;
}

const EMPTY_FIELDS: BulkSendFields = {
	message: '',
	title: '',
	summary: '',
	description: '',
	body: '',
};

export const ActionSendDialog = ({ open, onOpenChange, action, alert, alerts }: ActionSendDialogProps) => {
	const { toast } = useToast();
	const previewMutation = usePreviewAction();
	const runMutation = useRunAction();

	const targetAlerts = alerts && alerts.length > 0 ? alerts : alert ? [alert] : [];
	const targetAlertsKey = targetAlerts.map((item) => item.id).join(',');
	const primaryAlert = targetAlerts[0] ?? null;
	const isBulk = targetAlerts.length > 1;

	const [preview, setPreview] = useState<ActionPreview | null>(null);
	const [initialFields, setInitialFields] = useState<BulkSendFields>(EMPTY_FIELDS);
	const [error, setError] = useState<string | null>(null);
	const [bulkProgress, setBulkProgress] = useState<BulkSendProgress | null>(null);
	const [bulkFailures, setBulkFailures] = useState<BulkSendFailure[]>([]);
	const mountedRef = useRef(true);
	const deliveredAlertIdsRef = useRef<Set<string>>(new Set());

	// Editable fields (only the relevant ones are used per action type)
	const [message, setMessage] = useState('');
	const [title, setTitle] = useState('');
	const [summary, setSummary] = useState('');
	const [description, setDescription] = useState('');
	const [body, setBody] = useState('');

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	useEffect(() => {
		if (!open || !action || !primaryAlert) return;
		deliveredAlertIdsRef.current = new Set();
		let cancelled = false;
		setPreview(null);
		setInitialFields(EMPTY_FIELDS);
		setError(null);
		setBulkProgress(null);
		setBulkFailures([]);
		previewMutation
			.mutateAsync({ id: action.id, alert: primaryAlert })
			.then((p) => {
				if (cancelled) return;
				if (!p) throw new Error('Failed to build preview');
				const nextFields = initialFieldsFromPreview(p, action);
				setPreview(p);
				setInitialFields(nextFields);
				setMessage(nextFields.message);
				setTitle(nextFields.title);
				setSummary(nextFields.summary);
				setDescription(nextFields.description);
				setBody(nextFields.body);
			})
			.catch((err) => {
				if (!cancelled) {
					setError(err instanceof Error ? err.message : 'Failed to build preview');
				}
			});
		return () => {
			cancelled = true;
		};
		// previewMutation is stable; re-run when the dialog opens or the target action/selection changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, action?.id, primaryAlert?.id, targetAlertsKey]);

	const currentFields = (): BulkSendFields => ({
		message,
		title,
		summary,
		description,
		body,
	});

	const buildSingleOverrides = (): ActionOverrides => {
		if (!preview) return {};
		switch (preview.type) {
			case 'slack':
				return { message };
			case 'teams':
				return { title, message };
			case 'jira':
				return { summary, description };
			case 'http':
				return { body };
			default:
				return {};
		}
	};

	const resolveBulkItemOverrides = async ({
		targetAction,
		target,
		index,
		sharedOverrides,
		httpFieldEdits,
	}: ResolveBulkItemOverridesParams): Promise<ActionOverrides> => {
		if (httpFieldEdits === null) return sharedOverrides;
		if (httpFieldEdits.length === 0) return {};
		if (index === 0) return { body };
		const targetPreview = await previewMutation.mutateAsync({ id: targetAction.id, alert: target });
		if (targetPreview?.type !== 'http') return sharedOverrides;
		const cleanedTargetBody = clearUnresolvedFields(targetPreview.body, targetAction);
		return { body: applyEditedHttpFields(cleanedTargetBody, httpFieldEdits) };
	};

	const handleBulkSend = async (targetAction: Action, activePreview: ActionPreview) => {
		const fields = currentFields();
		const sharedOverrides = buildSharedActionOverrides(activePreview, initialFields, fields);
		const httpFieldEdits =
			activePreview.type === 'http'
				? extractEditedHttpFields(targetAction, initialFields.body, fields.body)
				: null;

		const deliveredIds = deliveredAlertIdsRef.current;
		const failures: BulkSendFailure[] = [];
		let sent = targetAlerts.filter((item) => deliveredIds.has(item.id)).length;
		const total = targetAlerts.length;
		let completed = sent;
		setBulkFailures([]);
		setBulkProgress({ completed, total });

		for (let index = 0; index < total; index += 1) {
			const target = targetAlerts[index];
			if (deliveredIds.has(target.id)) continue;
			try {
				const overrides = await resolveBulkItemOverrides({
					targetAction,
					target,
					index,
					sharedOverrides,
					httpFieldEdits,
				});
				const result = await runMutation.mutateAsync({ id: targetAction.id, alert: target, overrides });
				if (result?.ok) {
					sent += 1;
					deliveredIds.add(target.id);
				} else {
					failures.push({
						alertId: target.id,
						alertName: target.alertName,
						reason: result?.message || 'Unknown error',
					});
				}
			} catch (err) {
				failures.push({
					alertId: target.id,
					alertName: target.alertName,
					reason: err instanceof Error ? err.message : 'Unknown error',
				});
			}
			completed += 1;
			if (mountedRef.current) {
				setBulkProgress({ completed, total });
			}
		}

		if (mountedRef.current) {
			setBulkProgress(null);
			setBulkFailures(failures);
		}

		toast(formatBulkSendSummaryToast(targetAction.name, { sent, total, failures }));

		if (failures.length === 0 && mountedRef.current) {
			onOpenChange(false);
		}
	};

	const handleSend = async () => {
		if (!action || !primaryAlert) return;
		if (isBulk && preview) {
			await handleBulkSend(action, preview);
			return;
		}
		try {
			const result = await runMutation.mutateAsync({
				id: action.id,
				alert: primaryAlert,
				overrides: buildSingleOverrides(),
			});
			if (!result) throw new Error('Unknown error');
			toast({
				title: result.ok ? `${action.name} sent` : `${action.name} failed`,
				description: result.message,
				variant: result.ok ? undefined : 'destructive',
			});
			if (result.ok) onOpenChange(false);
		} catch (err) {
			toast({
				title: `${action.name} failed`,
				description: err instanceof Error ? err.message : 'Unknown error',
				variant: 'destructive',
			});
		}
	};

	const isSending = bulkProgress !== null || runMutation.isPending;
	const isLoading = previewMutation.isPending && !preview && bulkProgress === null;

	const handleDialogOpenChange = (nextOpen: boolean) => {
		if (!nextOpen && isSending) return;
		onOpenChange(nextOpen);
	};

	const renderFields = (shown: ActionPreview) => {
		switch (shown.type) {
			case 'slack':
				return <SlackPreviewFields preview={shown} message={message} onMessageChange={setMessage} />;
			case 'teams':
				return (
					<TeamsPreviewFields
						preview={shown}
						title={title}
						message={message}
						onTitleChange={setTitle}
						onMessageChange={setMessage}
					/>
				);
			case 'jira':
				return (
					<JiraPreviewFields
						preview={shown}
						summary={summary}
						description={description}
						onSummaryChange={setSummary}
						onDescriptionChange={setDescription}
					/>
				);
			case 'http':
				return (
					<HttpPreviewFields
						preview={shown}
						config={httpConfigOf(action)}
						body={body}
						onBodyChange={setBody}
					/>
				);
		}
	};

	const renderPreview = () => {
		if (isLoading) {
			return (
				<div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
					<Loader2 className="h-4 w-4 animate-spin" /> Building preview…
				</div>
			);
		}
		if (error) return <div className="py-6 text-sm text-destructive">{error}</div>;
		if (!preview) return null;
		return <div className="space-y-4 py-1">{renderFields(preview)}</div>;
	};

	const sendLabel = bulkProgress
		? `Sending ${Math.min(bulkProgress.completed + 1, bulkProgress.total)} of ${bulkProgress.total}…`
		: isBulk && bulkFailures.length > 0
			? `Retry ${bulkFailures.length} failed ${pluralize(bulkFailures.length, 'alert')}`
			: isBulk
				? `Send to ${targetAlerts.length} ${pluralize(targetAlerts.length, 'alert')}`
				: 'Send';

	const bulkHttpNote =
		action?.type === 'http'
			? ' Unedited HTTP placeholders resolve on the server for each alert; missing values remain as literal placeholders.'
			: '';

	return (
		<Dialog open={open} onOpenChange={handleDialogOpenChange}>
			<DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						{action && <ActionTypeIcon type={action.type} className="h-5 w-5" />}
						{action?.name ?? 'Run action'}
					</DialogTitle>
					<DialogDescription>
						{isBulk && primaryAlert
							? `Previewing "${primaryAlert.alertName}". Sending delivers ${targetAlerts.length} separate messages (one per selected alert). Unedited fields keep each alert's template values; edited fields apply to all ${targetAlerts.length} alerts.${bulkHttpNote}`
							: 'Review and edit the message below before sending.'}
					</DialogDescription>
				</DialogHeader>

				{renderPreview()}

				{bulkProgress && (
					<div
						className="flex items-center gap-2 text-sm text-muted-foreground"
						role="status"
						aria-live="polite"
					>
						<Loader2 className="h-4 w-4 animate-spin" />
						<span>
							Processed {bulkProgress.completed} of {bulkProgress.total}…
						</span>
					</div>
				)}

				{bulkFailures.length > 0 && (
					<div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm space-y-1">
						<p className="font-medium text-destructive">
							Failed to send {bulkFailures.length} of {targetAlerts.length}{' '}
							{pluralize(targetAlerts.length, 'alert')}:
						</p>
						<ul className="list-disc pl-5 space-y-0.5 text-xs text-destructive">
							{bulkFailures.map((failure) => (
								<li key={failure.alertId}>
									<span className="font-medium">{failure.alertName}:</span> {failure.reason}
								</li>
							))}
						</ul>
					</div>
				)}

				<DialogFooter>
					<Button variant="outline" onClick={() => handleDialogOpenChange(false)} disabled={isSending}>
						Cancel
					</Button>
					<Button onClick={handleSend} disabled={!!error || !preview || isSending}>
						{isSending ? (
							<Loader2 className="h-4 w-4 mr-1 animate-spin" />
						) : (
							<Send className="h-4 w-4 mr-1" />
						)}
						{sendLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
