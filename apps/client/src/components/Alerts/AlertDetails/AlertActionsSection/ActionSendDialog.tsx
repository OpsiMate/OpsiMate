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
import { Action, ActionOverrides, ActionPreview, Alert, HttpActionConfig } from '@OpsiMate/shared';
import { Loader2, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ActionTypeIcon } from '@/components/Actions/ActionTypeIcon';
import { HttpPreviewFields, JiraPreviewFields, SlackPreviewFields, TeamsPreviewFields } from './ActionPreviewFields';
import { getAtPath, setAtPath } from '@/lib/jsonFields';

const httpConfigOf = (action: Action | null): HttpActionConfig | null =>
	action?.type === 'http' ? (action.config as HttpActionConfig) : null;

// A chosen field whose variable this alert has no value for ({{label.priority}} with no
// such tag) renders as that placeholder, literally. The sender is about to type it in,
// so it starts empty rather than making them delete the braces first.
const clearUnresolvedFields = (body: string, action: Action): string => {
	const fields = httpConfigOf(action)?.editableFields ?? [];
	if (fields.length === 0) return body;
	let parsed: unknown;
	try {
		parsed = JSON.parse(body) as unknown;
	} catch {
		return body;
	}
	let changed = false;
	for (const field of fields) {
		const value = getAtPath(parsed, field.path);
		if (typeof value === 'string' && /^\{\{\s*[\w.]+\s*\}\}$/.test(value)) {
			parsed = setAtPath(parsed, field.path, '');
			changed = true;
		}
	}
	return changed ? JSON.stringify(parsed, null, 2) : body;
};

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
		setPreview(null);
		setError(null);
		previewMutation
			.mutateAsync({ id: action.id, alert })
			.then((p) => {
				if (!p) throw new Error('Failed to build preview');
				setPreview(p);
				switch (p.type) {
					case 'slack':
						setMessage(p.message);
						break;
					case 'teams':
						setTitle(p.title);
						setMessage(p.message);
						break;
					case 'jira':
						setSummary(p.summary);
						setDescription(p.description);
						break;
					case 'http':
						setBody(clearUnresolvedFields(p.body, action));
						break;
				}
			})
			.catch((err) => setError(err instanceof Error ? err.message : 'Failed to build preview'));
		// previewMutation is stable; re-run when the dialog opens or the target action/alert changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, action?.id, alert?.id]);

	const buildOverrides = (): ActionOverrides => {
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
