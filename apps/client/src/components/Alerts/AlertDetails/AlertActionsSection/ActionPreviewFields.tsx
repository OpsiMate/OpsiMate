import { LabeledField } from '@/components/ui/labeled-field';
import {
	HttpActionConfig,
	HttpActionPreview,
	JiraActionPreview,
	SlackActionPreview,
	TeamsActionPreview,
} from '@OpsiMate/shared';
import { ReactNode, useMemo } from 'react';
import { SendFieldsForm } from './SendFieldsForm';

const hostOf = (url: string): string => {
	try {
		return new URL(url).host;
	} catch {
		return url;
	}
};

const parseBody = (text: string): unknown => {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
};

interface DestinationRowProps {
	label: string;
	children: ReactNode;
}

const DestinationRow = ({ label, children }: DestinationRowProps) => (
	<div className="flex items-start gap-2 text-sm">
		<span className="text-muted-foreground min-w-[80px]">{label}</span>
		<span className="text-foreground break-all">{children}</span>
	</div>
);

interface SlackPreviewFieldsProps {
	preview: SlackActionPreview;
	message: string;
	onMessageChange: (message: string) => void;
}

export const SlackPreviewFields = ({ preview, message, onMessageChange }: SlackPreviewFieldsProps) => (
	<>
		<DestinationRow label="Destination">
			Slack{preview.channel ? ` · ${preview.channel}` : ''} ({hostOf(preview.webhookUrl)})
		</DestinationRow>
		<LabeledField
			as="textarea"
			id="send-message"
			label="Message"
			value={message}
			onChange={(e) => onMessageChange(e.target.value)}
			rows={6}
		/>
	</>
);

interface TeamsPreviewFieldsProps {
	preview: TeamsActionPreview;
	title: string;
	message: string;
	onTitleChange: (title: string) => void;
	onMessageChange: (message: string) => void;
}

export const TeamsPreviewFields = ({
	preview,
	title,
	message,
	onTitleChange,
	onMessageChange,
}: TeamsPreviewFieldsProps) => (
	<>
		<DestinationRow label="Destination">Microsoft Teams ({hostOf(preview.webhookUrl)})</DestinationRow>
		<LabeledField
			as="input"
			id="send-title"
			label="Title"
			value={title}
			onChange={(e) => onTitleChange(e.target.value)}
		/>
		<LabeledField
			as="textarea"
			id="send-message"
			label="Message"
			value={message}
			onChange={(e) => onMessageChange(e.target.value)}
			rows={6}
		/>
	</>
);

interface JiraPreviewFieldsProps {
	preview: JiraActionPreview;
	summary: string;
	description: string;
	onSummaryChange: (summary: string) => void;
	onDescriptionChange: (description: string) => void;
}

export const JiraPreviewFields = ({
	preview,
	summary,
	description,
	onSummaryChange,
	onDescriptionChange,
}: JiraPreviewFieldsProps) => (
	<>
		<DestinationRow label="Project">
			{preview.projectKey} · {preview.issueType} ({hostOf(preview.baseUrl)})
		</DestinationRow>
		<LabeledField
			as="input"
			id="send-summary"
			label="Summary"
			value={summary}
			onChange={(e) => onSummaryChange(e.target.value)}
		/>
		<LabeledField
			as="textarea"
			id="send-description"
			label="Description"
			value={description}
			onChange={(e) => onDescriptionChange(e.target.value)}
			rows={6}
			placeholder="Optional description"
		/>
	</>
);

interface HttpPreviewFieldsProps {
	preview: HttpActionPreview;
	config: HttpActionConfig | null;
	body: string;
	onBodyChange: (body: string) => void;
}

export const HttpPreviewFields = ({ preview, config, body, onBodyChange }: HttpPreviewFieldsProps) => {
	// The author marked fields the sender may change: show just those, prefilled from the
	// rendered JSON, and send the body with the edits written in. Falls back to the raw body
	// when the rendered request is not JSON after all.
	const editableFields = config?.editableFields ?? [];
	const parsedBody = useMemo(
		(): unknown => (editableFields.length === 0 ? undefined : parseBody(body)),
		[body, editableFields.length]
	);
	const renderedBody = useMemo(
		(): unknown => (editableFields.length > 0 ? parseBody(preview.body) : undefined),
		[preview, editableFields.length]
	);
	const fieldsForm = parsedBody !== undefined && parsedBody !== null && typeof parsedBody === 'object';

	return (
		<>
			<DestinationRow label="Request">
				<span className="font-mono text-xs">
					{preview.method} {preview.url}
				</span>
			</DestinationRow>
			{config?.fireAndForget && (
				<p className="text-xs text-muted-foreground">
					This action doesn't wait for a response: Send reports success once the request is out, whatever the
					receiver answers later.
				</p>
			)}
			{fieldsForm ? (
				<SendFieldsForm
					body={parsedBody}
					original={renderedBody}
					fields={editableFields}
					onChange={(next) => onBodyChange(JSON.stringify(next, null, 2))}
				/>
			) : (
				<LabeledField
					as="textarea"
					id="send-body"
					label="Request body"
					value={body}
					onChange={(e) => onBodyChange(e.target.value)}
					rows={8}
					className="font-mono text-xs"
				/>
			)}
		</>
	);
};
