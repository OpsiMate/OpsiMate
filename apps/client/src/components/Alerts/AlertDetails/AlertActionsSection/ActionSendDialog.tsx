import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { usePreviewAction, useRunAction } from '@/hooks/queries/actions';
import { Action, ActionOverrides, ActionPreview, Alert } from '@OpsiMate/shared';
import { Loader2, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ActionTypeIcon } from '@/components/Actions/ActionTypeIcon';
import { HttpPreviewFields, JiraPreviewFields, SlackPreviewFields, TeamsPreviewFields } from './ActionPreviewFields';
import { httpConfigOf, overridesForSendValues, sendFieldValuesFromPreview } from './actionSend';

interface ActionSendDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	action: Action | null;
	alert: Alert;
}

export const ActionSendDialog = ({ open, onOpenChange, action, alert }: ActionSendDialogProps) => {
	const { toast } = useToast();
	const previewMutation = usePreviewAction();
	const runMutation = useRunAction();

	const [preview, setPreview] = useState<ActionPreview | null>(null);
	const [error, setError] = useState<string | null>(null);

	// Editable fields (only the relevant ones are used per action type)
	const [message, setMessage] = useState('');
	const [title, setTitle] = useState('');
	const [summary, setSummary] = useState('');
	const [description, setDescription] = useState('');
	const [body, setBody] = useState('');

	useEffect(() => {
		if (!open || !action) return;
		let cancelled = false;
		setPreview(null);
		setError(null);
		previewMutation
			.mutateAsync({ id: action.id, alert })
			.then((p) => {
				if (cancelled) return;
				if (!p) throw new Error('Failed to build preview');
				setPreview(p);
				const fields = sendFieldValuesFromPreview(p, action);
				setMessage(fields.message);
				setTitle(fields.title);
				setSummary(fields.summary);
				setDescription(fields.description);
				setBody(fields.body);
			})
			.catch((err) => {
				if (cancelled) return;
				setError(err instanceof Error ? err.message : 'Failed to build preview');
			});
		// A preview that resolves after the dialog closed or moved to another alert belongs
		// to a previous session; drop it so it cannot fill the form for the current one.
		return () => {
			cancelled = true;
		};
		// previewMutation is stable; re-run when the dialog opens or the target action/alert changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, action?.id, alert?.id]);

	const buildOverrides = (): ActionOverrides => {
		if (!preview) return {};
		return overridesForSendValues(preview.type, { message, title, summary, description, body });
	};

	const handleSend = async () => {
		if (!action) return;
		try {
			const result = await runMutation.mutateAsync({ id: action.id, alert, overrides: buildOverrides() });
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

	const isLoading = previewMutation.isPending && !preview;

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

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						{action && <ActionTypeIcon type={action.type} className="h-5 w-5" />}
						{action?.name ?? 'Run action'}
					</DialogTitle>
					<DialogDescription>Review and edit the message below before sending.</DialogDescription>
				</DialogHeader>

				{renderPreview()}

				<DialogFooter>
					<Button variant="outline" onClick={() => onOpenChange(false)} disabled={runMutation.isPending}>
						Cancel
					</Button>
					<Button onClick={handleSend} disabled={!!error || !preview || runMutation.isPending}>
						{runMutation.isPending ? (
							<Loader2 className="h-4 w-4 mr-1 animate-spin" />
						) : (
							<Send className="h-4 w-4 mr-1" />
						)}
						Send
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
