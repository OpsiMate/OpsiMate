import { ActionTypeIcon } from '@/components/Actions/ActionTypeIcon';
import {
	ActionSendFieldValues,
	changedOverrides,
	clearUnresolvedFields,
	emptySendFieldValues,
	httpConfigOf,
	sendFieldValuesFromPreview,
} from '@/components/Alerts/AlertDetails/AlertActionsSection/actionSend';
import {
	HttpPreviewFields,
	JiraPreviewFields,
	SlackPreviewFields,
	TeamsPreviewFields,
} from '@/components/Alerts/AlertDetails/AlertActionsSection/ActionPreviewFields';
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
import { actionMatchesAlert } from '@/lib/actions';
import { getAtPath, setAtPath } from '@/lib/jsonFields';
import { pluralize } from '@/lib/text';
import { Action, ActionOverrides, ActionPreview, Alert } from '@OpsiMate/shared';
import { Loader2, Send } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

interface AlertsBulkSendDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	action: Action | null;
	// Every selected alert; the ones the action's matcher accepts are the targets.
	alerts: Alert[];
}

// One shared field edit to write into an alert's rendered JSON body.
interface HttpFieldEdit {
	path: string;
	value: unknown;
}

const alertLabel = (alert: Alert): string => alert.alertName || alert.id;

const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
};

// The alert's own rendered body, with the fields the sender edited written in. Fields
// the sender did not touch keep this alert's rendered values.
const httpBodyForAlert = (preview: ActionPreview, action: Action, edits: HttpFieldEdit[]): string => {
	if (preview.type !== 'http') return '';
	const body = clearUnresolvedFields(preview.body, action);
	if (edits.length === 0) return body;
	const parsed = parseJson(body);
	if (parsed === undefined) return body;
	let next = parsed;
	for (const edit of edits) {
		next = setAtPath(next, edit.path, edit.value);
	}
	return JSON.stringify(next, null, 2);
};

interface AlertOverridesArgs {
	alert: Alert;
	action: Action;
	preview: ActionPreview;
	shared: ActionOverrides;
	edits: HttpFieldEdit[] | null;
	sharedBody: string | null;
	previewForAlert: (alert: Alert) => Promise<ActionPreview>;
}

// What one alert's run carries: shared overrides for Slack/Teams/Jira, or a body
// rendered for that alert with the sender's edits written in.
const overridesForAlert = async ({
	alert,
	action,
	preview,
	shared,
	edits,
	sharedBody,
	previewForAlert,
}: AlertOverridesArgs): Promise<ActionOverrides | undefined> => {
	if (preview.type !== 'http') return Object.keys(shared).length > 0 ? shared : undefined;
	if (sharedBody !== null) return { body: sharedBody };
	if (edits === null) return undefined;
	const alertPreview = await previewForAlert(alert);
	if (!alertPreview) throw new Error('Failed to build preview');
	return { body: httpBodyForAlert(alertPreview, action, edits) };
};

export const AlertsBulkSendDialog = ({ open, onOpenChange, action, alerts }: AlertsBulkSendDialogProps) => {
	const { toast } = useToast();
	const previewMutation = usePreviewAction();
	const runMutation = useRunAction();

	const targets = useMemo(
		() => (action ? alerts.filter((alert) => actionMatchesAlert(action, alert)) : []),
		[action, alerts]
	);
	const sample = targets[0];

	const [preview, setPreview] = useState<ActionPreview | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [values, setValues] = useState<ActionSendFieldValues>(emptySendFieldValues);
	const [initial, setInitial] = useState<ActionSendFieldValues | null>(null);
	const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

	const sending = progress !== null;

	useEffect(() => {
		if (!open || !action || !sample) return;
		setPreview(null);
		setError(null);
		setInitial(null);
		setProgress(null);
		previewMutation
			.mutateAsync({ id: action.id, alert: sample })
			.then((p) => {
				if (!p) throw new Error('Failed to build preview');
				const fields = sendFieldValuesFromPreview(p, action);
				setPreview(p);
				setInitial(fields);
				setValues(fields);
			})
			.catch((err) => setError(err instanceof Error ? err.message : 'Failed to build preview'));
		// previewMutation is stable; re-run when the dialog opens or the action/sample changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, action?.id, sample?.id]);

	const handleOpenChange = (next: boolean) => {
		if (!next && sending) return;
		onOpenChange(next);
	};

	const setField = (key: keyof ActionSendFieldValues, value: string) =>
		setValues((previous) => ({ ...previous, [key]: value }));

	// Which HTTP editable fields the sender changed, read off the two rendered bodies.
	// null means the dialog is in raw-body mode (no editable fields, or not JSON).
	const httpFieldEdits = (before: ActionSendFieldValues, after: ActionSendFieldValues): HttpFieldEdit[] | null => {
		if (!action) return null;
		const fields = httpConfigOf(action)?.editableFields ?? [];
		if (fields.length === 0) return null;
		const parsedBefore = parseJson(before.body);
		const parsedAfter = parseJson(after.body);
		if (parsedBefore === undefined || parsedAfter === undefined) return null;
		const edits: HttpFieldEdit[] = [];
		for (const field of fields) {
			const value = getAtPath(parsedAfter, field.path);
			if (!Object.is(getAtPath(parsedBefore, field.path), value)) {
				edits.push({ path: field.path, value });
			}
		}
		return edits;
	};

	const handleSend = async () => {
		if (!action || !preview || !initial || targets.length === 0) return;
		const snapshot = { ...values };
		const total = targets.length;
		const failures: { alert: string; message: string }[] = [];
		let sent = 0;

		setError(null);
		setProgress({ done: 0, total });

		// Slack/Teams/Jira: only the fields the sender changed go out as overrides.
		const shared = preview.type === 'http' ? {} : changedOverrides(preview.type, snapshot, initial);
		const edits = preview.type === 'http' ? httpFieldEdits(initial, snapshot) : null;
		// Raw HTTP body (no editable fields): a changed body is the one shared override.
		const sharedBody =
			preview.type === 'http' && edits === null && snapshot.body !== initial.body ? snapshot.body : null;

		for (let index = 0; index < targets.length; index += 1) {
			const alert = targets[index];
			try {
				const overrides = await overridesForAlert({
					alert,
					action,
					preview,
					shared,
					edits,
					sharedBody,
					previewForAlert: (target) => previewMutation.mutateAsync({ id: action.id, alert: target }),
				});
				const result = await runMutation.mutateAsync({ id: action.id, alert, overrides });
				if (!result) throw new Error('Unknown error');
				if (result.ok) sent += 1;
				else failures.push({ alert: alertLabel(alert), message: result.message });
			} catch (err) {
				failures.push({
					alert: alertLabel(alert),
					message: err instanceof Error ? err.message : 'Unknown error',
				});
			}
			setProgress({ done: index + 1, total });
		}

		setProgress(null);
		toast({
			title: `Sent ${sent} of ${total}`,
			description: failures.length
				? failures.map((failure) => `${failure.alert}: ${failure.message}`).join('\n')
				: `${action.name} sent to ${total} ${pluralize(total, 'alert')}.`,
			variant: failures.length > 0 ? 'destructive' : undefined,
		});
		onOpenChange(false);
	};

	const renderFields = (shown: ActionPreview) => {
		switch (shown.type) {
			case 'slack':
				return (
					<SlackPreviewFields
						preview={shown}
						message={values.message}
						onMessageChange={(value) => setField('message', value)}
					/>
				);
			case 'teams':
				return (
					<TeamsPreviewFields
						preview={shown}
						title={values.title}
						message={values.message}
						onTitleChange={(value) => setField('title', value)}
						onMessageChange={(value) => setField('message', value)}
					/>
				);
			case 'jira':
				return (
					<JiraPreviewFields
						preview={shown}
						summary={values.summary}
						description={values.description}
						onSummaryChange={(value) => setField('summary', value)}
						onDescriptionChange={(value) => setField('description', value)}
					/>
				);
			case 'http':
				return (
					<HttpPreviewFields
						preview={shown}
						config={httpConfigOf(action)}
						body={values.body}
						onBodyChange={(value) => setField('body', value)}
					/>
				);
		}
	};

	const renderPreview = () => {
		if (targets.length === 0) {
			return <div className="py-6 text-sm text-destructive">No selected alerts match this action.</div>;
		}
		if (previewMutation.isPending && !preview) {
			return (
				<div className="flex items-center justify-center py-10 text-muted-foreground gap-2">
					<Loader2 className="h-4 w-4 animate-spin" /> Building preview…
				</div>
			);
		}
		if (error) return <div className="py-6 text-sm text-destructive">{error}</div>;
		if (!preview) return null;
		return (
			<div className="space-y-4 py-1">
				{targets.length > 1 && sample && (
					<p className="text-xs text-muted-foreground">
						Shown for “{sample.alertName || sample.id}”. Fields you edit are sent for every alert; fields
						you leave alone are filled in from each alert's own details.
					</p>
				)}
				{renderFields(preview)}
			</div>
		);
	};

	const description = !action
		? ''
		: targets.length === alerts.length
			? `Sends one message per alert to the ${targets.length} selected ${pluralize(targets.length, 'alert')}.`
			: `Sends one message per alert — ${targets.length} of the ${alerts.length} selected ${pluralize(alerts.length, 'alert')} match this action.`;

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						{action && <ActionTypeIcon type={action.type} className="h-5 w-5" />}
						{action?.name ?? 'Send to alerts'}
					</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>

				{renderPreview()}

				<DialogFooter>
					{progress && (
						<span className="mr-auto text-sm text-muted-foreground">
							Sending {Math.min(progress.done + 1, progress.total)} of {progress.total}…
						</span>
					)}
					<Button variant="outline" onClick={() => handleOpenChange(false)} disabled={sending}>
						Cancel
					</Button>
					<Button
						onClick={handleSend}
						disabled={!!error || !preview || !initial || targets.length === 0 || sending}
					>
						{sending ? (
							<Loader2 className="h-4 w-4 mr-1 animate-spin" />
						) : (
							<Send className="h-4 w-4 mr-1" />
						)}
						{sending ? 'Sending…' : `Send to ${targets.length} ${pluralize(targets.length, 'alert')}`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
