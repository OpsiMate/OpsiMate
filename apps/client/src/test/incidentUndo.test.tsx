import { Toaster } from '@/components/ui/toaster';
import { useIncidentActions } from '@/components/Alerts/hooks/useIncidentActions';
import { INCIDENT_UNDO_DURATION_MS } from '@/components/Alerts/hooks/useIncidentUndoToast';
import { useToast } from '@/hooks/use-toast';
import { Alert, AlertSeverity, AlertStatus, IncidentSummary } from '@OpsiMate/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react';
import { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const createIncidentMock = vi.fn();
const addIncidentAlertsMock = vi.fn();
const undoIncidentActionMock = vi.fn();

vi.mock('@/lib/api', () => ({
	incidentsApi: {
		listIncidents: vi.fn().mockResolvedValue({ success: true, data: [] }),
		createIncident: (payload: unknown) => createIncidentMock(payload),
		addIncidentAlerts: (id: number, alertIds: string[]) => addIncidentAlertsMock(id, alertIds),
		undoIncidentAction: (undoToken: string) => undoIncidentActionMock(undoToken),
		updateIncident: vi.fn(),
		removeIncidentAlerts: vi.fn(),
		deleteIncident: vi.fn(),
	},
}));

vi.mock('@/lib/auth', () => ({
	getCurrentUser: () => ({ id: 7 }),
}));

interface WrapperProps {
	children: ReactNode;
}

const makeAlert = (id: string, incidentId?: number): Alert =>
	({
		id,
		status: AlertStatus.FIRING,
		severity: AlertSeverity.WARNING,
		isSilenced: false,
		startsAt: '2026-11-02T10:00:00.000Z',
		updatedAt: '2026-11-02T10:00:00.000Z',
		incidentId,
	}) as Alert;

const makeIncident = (id: number, name: string, alertIds: string[]): IncidentSummary => ({
	id,
	name,
	description: null,
	createdBy: 7,
	createdAt: '2026-11-02T09:00:00.000Z',
	updatedAt: '2026-11-02T09:00:00.000Z',
	ownerName: 'Test User',
	alertCount: alertIds.length,
	firingCount: alertIds.length,
	silencedCount: 0,
	resolvedCount: 0,
	worstSeverity: AlertSeverity.WARNING,
	earliestStartsAt: '2026-11-02T10:00:00.000Z',
	latestUpdatedAt: '2026-11-02T10:00:00.000Z',
	alertIds,
});

const createTestClient = () =>
	new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});

const clearToasts = () => {
	const { result, unmount } = renderHook(() => useToast());
	act(() => {
		result.current.dismiss();
	});
	act(() => {
		vi.clearAllTimers();
	});
	unmount();
};

describe('incident undo client workflow', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		clearToasts();
	});

	afterEach(() => {
		cleanup();
		clearToasts();
		vi.useRealTimers();
	});

	const setupHook = (selectedAlerts: Alert[]) => {
		const queryClient = createTestClient();
		queryClient.setQueryData(['incidents'], [makeIncident(10, 'Existing Incident', ['existing-1'])]);
		const onSelectAlerts = vi.fn();
		const alertsById = new Map(selectedAlerts.map((a) => [a.id, a]));
		const Wrapper = ({ children }: WrapperProps) => (
			<QueryClientProvider client={queryClient}>
				{children}
				<Toaster />
			</QueryClientProvider>
		);
		const hook = renderHook(() => useIncidentActions({ selectedAlerts, onSelectAlerts, alertsById }), {
			wrapper: Wrapper,
		});
		return { hook, onSelectAlerts };
	};

	test('shows Undo button after dragging alert into incident and executes undo', async () => {
		const alertA = makeAlert('a1');
		addIncidentAlertsMock.mockResolvedValue({
			success: true,
			data: makeIncident(10, 'Existing Incident', ['existing-1', 'a1']),
			undoToken: 'undo-add-token',
		});
		undoIncidentActionMock.mockResolvedValue({
			success: true,
			data: { targetIncidentId: 10, dissolved: false, restoredAlertIds: ['a1'] },
		});

		const { hook } = setupHook([alertA]);

		await act(async () => {
			await hook.result.current.addAlertsToIncident([alertA], 10);
		});

		expect(screen.getByText('Added to incident')).toBeInTheDocument();
		const undoButton = screen.getByRole('button', { name: 'Undo' });
		expect(undoButton).toBeEnabled();

		await act(async () => {
			fireEvent.click(undoButton);
		});

		expect(undoIncidentActionMock).toHaveBeenCalledTimes(1);
		expect(undoIncidentActionMock).toHaveBeenCalledWith('undo-add-token');
		expect(screen.getByText('Action undone')).toBeInTheDocument();
	});

	test('shows Undo button after grouping selected alerts and dissolves incident on undo', async () => {
		const alertA = makeAlert('a1');
		const alertB = makeAlert('a2');
		createIncidentMock.mockResolvedValue({
			success: true,
			data: makeIncident(22, 'New Incident', ['a1', 'a2']),
			undoToken: 'undo-create-token',
		});
		undoIncidentActionMock.mockResolvedValue({
			success: true,
			data: { targetIncidentId: 22, dissolved: true, restoredAlertIds: ['a1', 'a2'] },
		});

		const { hook } = setupHook([alertA, alertB]);

		await act(async () => {
			await hook.result.current.handleDialogSubmit({
				kind: 'create',
				name: 'New Incident',
				description: '',
			});
		});

		expect(screen.getByText('Incident created')).toBeInTheDocument();
		const undoButton = screen.getByRole('button', { name: 'Undo' });

		await act(async () => {
			fireEvent.click(undoButton);
		});

		expect(undoIncidentActionMock).toHaveBeenCalledWith('undo-create-token');
		expect(screen.getByText('Action undone')).toBeInTheDocument();
		expect(screen.getByText('Incident dissolved and alerts restored')).toBeInTheDocument();
	});

	test('expires Undo action after 10 seconds', async () => {
		const alertA = makeAlert('a1');
		addIncidentAlertsMock.mockResolvedValue({
			success: true,
			data: makeIncident(10, 'Existing Incident', ['existing-1', 'a1']),
			undoToken: 'undo-expire-token',
		});

		const { hook } = setupHook([alertA]);

		await act(async () => {
			await hook.result.current.addAlertsToIncident([alertA], 10);
		});

		expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

		act(() => {
			vi.advanceTimersByTime(INCIDENT_UNDO_DURATION_MS);
		});

		expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
		expect(undoIncidentActionMock).not.toHaveBeenCalled();
	});

	test('prevents duplicate undo requests on repeated clicks', async () => {
		const alertA = makeAlert('a1');
		let resolveUndo!: (value: unknown) => void;
		addIncidentAlertsMock.mockResolvedValue({
			success: true,
			data: makeIncident(10, 'Existing Incident', ['existing-1', 'a1']),
			undoToken: 'undo-repeat-token',
		});
		undoIncidentActionMock.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveUndo = resolve;
				})
		);

		const { hook } = setupHook([alertA]);

		await act(async () => {
			await hook.result.current.addAlertsToIncident([alertA], 10);
		});

		const undoButton = screen.getByRole('button', { name: 'Undo' });
		await act(async () => {
			fireEvent.click(undoButton);
			fireEvent.click(undoButton);
		});

		expect(undoIncidentActionMock).toHaveBeenCalledTimes(1);

		await act(async () => {
			resolveUndo({
				success: true,
				data: { targetIncidentId: 10, dissolved: false, restoredAlertIds: ['a1'] },
			});
		});
	});

	test('shows destructive error toast when undo API fails', async () => {
		const alertA = makeAlert('a1');
		addIncidentAlertsMock.mockResolvedValue({
			success: true,
			data: makeIncident(10, 'Existing Incident', ['existing-1', 'a1']),
			undoToken: 'undo-fail-token',
		});
		undoIncidentActionMock.mockResolvedValue({
			success: false,
			error: 'Alerts have already been moved or removed',
		});

		const { hook } = setupHook([alertA]);

		await act(async () => {
			await hook.result.current.addAlertsToIncident([alertA], 10);
		});

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		});

		expect(screen.getByText('Failed to undo')).toBeInTheDocument();
		expect(screen.getByText('Alerts have already been moved or removed')).toBeInTheDocument();
		expect(screen.queryByText('Action undone')).not.toBeInTheDocument();
	});

	test('associates each overlapping mutation with its own undo token when resolving in reverse order', async () => {
		const alertA = makeAlert('a1');
		const alertB = makeAlert('a2');
		let resolveFirst!: (value: unknown) => void;
		let resolveSecond!: (value: unknown) => void;
		addIncidentAlertsMock
			.mockImplementationOnce(() => new Promise((r) => (resolveFirst = r)))
			.mockImplementationOnce(() => new Promise((r) => (resolveSecond = r)));
		undoIncidentActionMock.mockResolvedValue({
			success: true,
			data: { targetIncidentId: 10, dissolved: false, restoredAlertIds: ['a1'] },
		});

		const { hook } = setupHook([alertA, alertB]);

		let p1!: Promise<void>;
		let p2!: Promise<void>;
		await act(async () => {
			p1 = hook.result.current.addAlertsToIncident([alertA], 10);
			p2 = hook.result.current.addAlertsToIncident([alertB], 10);
		});

		// Resolve second request first, then first request second.
		await act(async () => {
			resolveSecond({
				success: true,
				data: makeIncident(10, 'Existing Incident', ['existing-1', 'a2']),
				undoToken: 'token-second',
			});
			await p2;
		});
		await act(async () => {
			resolveFirst({
				success: true,
				data: makeIncident(10, 'Existing Incident', ['existing-1', 'a1', 'a2']),
				undoToken: 'token-first',
			});
			await p1;
		});

		await act(async () => {
			fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		});
		expect(undoIncidentActionMock).toHaveBeenCalledWith('token-first');
	});

	test('replaces active undo toast when another action toast is shown', async () => {
		const alertA = makeAlert('a1');
		addIncidentAlertsMock.mockResolvedValue({
			success: true,
			data: makeIncident(10, 'Existing Incident', ['existing-1', 'a1']),
			undoToken: 'undo-replaced-token',
		});

		const { hook } = setupHook([alertA]);
		const toastHook = renderHook(() => useToast());

		await act(async () => {
			await hook.result.current.addAlertsToIncident([alertA], 10);
		});
		expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();

		act(() => {
			toastHook.result.current.toast({ title: 'Next action', description: 'Replaced' });
		});

		expect(screen.getByText('Next action')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
		toastHook.unmount();
	});
});
