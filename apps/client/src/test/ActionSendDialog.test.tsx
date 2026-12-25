import { beforeEach, describe, expect, test, vi } from 'vitest';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import {
	AlertSeverity,
	AlertStatus,
	type Action,
	type ActionOverrides,
	type ActionPreview,
	type ActionTestResult,
	type Alert,
	type HttpActionConfig,
	type JiraActionPreview,
} from '@OpsiMate/shared';
import { ActionSendDialog } from '@/components/Alerts/AlertDetails/AlertActionsSection/ActionSendDialog';
import { act, render, screen, waitFor } from './test-utils';

interface PreviewInput {
	id: number;
	alert: Alert;
}

interface RunInput extends PreviewInput {
	overrides: ActionOverrides;
}

const previewMutateAsync = vi.fn<(input: PreviewInput) => Promise<ActionPreview>>();
const runMutateAsync = vi.fn<(input: RunInput) => Promise<ActionTestResult>>();
const toast = vi.fn();
const onOpenChange = vi.fn<(open: boolean) => void>();
let previewPending = false;
let runPending = false;

vi.mock('@/hooks/queries/actions', () => ({
	usePreviewAction: () => ({ mutateAsync: previewMutateAsync, isPending: previewPending }),
	useRunAction: () => ({ mutateAsync: runMutateAsync, isPending: runPending }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const timestamp = new Date(0).toISOString();
const sampleAlert: Alert = {
	id: 'disk-1',
	alertName: 'Disk full',
	alertUrl: 'https://example.com/alerts/disk-1',
	status: AlertStatus.FIRING,
	severity: AlertSeverity.CRITICAL,
	type: 'Custom',
	tags: {},
	startsAt: timestamp,
	updatedAt: timestamp,
	createdAt: timestamp,
	isSilenced: false,
};

const makeAction = (type: Action['type'], config: Action['config']): Action => ({
	id: 7,
	name: 'Notify on-call',
	type,
	config,
	labelMatchers: [],
	createdAt: timestamp,
	updatedAt: timestamp,
});

const slackPreview: ActionPreview = {
	type: 'slack',
	webhookUrl: 'https://hooks.slack.com/services/example',
	channel: '#ops',
	message: 'Disk full',
};
const slackAction = makeAction('slack', { webhookUrl: slackPreview.webhookUrl, channel: slackPreview.channel });
const httpUrl = 'https://example.com/hook';
const httpAction = (config: Partial<HttpActionConfig> = {}) =>
	makeAction('http', { url: httpUrl, method: 'POST', ...config });

const renderDialog = (action: Action | null = slackAction, open = true) =>
	render(<ActionSendDialog open={open} action={action} alert={sampleAlert} onOpenChange={onOpenChange} />);

const sendButton = () => screen.getByRole('button', { name: 'Send' });

const sendAndExpectOverrides = async (user: UserEvent, action: Action, overrides: ActionOverrides) => {
	await user.click(sendButton());
	expect(runMutateAsync).toHaveBeenCalledExactlyOnceWith({ id: action.id, alert: sampleAlert, overrides });
};

const editField = async (user: UserEvent, label: string, initial: string, edited: string) => {
	const field = await screen.findByRole('textbox', { name: label });
	expect(field).toHaveValue(initial);
	await user.clear(field);
	await user.type(field, edited);
};

beforeEach(() => {
	previewPending = false;
	runPending = false;
	previewMutateAsync.mockReset().mockResolvedValue(slackPreview);
	runMutateAsync.mockReset().mockResolvedValue({ ok: true, message: 'Delivered' });
	toast.mockClear();
	onOpenChange.mockClear();
});

describe('ActionSendDialog: preview and send', () => {
	test('sends the edited Slack message to the previewed channel and closes on success', async () => {
		const user = userEvent.setup();
		renderDialog();

		expect(await screen.findByText('Slack · #ops (hooks.slack.com)')).toBeInTheDocument();
		expect(previewMutateAsync).toHaveBeenCalledExactlyOnceWith({ id: slackAction.id, alert: sampleAlert });
		await editField(user, 'Message', 'Disk full', 'Please investigate');
		await sendAndExpectOverrides(user, slackAction, { message: 'Please investigate' });

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Notify on-call sent',
				description: 'Delivered',
				variant: undefined,
			})
		);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	test('sends the edited Teams title and message', async () => {
		const user = userEvent.setup();
		const webhookUrl = 'https://outlook.office.com/webhook/example';
		const action = makeAction('teams', { webhookUrl });
		previewMutateAsync.mockResolvedValue({ type: 'teams', webhookUrl, title: 'Disk alert', message: 'Disk full' });
		renderDialog(action);

		expect(await screen.findByText('Microsoft Teams (outlook.office.com)')).toBeInTheDocument();
		await editField(user, 'Title', 'Disk alert', 'Urgent');
		await editField(user, 'Message', 'Disk full', 'Free disk space');
		await sendAndExpectOverrides(user, action, { title: 'Urgent', message: 'Free disk space' });
	});

	test('sends the edited Jira summary and description for the previewed project', async () => {
		const user = userEvent.setup();
		const project: Pick<JiraActionPreview, 'baseUrl' | 'projectKey' | 'issueType'> = {
			baseUrl: 'https://example.atlassian.net',
			projectKey: 'OPS',
			issueType: 'Task',
		};
		const action = makeAction('jira', { ...project, email: 'ops@example.com', apiToken: 'example' });
		previewMutateAsync.mockResolvedValue({
			type: 'jira',
			...project,
			summary: 'Disk alert',
			description: 'Disk full',
		});
		renderDialog(action);

		expect(await screen.findByText('OPS · Task (example.atlassian.net)')).toBeInTheDocument();
		await editField(user, 'Summary', 'Disk alert', 'Clean up logs');
		await editField(user, 'Description', 'Disk full', 'Archive old logs');
		await sendAndExpectOverrides(user, action, { summary: 'Clean up logs', description: 'Archive old logs' });
	});

	test('shows the HTTP method and URL and sends the edited raw body', async () => {
		const user = userEvent.setup();
		const action = httpAction({ fireAndForget: true });
		previewMutateAsync.mockResolvedValue({ type: 'http', method: 'POST', url: httpUrl, body: 'Disk full' });
		renderDialog(action);

		expect(await screen.findByText(`POST ${httpUrl}`)).toBeInTheDocument();
		expect(screen.getByText(/doesn't wait for a response/)).toBeInTheDocument();
		await editField(user, 'Request body', 'Disk full', 'Disk recovered');
		await sendAndExpectOverrides(user, action, { body: 'Disk recovered' });
	});

	test('clears an unresolved editable HTTP field without changing the rest of the request', async () => {
		const user = userEvent.setup();
		const action = httpAction({ bodyFormat: 'json', editableFields: [{ path: '/labels/site' }] });
		previewMutateAsync.mockResolvedValue({
			type: 'http',
			method: 'POST',
			url: httpUrl,
			body: '{"alert":"Disk full","labels":{"site":"{{label.site}}","team":"{{label.team}}"}}',
		});
		renderDialog(action);

		await editField(user, 'labels › site', '', 'west');
		expect(screen.queryByRole('textbox', { name: 'Request body' })).not.toBeInTheDocument();
		await user.click(sendButton());

		expect(runMutateAsync).toHaveBeenCalledTimes(1);
		expect(JSON.parse(runMutateAsync.mock.calls[0][0].overrides.body!)).toEqual({
			alert: 'Disk full',
			labels: { site: 'west', team: '{{label.team}}' },
		});
	});

	test('ignores a preview that resolves after the dialog reopened for another alert', async () => {
		const otherAlert: Alert = { ...sampleAlert, id: 'cpu-1', alertName: 'CPU load' };
		let finishStale: (preview: ActionPreview) => void = () => {};
		previewMutateAsync
			.mockReturnValueOnce(new Promise<ActionPreview>((resolve) => (finishStale = resolve)))
			.mockResolvedValueOnce({ ...slackPreview, message: 'CPU load' });
		const view = render(
			<ActionSendDialog open action={slackAction} alert={sampleAlert} onOpenChange={onOpenChange} />
		);
		view.rerender(
			<ActionSendDialog open={false} action={slackAction} alert={sampleAlert} onOpenChange={onOpenChange} />
		);
		view.rerender(<ActionSendDialog open action={slackAction} alert={otherAlert} onOpenChange={onOpenChange} />);

		const message = await screen.findByRole('textbox', { name: 'Message' });
		await waitFor(() => expect(message).toHaveValue('CPU load'));
		await act(async () => finishStale({ ...slackPreview, message: 'Disk full stale' }));
		expect(message).toHaveValue('CPU load');
	});
});

describe('ActionSendDialog: dialog states', () => {
	test('disables Send and shows the loading indicator until the preview is ready', async () => {
		let finishPreview: (preview: ActionPreview) => void;
		previewPending = true;
		previewMutateAsync.mockReturnValue(
			new Promise<ActionPreview>((resolve) => {
				finishPreview = resolve;
			})
		);
		renderDialog();

		expect(screen.getByText('Building preview…')).toBeInTheDocument();
		expect(sendButton()).toBeDisabled();
		await act(async () => {
			previewPending = false;
			finishPreview(slackPreview);
		});
		expect(screen.queryByText('Building preview…')).not.toBeInTheDocument();
		expect(sendButton()).toBeEnabled();
	});

	test('does not request a preview or enable Send without an action', () => {
		renderDialog(null);
		expect(previewMutateAsync).not.toHaveBeenCalled();
		expect(sendButton()).toBeDisabled();
	});

	test('does not request a preview while the dialog is closed', () => {
		renderDialog(slackAction, false);
		expect(previewMutateAsync).not.toHaveBeenCalled();
	});

	test('shows a generic message and disables Send on a non-Error preview rejection', async () => {
		previewMutateAsync.mockRejectedValue('boom');
		renderDialog();

		expect(await screen.findByText('Failed to build preview')).toBeInTheDocument();
		expect(sendButton()).toBeDisabled();
	});

	test('shows the preview error and disables Send', async () => {
		previewMutateAsync.mockRejectedValue(new Error('Webhook not configured'));
		renderDialog();

		expect(await screen.findByText('Webhook not configured')).toBeInTheDocument();
		expect(sendButton()).toBeDisabled();
	});

	test('Cancel closes a ready preview without sending', async () => {
		const user = userEvent.setup();
		renderDialog();
		await screen.findByRole('textbox', { name: 'Message' });
		await user.click(screen.getByRole('button', { name: 'Cancel' }));

		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(runMutateAsync).not.toHaveBeenCalled();
	});

	test('disables Send and Cancel while a run is pending', async () => {
		runPending = true;
		renderDialog();
		await screen.findByRole('textbox', { name: 'Message' });

		expect(sendButton()).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
	});

	test.each([
		['a failed result', () => Promise.resolve({ ok: false, message: 'Delivery refused' })],
		['a rejected request', () => Promise.reject(new Error('Delivery refused'))],
	] as const)('shows a destructive toast and keeps the dialog open after %s', async (_scenario, run) => {
		const user = userEvent.setup();
		runMutateAsync.mockImplementationOnce(run);
		renderDialog();
		await editField(user, 'Message', 'Disk full', 'Please investigate');
		await user.click(sendButton());

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Notify on-call failed',
				description: 'Delivery refused',
				variant: 'destructive',
			})
		);
		expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Please investigate');
		expect(onOpenChange).not.toHaveBeenCalled();
	});
});
