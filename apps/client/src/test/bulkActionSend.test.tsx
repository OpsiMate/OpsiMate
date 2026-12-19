import { ActionSendDialog } from '@/components/Alerts/AlertDetails/AlertActionsSection/ActionSendDialog';
import {
	BulkActionOption,
	BulkSendFailure,
	BulkSendFields,
	applyEditedHttpFields,
	availableActionsForSelection,
	buildSharedActionOverrides,
	canOfferBulkSend,
	extractEditedHttpFields,
	formatBulkSendSummaryToast,
	matchingAlertsForAction,
} from '@/components/Alerts/AlertDetails/AlertActionsSection/bulkActionSend';
import { AlertsSelectionBar } from '@/components/Alerts/AlertsSelectionBar/AlertsSelectionBar';
import { alertsByIdPreferringActive, resolveSelected } from '@/components/Alerts/alertsCsv.utils';
import type { UserInfo } from '@/hooks/queries/users';
import {
	Action,
	ActionOverrides,
	ActionPreview,
	ActionTestResult,
	Alert,
	AlertSeverity,
	AlertStatus,
	HttpActionConfig,
	TeamsActionPreview,
} from '@OpsiMate/shared';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, render, screen, waitFor } from './test-utils';

interface PreviewCallInput {
	id: number;
	alert: Alert;
}

interface RunCallInput {
	id: number;
	alert: Alert;
	overrides: ActionOverrides;
}

interface DeferredResult {
	promise: Promise<ActionTestResult>;
	resolve: (value: ActionTestResult) => void;
	reject: (reason?: unknown) => void;
}

const createDeferred = (): DeferredResult => {
	let resolve!: (value: ActionTestResult) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<ActionTestResult>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

const previewMutateAsync = vi.fn<(input: PreviewCallInput) => Promise<ActionPreview>>();
const runMutateAsync = vi.fn<(input: RunCallInput) => Promise<ActionTestResult>>();
const toast = vi.fn();
const onOpenChange = vi.fn<(open: boolean) => void>();

vi.mock('@/hooks/queries/actions', () => ({
	usePreviewAction: () => ({ mutateAsync: previewMutateAsync, isPending: false }),
	useRunAction: () => ({ mutateAsync: runMutateAsync, isPending: false }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/hooks/queries/users', () => ({
	useUsers: () => ({ data: [] as UserInfo[] }),
}));

const TIMESTAMP = new Date(0).toISOString();

const makeAlert = (id: string, alertName: string, tags: Record<string, string> = {}): Alert => ({
	id,
	alertName,
	alertUrl: `https://example.com/alerts/${id}`,
	status: AlertStatus.FIRING,
	severity: AlertSeverity.CRITICAL,
	type: 'Custom',
	tags,
	startsAt: TIMESTAMP,
	updatedAt: TIMESTAMP,
	createdAt: TIMESTAMP,
	isSilenced: false,
});

interface MakeActionParams {
	id: number;
	name: string;
	type: Action['type'];
	config: Action['config'];
	nameContainsAny?: string[];
}

const makeAction = ({ id, name, type, config, nameContainsAny }: MakeActionParams): Action => ({
	id,
	name,
	type,
	config,
	nameContainsAny,
	labelMatchers: [],
	createdAt: TIMESTAMP,
	updatedAt: TIMESTAMP,
});

const teamsAction = makeAction({
	id: 11,
	name: 'Notify Teams',
	type: 'teams',
	config: { webhookUrl: 'https://outlook.office.com/webhook/abc' },
});

const slackAction = makeAction({
	id: 12,
	name: 'Slack DB',
	type: 'slack',
	config: {
		webhookUrl: 'https://hooks.slack.com/services/abc',
		channel: '#db-ops',
	},
	nameContainsAny: ['Database'],
});

const httpEditableConfig: HttpActionConfig = {
	url: 'https://hooks.example.com/incident',
	method: 'POST',
	editableFields: [{ path: '/comment', label: 'Operator note' }],
};

const httpEditableAction = makeAction({
	id: 13,
	name: 'Trigger webhook',
	type: 'http',
	config: httpEditableConfig,
});

const httpActionWithPaths = (...paths: string[]): Action => ({
	...httpEditableAction,
	config: { ...httpEditableConfig, editableFields: paths.map((path) => ({ path })) },
});

const alertOne = makeAlert('a1', 'Database latency high', { team: 'db' });
const alertTwo = makeAlert('a2', 'Disk usage critical', { team: 'infra' });
const alertThree = makeAlert('a3', 'Pod crash loop', { team: 'infra' });

const teamsPreviewFor = (target: Alert): TeamsActionPreview => ({
	type: 'teams',
	webhookUrl: 'https://outlook.office.com/webhook/abc',
	title: `[${target.severity}] ${target.alertName}`,
	message: `Alert ${target.alertName} is firing`,
});

const noop = () => {};

beforeEach(() => {
	previewMutateAsync.mockReset();
	runMutateAsync.mockReset();
	toast.mockReset();
	onOpenChange.mockReset();
});

describe('bulkActionSend pure helpers', () => {
	test('filters available actions and counts matching alerts per action', () => {
		const options = availableActionsForSelection([teamsAction, slackAction], [alertOne, alertTwo]);
		expect(options).toEqual<BulkActionOption[]>([
			{ action: teamsAction, matchingCount: 2 },
			{ action: slackAction, matchingCount: 1 },
		]);
		expect(matchingAlertsForAction(slackAction, [alertOne, alertTwo])).toEqual([alertOne]);
		expect(availableActionsForSelection([slackAction], [alertTwo])).toEqual([]);
		expect(availableActionsForSelection([teamsAction], [])).toEqual([]);
	});

	test('buildSharedActionOverrides omits untouched fields and keeps edited ones across action types', () => {
		const initial: BulkSendFields = {
			message: 'Alert A',
			title: 'Title A',
			summary: 'Summary A',
			description: 'Desc A',
			body: '{"a":1}',
		};

		expect(buildSharedActionOverrides(teamsPreviewFor(alertOne), initial, initial)).toEqual({});
		expect(
			buildSharedActionOverrides(teamsPreviewFor(alertOne), initial, {
				...initial,
				message: 'Escalating all database alerts',
			})
		).toEqual({ message: 'Escalating all database alerts' });

		const slackPreview: ActionPreview = {
			type: 'slack',
			webhookUrl: 'https://hooks.slack.com/services/abc',
			message: 'Alert A',
		};
		expect(buildSharedActionOverrides(slackPreview, initial, initial)).toEqual({});
		expect(buildSharedActionOverrides(slackPreview, initial, { ...initial, message: 'Custom' })).toEqual({
			message: 'Custom',
		});

		const jiraPreview: ActionPreview = {
			type: 'jira',
			baseUrl: 'https://jira.example.com',
			projectKey: 'OPS',
			issueType: 'Bug',
			summary: 'Summary A',
			description: 'Desc A',
		};
		expect(buildSharedActionOverrides(jiraPreview, initial, { ...initial, description: 'Shared notes' })).toEqual({
			description: 'Shared notes',
		});

		const httpPreview: ActionPreview = {
			type: 'http',
			url: httpEditableConfig.url,
			method: 'POST',
			body: initial.body,
		};
		expect(buildSharedActionOverrides(httpPreview, initial, { ...initial, body: '{"a":2}' })).toEqual({});
	});

	test('extractEditedHttpFields and applyEditedHttpFields patch only edited fields on target alert bodies', () => {
		const initialBody = JSON.stringify({ alert: 'Database latency high', comment: '' }, null, 2);
		const editedBody = JSON.stringify({ alert: 'Database latency high', comment: 'Paged on-call' }, null, 2);

		const edits = extractEditedHttpFields(httpEditableAction, initialBody, editedBody);
		expect(edits).toEqual([{ path: '/comment', value: 'Paged on-call' }]);

		const targetBody = JSON.stringify({ alert: 'Disk usage critical', comment: '' }, null, 2);
		const patched = applyEditedHttpFields(targetBody, edits);
		expect(JSON.parse(patched)).toEqual({
			alert: 'Disk usage critical',
			comment: 'Paged on-call',
		});
	});

	test('preserves per-alert values when an array field is explicitly changed to false', () => {
		const action = {
			...httpEditableAction,
			config: { ...httpEditableConfig, editableFields: [{ path: '/0/notify' }, { path: '/0/team' }] },
		};
		const initial = '[{"team":"db","notify":true}]';
		const edits = extractEditedHttpFields(action, initial, '[{"team":"db","notify":false}]');
		expect(edits).toEqual([{ path: '/0/notify', value: false }]);
		expect(JSON.parse(applyEditedHttpFields('[{"team":"infra","notify":true}]', edits))).toEqual([
			{ team: 'infra', notify: false },
		]);
	});

	test.each([
		['/labels/site', '/labels'],
		['', '/labels/site'],
		['/labels/site', '/labels/site'],
	])('rejects overlapping editable paths "%s" and "%s"', (first, second) => {
		const action = httpActionWithPaths(first, second);
		expect(() => extractEditedHttpFields(action, '{"labels":{"site":"a"}}', '{"labels":{"site":"b"}}')).toThrow(
			/overlap/i
		);
	});

	test('keeps /a independent of /ab and keys containing an escaped slash', () => {
		const action = httpActionWithPaths('/a', '/ab', '/a~1b');
		const edits = extractEditedHttpFields(action, '{"a":1,"ab":2,"a/b":3}', '{"a":4,"ab":2,"a/b":3}');
		expect(JSON.parse(applyEditedHttpFields('{"a":5,"ab":6,"a/b":7}', edits))).toEqual({ a: 4, ab: 6, 'a/b': 7 });
	});

	test('rejects unpatchable HTTP edits but leaves unchanged raw bodies alone', () => {
		const editedBody = '{"comment":"Paged on-call"}';
		const initialBody = '{"comment":""}';
		expect(extractEditedHttpFields(httpEditableAction, 'not-json', 'not-json')).toEqual([]);
		expect(() => extractEditedHttpFields(httpEditableAction, 'not-json', editedBody)).toThrow(/not valid JSON/);
		expect(() => extractEditedHttpFields(httpEditableAction, initialBody, 'not-json')).toThrow(/not valid JSON/);
		expect(() => extractEditedHttpFields(httpEditableAction, 'null', editedBody)).toThrow(/object or array/);
		expect(applyEditedHttpFields('not-json', [])).toBe('not-json');
		expect(() => applyEditedHttpFields('not-json', [{ path: '/comment', value: 'Paged on-call' }])).toThrow(
			/not valid JSON/
		);
	});

	test('canOfferBulkSend hides sends for armed query scopes, playground mode, or empty selections', () => {
		expect(canOfferBulkSend({ isPlayground: false, allMatchingSelected: false, selectedCount: 2 })).toBe(true);
		expect(canOfferBulkSend({ isPlayground: false, allMatchingSelected: true, selectedCount: 2 })).toBe(false);
		expect(canOfferBulkSend({ isPlayground: true, allMatchingSelected: false, selectedCount: 2 })).toBe(false);
		expect(canOfferBulkSend({ isPlayground: false, allMatchingSelected: false, selectedCount: 0 })).toBe(false);
	});

	test('resolving selected alerts against current rows updates action matching and target snapshots', () => {
		const staleSelected = [makeAlert('a2', 'Disk usage critical', { team: 'infra' })];
		expect(availableActionsForSelection([slackAction], staleSelected)).toEqual([]);

		const refreshedRow = makeAlert('a2', 'Database disk usage critical', { team: 'db' });
		const currentById = alertsByIdPreferringActive([refreshedRow], []);
		const resolved = resolveSelected(staleSelected, currentById);

		expect(availableActionsForSelection([slackAction], resolved)).toEqual([
			{ action: slackAction, matchingCount: 1 },
		]);
		expect(matchingAlertsForAction(slackAction, resolved)).toEqual([refreshedRow]);
	});

	test('formatBulkSendSummaryToast formats full success, partial failures, and truncated failure lists', () => {
		expect(
			formatBulkSendSummaryToast('Notify Teams', {
				sent: 12,
				total: 12,
				failures: [],
			})
		).toEqual({
			title: 'Sent 12 of 12',
			description: 'Notify Teams delivered to 12 alerts.',
		});

		const twoFailures: BulkSendFailure[] = [
			{ alertId: 'a2', alertName: 'Disk usage critical', reason: 'HTTP 429' },
			{ alertId: 'a3', alertName: 'Pod crash loop', reason: 'Timed out' },
		];
		expect(
			formatBulkSendSummaryToast('Notify Teams', {
				sent: 1,
				total: 3,
				failures: twoFailures,
			})
		).toEqual({
			title: 'Sent 1 of 3',
			description: 'Notify Teams failed for 2 alerts: Disk usage critical: HTTP 429; Pod crash loop: Timed out',
			variant: 'destructive',
		});

		const sevenFailures: BulkSendFailure[] = Array.from({ length: 7 }, (_, i) => ({
			alertId: `f-${i + 1}`,
			alertName: `Alert ${i + 1}`,
			reason: 'Rejected',
		}));
		const truncated = formatBulkSendSummaryToast('Notify Teams', {
			sent: 0,
			total: 7,
			failures: sevenFailures,
		});
		expect(truncated.title).toBe('Sent 0 of 7');
		expect(truncated.variant).toBe('destructive');
		expect(truncated.description).toContain('(+2 more)');
	});
});

describe('AlertsSelectionBar Send to… dropdown', () => {
	test('hides Send to… when no actions are available', () => {
		render(
			<AlertsSelectionBar
				selectedAlerts={[alertOne, alertTwo]}
				onClearSelection={noop}
				onSilenceAll={noop}
				availableActions={[]}
			/>
		);
		expect(screen.queryByRole('button', { name: /Send to/ })).not.toBeInTheDocument();
	});

	test('lists available actions with partial match counts and invokes onSendToAction', async () => {
		const user = userEvent.setup();
		const onSendToAction = vi.fn<(action: Action) => void>();
		const options: BulkActionOption[] = [
			{ action: teamsAction, matchingCount: 2 },
			{ action: slackAction, matchingCount: 1 },
		];

		render(
			<AlertsSelectionBar
				selectedAlerts={[alertOne, alertTwo]}
				onClearSelection={noop}
				onSilenceAll={noop}
				availableActions={options}
				onSendToAction={onSendToAction}
			/>
		);

		const trigger = screen.getByRole('button', { name: /Send to/ });
		expect(trigger).toBeEnabled();
		await user.click(trigger);

		const teamsItem = await screen.findByRole('menuitem', { name: /Notify Teams/ });
		const slackItem = await screen.findByRole('menuitem', { name: /Slack DB/ });
		expect(slackItem).toHaveTextContent('(1/2)');
		expect(teamsItem).not.toHaveTextContent('(2/2)');

		await user.click(teamsItem);
		expect(onSendToAction).toHaveBeenCalledExactlyOnceWith(teamsAction);
	});

	test('disables Send to… while another bulk action is in flight', () => {
		render(
			<AlertsSelectionBar
				selectedAlerts={[alertOne, alertTwo]}
				onClearSelection={noop}
				onSilenceAll={noop}
				availableActions={[{ action: teamsAction, matchingCount: 2 }]}
				onSendToAction={noop}
				actionsDisabled
			/>
		);
		expect(screen.getByRole('button', { name: /Send to/ })).toBeDisabled();
	});
});

describe('ActionSendDialog bulk send', () => {
	test('sends one message per alert with empty overrides when untouched, shows progress, and closes with summary toast', async () => {
		const user = userEvent.setup();
		previewMutateAsync.mockResolvedValueOnce(teamsPreviewFor(alertOne));
		const firstRun = createDeferred();
		const secondRun = createDeferred();
		runMutateAsync.mockReturnValueOnce(firstRun.promise).mockReturnValueOnce(secondRun.promise);

		render(
			<ActionSendDialog open onOpenChange={onOpenChange} action={teamsAction} alerts={[alertOne, alertTwo]} />
		);

		expect(await screen.findByText(/deliver.*2 separate messages/i)).toBeInTheDocument();
		const sendButton = screen.getByRole('button', { name: 'Send to 2 alerts' });
		await user.click(sendButton);

		// While the first alert is in flight: progress is shown and cancel/send are locked.
		expect(await screen.findByRole('status')).toHaveTextContent('Processed 0 of 2…');
		expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
		expect(runMutateAsync).toHaveBeenCalledTimes(1);
		expect(runMutateAsync).toHaveBeenNthCalledWith(1, {
			id: teamsAction.id,
			alert: alertOne,
			overrides: {},
		});

		await act(async () => {
			firstRun.resolve({ ok: true, message: 'Delivered 1' });
		});

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		expect(runMutateAsync).toHaveBeenNthCalledWith(2, {
			id: teamsAction.id,
			alert: alertTwo,
			overrides: {},
		});
		expect(screen.getByRole('status')).toHaveTextContent('Processed 1 of 2…');

		await act(async () => {
			secondRun.resolve({ ok: true, message: 'Delivered 2' });
		});

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 2 of 2',
				description: 'Notify Teams delivered to 2 alerts.',
			})
		);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	test('applies only edited shared fields across all alerts while preserving per-alert templates for untouched fields', async () => {
		const user = userEvent.setup();
		previewMutateAsync.mockResolvedValueOnce(teamsPreviewFor(alertOne));
		runMutateAsync.mockResolvedValue({ ok: true, message: 'Sent' });

		render(
			<ActionSendDialog open onOpenChange={onOpenChange} action={teamsAction} alerts={[alertOne, alertTwo]} />
		);

		const messageInput = await screen.findByRole('textbox', { name: 'Message' });
		await user.clear(messageInput);
		await user.type(messageInput, 'Shared incident update');
		await user.click(screen.getByRole('button', { name: 'Send to 2 alerts' }));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		expect(runMutateAsync).toHaveBeenNthCalledWith(1, {
			id: teamsAction.id,
			alert: alertOne,
			overrides: { message: 'Shared incident update' },
		});
		expect(runMutateAsync).toHaveBeenNthCalledWith(2, {
			id: teamsAction.id,
			alert: alertTwo,
			overrides: { message: 'Shared incident update' },
		});
	});

	test.each([
		{
			scenario: 'the primary preview is not valid JSON',
			action: httpEditableAction,
			body: 'Database latency high (db)',
			edited: 'Database latency high (db) - checked',
			reason: /not valid JSON/i,
		},
		{
			scenario: 'no editable fields are configured',
			action: { ...httpEditableAction, config: { url: httpEditableConfig.url, method: 'POST' as const } },
			body: '{"team":"db","comment":""}',
			edited: '{"team":"db","comment":"checked"}',
			reason: /no editable fields/i,
		},
	])(
		'blocks a bulk body edit when $scenario but allows the original template',
		async ({ action, body, edited, reason }) => {
			const user = userEvent.setup();
			previewMutateAsync.mockResolvedValueOnce({
				type: 'http',
				url: httpEditableConfig.url,
				method: 'POST',
				body,
			});
			runMutateAsync.mockResolvedValue({ ok: true, message: '200 OK' });
			render(<ActionSendDialog open onOpenChange={onOpenChange} action={action} alerts={[alertOne, alertTwo]} />);

			const input = await screen.findByRole('textbox', { name: 'Request body' });
			const send = screen.getByRole('button', { name: 'Send to 2 alerts' });
			await user.clear(input);
			await user.paste(edited);
			await user.click(send);

			expect(runMutateAsync).not.toHaveBeenCalled();
			expect(onOpenChange).not.toHaveBeenCalled();
			expect(toast).toHaveBeenCalledWith(
				expect.objectContaining({ variant: 'destructive', description: expect.stringMatching(reason) })
			);

			await user.clear(input);
			await user.paste(body);
			await user.click(send);
			await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
			expect(runMutateAsync.mock.calls.map(([call]) => call.overrides)).toEqual([{}, {}]);
			expect(previewMutateAsync).toHaveBeenCalledTimes(1);
		}
	);

	test('blocks a child edit before copying the primary team through /labels but allows an untouched bulk send', async () => {
		const user = userEvent.setup();
		const action = httpActionWithPaths('/labels', '/labels/site');
		previewMutateAsync.mockImplementation(async ({ alert }) => ({
			type: 'http',
			url: httpEditableConfig.url,
			method: 'POST',
			body: JSON.stringify({ labels: { team: alert.tags.team, site: 'east' } }, null, 2),
		}));
		runMutateAsync.mockResolvedValue({ ok: true, message: '200 OK' });
		render(<ActionSendDialog open onOpenChange={onOpenChange} action={action} alerts={[alertOne, alertTwo]} />);

		const site = await screen.findByRole('textbox', { name: /site/ });
		const send = screen.getByRole('button', { name: 'Send to 2 alerts' });
		await user.type(site, '1');
		await user.click(send);
		expect(runMutateAsync).not.toHaveBeenCalled();
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({ variant: 'destructive', description: expect.stringMatching(/overlap/i) })
		);

		await user.type(site, '{Backspace}');
		await user.click(send);
		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		expect(runMutateAsync.mock.calls.map(([call]) => call.overrides)).toEqual([{}, {}]);
		expect(previewMutateAsync).toHaveBeenCalledTimes(1);
	});

	test('allows a single alert to edit a child even when its parent is editable', async () => {
		const user = userEvent.setup();
		const action = httpActionWithPaths('/labels', '/labels/site');
		previewMutateAsync.mockResolvedValueOnce({
			type: 'http',
			url: httpEditableConfig.url,
			method: 'POST',
			body: '{"labels":{"team":"db","site":"east"}}',
		});
		runMutateAsync.mockResolvedValue({ ok: true, message: '200 OK' });
		render(<ActionSendDialog open onOpenChange={onOpenChange} action={action} alert={alertOne} />);

		await user.type(await screen.findByRole('textbox', { name: /site/ }), '1');
		await user.click(screen.getByRole('button', { name: 'Send' }));
		expect(runMutateAsync).toHaveBeenCalledExactlyOnceWith({
			id: action.id,
			alert: alertOne,
			overrides: { body: JSON.stringify({ labels: { team: 'db', site: 'east1' } }, null, 2) },
		});
	});

	test('allows raw edits to a non-JSON HTTP preview for a single selected alert', async () => {
		const user = userEvent.setup();
		previewMutateAsync.mockResolvedValueOnce({
			type: 'http',
			url: httpEditableConfig.url,
			method: 'POST',
			body: 'Database latency high',
		});
		runMutateAsync.mockResolvedValue({ ok: true, message: '200 OK' });
		render(<ActionSendDialog open onOpenChange={onOpenChange} action={httpEditableAction} alerts={[alertOne]} />);

		await user.type(await screen.findByRole('textbox', { name: 'Request body' }), ' - checked');
		await user.click(screen.getByRole('button', { name: 'Send' }));
		expect(runMutateAsync).toHaveBeenCalledExactlyOnceWith({
			id: httpEditableAction.id,
			alert: alertOne,
			overrides: { body: 'Database latency high - checked' },
		});
	});

	test('patches only /comment and preserves the unresolved /ticket on both raw HTTP previews', async () => {
		const user = userEvent.setup();
		const action = {
			...httpEditableAction,
			config: {
				...httpEditableConfig,
				editableFields: [{ path: '/comment', label: 'Operator note' }, { path: '/ticket' }],
			},
		};
		previewMutateAsync.mockImplementation(async ({ alert }) => ({
			type: 'http',
			url: httpEditableConfig.url,
			method: 'POST',
			body: JSON.stringify({ alert: alert.alertName, comment: '{{label.comment}}', ticket: '{{label.ticket}}' }),
		}));
		runMutateAsync.mockResolvedValue({ ok: true, message: '200 OK' });

		render(<ActionSendDialog open onOpenChange={onOpenChange} action={action} alerts={[alertOne, alertTwo]} />);

		const noteInput = await screen.findByRole('textbox', { name: /Operator note/ });
		expect(noteInput).toHaveValue('');
		expect(screen.getByRole('textbox', { name: 'ticket' })).toHaveValue('');
		expect(
			screen.getByText(/Unedited HTTP placeholders resolve on the server for each alert/i)
		).toBeInTheDocument();
		await user.type(noteInput, 'Checked by NOC');
		await user.click(screen.getByRole('button', { name: 'Send to 2 alerts' }));

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		expect(previewMutateAsync.mock.calls.map(([call]) => call.alert)).toEqual([alertOne, alertTwo]);
		expect(runMutateAsync.mock.calls.map(([call]) => JSON.parse(call.overrides.body ?? '{}'))).toEqual([
			{ alert: alertOne.alertName, comment: 'Checked by NOC', ticket: '{{label.ticket}}' },
			{ alert: alertTwo.alertName, comment: 'Checked by NOC', ticket: '{{label.ticket}}' },
		]);
	});

	test('reports a failed HTTP patch instead of sending an unedited body when target preview is invalid JSON', async () => {
		const user = userEvent.setup();
		previewMutateAsync
			.mockResolvedValueOnce({
				type: 'http',
				url: httpEditableConfig.url,
				method: 'POST',
				body: JSON.stringify({ alert: alertOne.alertName, comment: '{{label.comment}}' }, null, 2),
			})
			.mockResolvedValueOnce({
				type: 'http',
				url: httpEditableConfig.url,
				method: 'POST',
				body: '{"alert": "Bad "quote"", "comment": ""}',
			});
		runMutateAsync.mockResolvedValue({ ok: true, message: '200 OK' });

		render(
			<ActionSendDialog
				open
				onOpenChange={onOpenChange}
				action={httpEditableAction}
				alerts={[alertOne, alertTwo]}
			/>
		);

		const noteInput = await screen.findByRole('textbox', { name: /Operator note/ });
		await user.type(noteInput, 'Checked by NOC');
		await user.click(screen.getByRole('button', { name: 'Send to 2 alerts' }));

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 1 of 2',
				description:
					'Trigger webhook failed for 1 alert: Disk usage critical: Could not apply edited fields because rendered HTTP body is not valid JSON',
				variant: 'destructive',
			})
		);
		expect(runMutateAsync).toHaveBeenCalledTimes(1);
		expect(runMutateAsync).toHaveBeenCalledWith({
			id: httpEditableAction.id,
			alert: alertOne,
			overrides: { body: JSON.stringify({ alert: 'Database latency high', comment: 'Checked by NOC' }, null, 2) },
		});
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
	});

	test('retries only the affected alert when its preview is unexpectedly non-HTTP', async () => {
		const user = userEvent.setup();
		const preview: ActionPreview = {
			type: 'http',
			url: httpEditableConfig.url,
			method: 'POST',
			body: '{"team":"db","comment":""}',
		};
		previewMutateAsync
			.mockResolvedValueOnce(preview)
			.mockResolvedValueOnce(teamsPreviewFor(alertTwo))
			.mockResolvedValueOnce({ ...preview, body: '{"team":"infra","comment":""}' });
		runMutateAsync.mockResolvedValue({ ok: true, message: '200 OK' });
		render(
			<ActionSendDialog
				open
				onOpenChange={onOpenChange}
				action={httpEditableAction}
				alerts={[alertOne, alertTwo]}
			/>
		);

		await user.type(await screen.findByRole('textbox', { name: /Operator note/ }), 'Checked');
		await user.click(screen.getByRole('button', { name: 'Send to 2 alerts' }));
		const retry = await screen.findByRole('button', { name: 'Retry 1 failed alert' });
		expect(runMutateAsync).toHaveBeenCalledTimes(1);
		expect(runMutateAsync.mock.calls[0][0].alert).toEqual(alertOne);
		await user.click(retry);
		expect(runMutateAsync).toHaveBeenCalledTimes(2);
		const retried = runMutateAsync.mock.calls[1][0];
		expect(retried.alert).toEqual(alertTwo);
		expect(JSON.parse(retried.overrides.body ?? '{}')).toEqual({ team: 'infra', comment: 'Checked' });
	});

	test('labels progress as Processed even when the first attempt fails', async () => {
		const user = userEvent.setup();
		previewMutateAsync.mockResolvedValueOnce(teamsPreviewFor(alertOne));
		const firstRun = createDeferred();
		const secondRun = createDeferred();
		runMutateAsync.mockReturnValueOnce(firstRun.promise).mockReturnValueOnce(secondRun.promise);

		render(
			<ActionSendDialog open onOpenChange={onOpenChange} action={teamsAction} alerts={[alertOne, alertTwo]} />
		);

		await user.click(await screen.findByRole('button', { name: 'Send to 2 alerts' }));
		await act(async () => {
			firstRun.resolve({ ok: false, message: 'HTTP 500' });
		});

		await waitFor(() => expect(runMutateAsync).toHaveBeenCalledTimes(2));
		expect(screen.getByRole('status')).toHaveTextContent('Processed 1 of 2…');
		expect(screen.getByRole('status')).not.toHaveTextContent('Sent 1 of 2…');

		await act(async () => {
			secondRun.resolve({ ok: true, message: 'Delivered' });
		});

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 1 of 2',
				description: 'Notify Teams failed for 1 alert: Database latency high: HTTP 500',
				variant: 'destructive',
			})
		);
	});

	test('continues on failures, lists failed alerts inline, and skips already-delivered targets on retry', async () => {
		const user = userEvent.setup();
		previewMutateAsync.mockResolvedValueOnce(teamsPreviewFor(alertOne));
		runMutateAsync
			.mockResolvedValueOnce({ ok: true, message: 'Sent' })
			.mockResolvedValueOnce({ ok: false, message: 'Rate limited (429)' })
			.mockRejectedValueOnce(new Error('Network offline'))
			.mockResolvedValueOnce({ ok: true, message: 'Sent on retry' })
			.mockResolvedValueOnce({ ok: true, message: 'Sent on retry' });

		render(
			<ActionSendDialog
				open
				onOpenChange={onOpenChange}
				action={teamsAction}
				alerts={[alertOne, alertTwo, alertThree]}
			/>
		);

		await user.click(await screen.findByRole('button', { name: 'Send to 3 alerts' }));

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: 'Sent 1 of 3',
				description:
					'Notify Teams failed for 2 alerts: Disk usage critical: Rate limited (429); Pod crash loop: Network offline',
				variant: 'destructive',
			})
		);
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
		expect(screen.getByText(/Failed to send 2 of 3 alerts/)).toBeInTheDocument();
		expect(screen.getByText(/Rate limited \(429\)/)).toBeInTheDocument();
		expect(screen.getByText(/Network offline/)).toBeInTheDocument();

		// Retry only sends the two failed alerts and never duplicates alertOne.
		await user.click(screen.getByRole('button', { name: 'Retry 2 failed alerts' }));

		await waitFor(() =>
			expect(toast).toHaveBeenLastCalledWith({
				title: 'Sent 3 of 3',
				description: 'Notify Teams delivered to 3 alerts.',
			})
		);
		expect(runMutateAsync).toHaveBeenCalledTimes(5);
		expect(runMutateAsync.mock.calls.slice(3).map((call) => call[0].alert.id)).toEqual(['a2', 'a3']);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});
});
