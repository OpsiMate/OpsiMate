import { beforeEach, describe, expect, test, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import {
	AlertSeverity,
	AlertStatus,
	type Action,
	type ActionOverrides,
	type ActionPreview,
	type ActionTestResult,
	type Alert,
} from '@OpsiMate/shared';
import { AlertsBulkSendDialog } from '@/components/Alerts/AlertsSelectionBar/AlertsBulkSendDialog';
import { act, render, screen, waitFor } from './test-utils';

interface PreviewInput {
	id: number;
	alert: Alert;
}

interface RunInput extends PreviewInput {
	overrides?: ActionOverrides;
}

const previewMutateAsync = vi.fn<(input: PreviewInput) => Promise<ActionPreview>>();
const runMutateAsync = vi.fn<(input: RunInput) => Promise<ActionTestResult>>();
const toast = vi.fn();
const onOpenChange = vi.fn<(open: boolean) => void>();

vi.mock('@/hooks/queries/actions', () => ({
	usePreviewAction: () => ({ isPending: false, mutateAsync: previewMutateAsync }),
	useRunAction: () => ({ isPending: false, mutateAsync: runMutateAsync }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const timestamp = new Date(0).toISOString();
const makeAlert = (id: string, alertName: string): Alert => ({
	id,
	alertName,
	alertUrl: `https://example.com/alerts/${id}`,
	status: AlertStatus.FIRING,
	severity: AlertSeverity.CRITICAL,
	type: 'Custom',
	tags: {},
	startsAt: timestamp,
	updatedAt: timestamp,
	createdAt: timestamp,
	isSilenced: false,
});

const slackUrl = 'https://hooks.slack.com/services/example';
const slackAction = (overrides: Partial<Action> = {}): Action => ({
	id: 7,
	name: 'Notify on-call',
	type: 'slack',
	config: { webhookUrl: slackUrl, channel: '#ops' },
	labelMatchers: [],
	createdAt: timestamp,
	updatedAt: timestamp,
	...overrides,
});

const slackPreview: ActionPreview = {
	type: 'slack',
	webhookUrl: slackUrl,
	channel: '#ops',
	message: 'Disk full',
};

const renderDialog = (action: Action | null, alerts: Alert[]) =>
	render(<AlertsBulkSendDialog open action={action} alerts={alerts} onOpenChange={onOpenChange} />);

const sendButton = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
	previewMutateAsync.mockReset().mockResolvedValue(slackPreview);
	runMutateAsync.mockReset().mockResolvedValue({ ok: true, message: 'Delivered' });
	toast.mockClear();
	onOpenChange.mockClear();
});

describe('AlertsBulkSendDialog', () => {
	test('previews the first selected alert and sends one run per alert', async () => {
		const user = userEvent.setup();
		const disk = makeAlert('disk-1', 'Disk full');
		const cpu = makeAlert('cpu-1', 'CPU load');
		renderDialog(slackAction(), [disk, cpu]);

		expect(await screen.findByText('Slack · #ops (hooks.slack.com)')).toBeInTheDocument();
		expect(previewMutateAsync).toHaveBeenCalledExactlyOnceWith({ id: 7, alert: disk });
		expect(screen.getByText(/Sends one message per alert to the 2 selected alerts/)).toBeInTheDocument();

		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 2 of 2',
				description: 'Notify on-call sent to 2 alerts.',
				variant: undefined,
			})
		);
		expect(runMutateAsync).toHaveBeenCalledTimes(2);
		expect(runMutateAsync).toHaveBeenNthCalledWith(1, { id: 7, alert: disk, overrides: undefined });
		expect(runMutateAsync).toHaveBeenNthCalledWith(2, { id: 7, alert: cpu, overrides: undefined });
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	test('sends only the fields the sender edited as shared overrides', async () => {
		const user = userEvent.setup();
		renderDialog(slackAction(), [makeAlert('disk-1', 'Disk full'), makeAlert('cpu-1', 'CPU load')]);
		const message = await screen.findByRole('textbox', { name: 'Message' });
		expect(message).toHaveValue('Disk full');
		await user.clear(message);
		await user.type(message, 'Please check disk');

		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		for (const [call] of runMutateAsync.mock.calls) {
			expect(call.overrides).toEqual({ message: 'Please check disk' });
		}
	});

	test('lists the failures in the summary toast and still counts every attempt', async () => {
		const user = userEvent.setup();
		runMutateAsync
			.mockResolvedValueOnce({ ok: true, message: 'Delivered' })
			.mockResolvedValueOnce({ ok: false, message: 'HTTP 500' });
		renderDialog(slackAction(), [makeAlert('disk-1', 'Disk full'), makeAlert('cpu-1', 'CPU load')]);

		await screen.findByText('Slack · #ops (hooks.slack.com)');
		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 1 of 2',
				description: 'CPU load: HTTP 500',
				variant: 'destructive',
			})
		);
		expect(runMutateAsync).toHaveBeenCalledTimes(2);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	test('keeps sending the remaining alerts when the first one fails', async () => {
		const user = userEvent.setup();
		runMutateAsync
			.mockRejectedValueOnce(new Error('connection refused'))
			.mockResolvedValueOnce({ ok: true, message: 'Delivered' });
		renderDialog(slackAction(), [makeAlert('disk-1', 'Disk full'), makeAlert('cpu-1', 'CPU load')]);

		await screen.findByText('Slack · #ops (hooks.slack.com)');
		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 1 of 2',
				description: 'Disk full: connection refused',
				variant: 'destructive',
			})
		);
		expect(runMutateAsync).toHaveBeenCalledTimes(2);
	});

	test('only offers and sends to the selected alerts the action matches', async () => {
		const user = userEvent.setup();
		const disk = makeAlert('disk-1', 'Disk full');
		const action = slackAction({ nameContains: 'Disk' });
		renderDialog(action, [disk, makeAlert('cpu-1', 'CPU load')]);

		expect(
			await screen.findByText(/Sends one message per alert — 1 of the 2 selected alerts match this action/)
		).toBeInTheDocument();
		await user.click(sendButton('Send to 1 alert'));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(1));
		expect(runMutateAsync).toHaveBeenCalledWith({ id: 7, alert: disk, overrides: undefined });
	});

	test('writes an edited HTTP field into the rendered body of each alert', async () => {
		const user = userEvent.setup();
		const httpUrl = 'https://example.com/hook';
		const action: Action = {
			id: 9,
			name: 'Open ticket',
			type: 'http',
			config: {
				url: httpUrl,
				method: 'POST',
				editableFields: [{ path: '/comment', label: 'Comment for the ticket', multiline: true }],
			},
			labelMatchers: [],
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		previewMutateAsync.mockImplementation(async ({ alert }) => ({
			type: 'http',
			method: 'POST',
			url: httpUrl,
			body: JSON.stringify({ alert: alert.alertName, comment: '' }, null, 2),
		}));
		renderDialog(action, [makeAlert('disk-1', 'Disk full'), makeAlert('cpu-1', 'CPU load')]);

		const comment = await screen.findByRole('textbox', { name: /Comment for the ticket/ });
		await user.type(comment, 'Please check');
		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		const bodies = runMutateAsync.mock.calls.map(([call]) => JSON.parse(call.overrides?.body ?? '{}'));
		expect(bodies).toEqual([
			{ alert: 'Disk full', comment: 'Please check' },
			{ alert: 'CPU load', comment: 'Please check' },
		]);
	});

	test('shows progress while the alerts are being sent', async () => {
		const user = userEvent.setup();
		let finishFirst: (result: ActionTestResult) => void = () => {};
		let finishSecond: (result: ActionTestResult) => void = () => {};
		runMutateAsync
			.mockReturnValueOnce(new Promise<ActionTestResult>((resolve) => (finishFirst = resolve)))
			.mockReturnValueOnce(new Promise<ActionTestResult>((resolve) => (finishSecond = resolve)));
		renderDialog(slackAction(), [makeAlert('disk-1', 'Disk full'), makeAlert('cpu-1', 'CPU load')]);
		await screen.findByText('Slack · #ops (hooks.slack.com)');

		await user.click(sendButton('Send to 2 alerts'));
		expect(await screen.findByText('Sending 1 of 2…')).toBeInTheDocument();
		await act(async () => finishFirst({ ok: true, message: 'Delivered' }));
		expect(await screen.findByText('Sending 2 of 2…')).toBeInTheDocument();
		await act(async () => finishSecond({ ok: true, message: 'Delivered' }));

		await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
	});

	test('leaves an untouched structured field to each alert instead of sharing the sample copy', async () => {
		const user = userEvent.setup();
		const httpUrl = 'https://example.com/hook';
		const action: Action = {
			id: 11,
			name: 'Post payload',
			type: 'http',
			config: {
				url: httpUrl,
				method: 'POST',
				editableFields: [
					{ path: '/payload', label: 'Payload', multiline: true },
					{ path: '/comment', label: 'Comment', multiline: true },
				],
			},
			labelMatchers: [],
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		previewMutateAsync.mockImplementation(async ({ alert }) => ({
			type: 'http',
			method: 'POST',
			url: httpUrl,
			body: JSON.stringify({ payload: { site: alert.id === 'disk-1' ? 'east' : 'west' }, comment: '' }, null, 2),
		}));
		renderDialog(action, [makeAlert('disk-1', 'Disk full'), makeAlert('cpu-1', 'CPU load')]);

		const comment = await screen.findByRole('textbox', { name: /Comment/ });
		await user.type(comment, 'Check this');
		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		const bodies = runMutateAsync.mock.calls.map(([call]) => JSON.parse(call.overrides?.body ?? '{}'));
		expect(bodies).toEqual([
			{ payload: { site: 'east' }, comment: 'Check this' },
			{ payload: { site: 'west' }, comment: 'Check this' },
		]);
	});

	test('sends a changed raw body as the shared override when the rendered body is not a JSON object', async () => {
		const user = userEvent.setup();
		const httpUrl = 'https://example.com/hook';
		const action: Action = {
			id: 12,
			name: 'Post payload',
			type: 'http',
			config: {
				url: httpUrl,
				method: 'POST',
				editableFields: [{ path: '/comment', label: 'Comment' }],
			},
			labelMatchers: [],
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		previewMutateAsync.mockResolvedValue({ type: 'http', method: 'POST', url: httpUrl, body: 'null' });
		const disk = makeAlert('disk-1', 'Disk full');
		const cpu = makeAlert('cpu-1', 'CPU load');
		renderDialog(action, [disk, cpu]);

		const rawBody = await screen.findByRole('textbox', { name: 'Request body' });
		expect(rawBody).toHaveValue('null');
		await user.clear(rawBody);
		await user.type(rawBody, '42');
		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		expect(runMutateAsync).toHaveBeenNthCalledWith(1, { id: 12, alert: disk, overrides: { body: '42' } });
		expect(runMutateAsync).toHaveBeenNthCalledWith(2, { id: 12, alert: cpu, overrides: { body: '42' } });
	});

	test('reports an alert whose body cannot take the edited fields and still sends the rest', async () => {
		const user = userEvent.setup();
		const httpUrl = 'https://example.com/hook';
		const action: Action = {
			id: 13,
			name: 'Post payload',
			type: 'http',
			config: {
				url: httpUrl,
				method: 'POST',
				editableFields: [{ path: '/comment', label: 'Comment', multiline: true }],
			},
			labelMatchers: [],
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		previewMutateAsync.mockImplementation(async ({ alert }) => ({
			type: 'http',
			method: 'POST',
			url: httpUrl,
			body:
				alert.id === 'cpu-1'
					? 'CPU load is high'
					: JSON.stringify({ alert: alert.alertName, comment: '' }, null, 2),
		}));
		const disk = makeAlert('disk-1', 'Disk full');
		const cpu = makeAlert('cpu-1', 'CPU load');
		renderDialog(action, [disk, cpu]);

		const comment = await screen.findByRole('textbox', { name: /Comment/ });
		await user.type(comment, 'Please check');
		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(1));
		expect(runMutateAsync.mock.calls[0][0].alert).toBe(disk);
		expect(JSON.parse(runMutateAsync.mock.calls[0][0].overrides?.body ?? '{}')).toEqual({
			alert: 'Disk full',
			comment: 'Please check',
		});
		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 1 of 2',
				description:
					"CPU load: This alert's request body is not a JSON object, so the edited fields can't be applied to it.",
				variant: 'destructive',
			})
		);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	test('reports an alert whose list body would drop the edited field, and still sends the rest', async () => {
		const user = userEvent.setup();
		const httpUrl = 'https://example.com/hook';
		const action: Action = {
			id: 14,
			name: 'Post payload',
			type: 'http',
			config: {
				url: httpUrl,
				method: 'POST',
				editableFields: [{ path: '/comment', label: 'Comment', multiline: true }],
			},
			labelMatchers: [],
			createdAt: timestamp,
			updatedAt: timestamp,
		};
		previewMutateAsync.mockImplementation(async ({ alert }) => ({
			type: 'http',
			method: 'POST',
			url: httpUrl,
			body:
				alert.id === 'cpu-1'
					? JSON.stringify(['CPU load'], null, 2)
					: JSON.stringify({ alert: alert.alertName, comment: '' }, null, 2),
		}));
		const disk = makeAlert('disk-1', 'Disk full');
		const cpu = makeAlert('cpu-1', 'CPU load');
		renderDialog(action, [disk, cpu]);

		const comment = await screen.findByRole('textbox', { name: /Comment/ });
		await user.type(comment, 'Please check');
		await user.click(sendButton('Send to 2 alerts'));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(1));
		expect(runMutateAsync.mock.calls[0][0].alert).toBe(disk);
		expect(JSON.parse(runMutateAsync.mock.calls[0][0].overrides?.body ?? '{}')).toEqual({
			alert: 'Disk full',
			comment: 'Please check',
		});
		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 1 of 2',
				description: 'CPU load: This alert\'s request body cannot take the edited field "/comment".',
				variant: 'destructive',
			})
		);
	});

	test('keeps sending the alerts it started with while the selection changes', async () => {
		const user = userEvent.setup();
		const disk = makeAlert('disk-1', 'Disk full');
		const cpu = makeAlert('cpu-1', 'CPU load');
		const net = makeAlert('net-1', 'Network down');
		let finishFirst: (result: ActionTestResult) => void = () => {};
		runMutateAsync
			.mockReturnValueOnce(new Promise<ActionTestResult>((resolve) => (finishFirst = resolve)))
			.mockResolvedValueOnce({ ok: true, message: 'Delivered' });
		const view = renderDialog(slackAction(), [disk, cpu]);
		await screen.findByText('Slack · #ops (hooks.slack.com)');

		await user.click(sendButton('Send to 2 alerts'));
		expect(await screen.findByText('Sending 1 of 2…')).toBeInTheDocument();

		view.rerender(
			<AlertsBulkSendDialog open action={slackAction()} alerts={[cpu, net]} onOpenChange={onOpenChange} />
		);
		expect(screen.getByText('Sending 1 of 2…')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Sending/ })).toBeDisabled();
		expect(previewMutateAsync).toHaveBeenCalledTimes(1);

		await act(async () => finishFirst({ ok: true, message: 'Delivered' }));
		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		expect(runMutateAsync).toHaveBeenNthCalledWith(2, { id: 7, alert: cpu, overrides: undefined });
		await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
	});

	test('drops a preview that arrives after the dialog closed and reopened for another alert', async () => {
		const disk = makeAlert('disk-1', 'Disk full');
		const cpu = makeAlert('cpu-1', 'CPU load');
		let finishStale: (preview: ActionPreview) => void = () => {};
		previewMutateAsync
			.mockReturnValueOnce(new Promise<ActionPreview>((resolve) => (finishStale = resolve)))
			.mockResolvedValueOnce({ ...slackPreview, message: 'CPU load' });
		const view = renderDialog(slackAction(), [disk]);
		view.rerender(
			<AlertsBulkSendDialog open={false} action={slackAction()} alerts={[disk]} onOpenChange={onOpenChange} />
		);
		view.rerender(<AlertsBulkSendDialog open action={slackAction()} alerts={[cpu]} onOpenChange={onOpenChange} />);

		const message = await screen.findByRole('textbox', { name: 'Message' });
		await waitFor(() => expect(message).toHaveValue('CPU load'));
		await act(async () => finishStale({ ...slackPreview, message: 'Disk full stale' }));
		expect(message).toHaveValue('CPU load');
	});

	test('drops a failed preview from a closed session', async () => {
		const disk = makeAlert('disk-1', 'Disk full');
		const cpu = makeAlert('cpu-1', 'CPU load');
		let rejectStale: (error: Error) => void = () => {};
		previewMutateAsync
			.mockReturnValueOnce(
				new Promise<ActionPreview>((_, reject) => {
					rejectStale = reject;
				})
			)
			.mockResolvedValueOnce({ ...slackPreview, message: 'CPU load' });
		const view = renderDialog(slackAction(), [disk]);
		view.rerender(
			<AlertsBulkSendDialog open={false} action={slackAction()} alerts={[disk]} onOpenChange={onOpenChange} />
		);
		view.rerender(<AlertsBulkSendDialog open action={slackAction()} alerts={[cpu]} onOpenChange={onOpenChange} />);

		await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('CPU load'));
		await act(async () => rejectStale(new Error('Failed to build preview')));
		expect(screen.queryByText('Failed to build preview')).not.toBeInTheDocument();
		expect(sendButton('Send to 1 alert')).toBeEnabled();
	});
});
