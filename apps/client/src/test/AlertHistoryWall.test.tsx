import { AlertHistoryWall } from '@/components/Alerts/AlertDetails/AlertHistoryWall';
import { AlertHistoryQueryState } from '@/components/Alerts/AlertDetails/hooks';
import { AlertHistoryData, AlertHistoryEventType, AlertStatus } from '@OpsiMate/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { render } from './test-utils';

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

const entry = (overrides: Partial<AlertHistoryData>): AlertHistoryData => ({
	date: '2026-11-01T10:00:00Z',
	status: AlertStatus.FIRING,
	eventType: AlertHistoryEventType.STATUS_CHANGED,
	description: 'Alert started firing',
	...overrides,
});

const state = (overrides: Partial<AlertHistoryQueryState>): AlertHistoryQueryState => ({
	data: null,
	isLoading: false,
	isError: false,
	...overrides,
});

describe('AlertHistoryWall', () => {
	test('says it is loading while the query is in flight', () => {
		render(<AlertHistoryWall history={state({ isLoading: true })} />);

		expect(screen.getByText('Loading history...')).toBeInTheDocument();
	});

	test('a failed fetch is reported, not shown as loading forever', () => {
		render(<AlertHistoryWall history={state({ isError: true })} />);

		expect(screen.getByText(/couldn't load history/i)).toBeInTheDocument();
		expect(screen.queryByText('Loading history...')).not.toBeInTheDocument();
	});

	test('an alert with no history shows the empty state and disables export', () => {
		render(<AlertHistoryWall history={state({ data: { alertId: 'a', data: [] } })} />);

		expect(screen.getByText('No alert history available')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /export history/i })).toBeDisabled();
	});

	test('entries render in the timeline with a count badge and the lane filter narrows them', () => {
		const data = [
			entry({}),
			entry({
				date: '2026-11-02T10:00:00Z',
				eventType: AlertHistoryEventType.SILENCED,
				description: 'Alert silenced',
			}),
		];
		render(<AlertHistoryWall history={state({ data: { alertId: 'a', data } })} />);

		expect(screen.getByText('2')).toBeInTheDocument();
		expect(screen.getByText('Alert started firing')).toBeInTheDocument();
		expect(screen.getByText('Alert silenced')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /export history/i })).toBeEnabled();

		fireEvent.click(screen.getByRole('button', { name: 'Status', pressed: false }));

		expect(screen.getByText('Alert started firing')).toBeInTheDocument();
		expect(screen.queryByText('Alert silenced')).not.toBeInTheDocument();
		expect(screen.getByText('1')).toBeInTheDocument();
	});

	test('older entries on the server show a Load older button that asks for the next page', () => {
		const loadMore = vi.fn();
		render(
			<AlertHistoryWall
				history={state({ data: { alertId: 'a', data: [entry({})], total: 500 }, hasMore: true, loadMore })}
			/>
		);

		expect(screen.getByText('1+')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: /load older entries/i }));
		expect(loadMore).toHaveBeenCalledTimes(1);
	});

	test('a failed older page keeps the entries and turns the button into a retry', () => {
		const loadMore = vi.fn();
		render(
			<AlertHistoryWall
				history={state({
					data: { alertId: 'a', data: [entry({})] },
					hasMore: true,
					loadMoreFailed: true,
					loadMore,
				})}
			/>
		);

		expect(screen.getByText('Alert started firing')).toBeInTheDocument();
		expect(screen.queryByText(/couldn't load history/i)).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: /couldn't load older entries\. retry/i }));
		expect(loadMore).toHaveBeenCalledTimes(1);
	});

	test('export stays enabled while older pages may hold entries the lane filter would show', () => {
		// The loaded page has only status flips; the Activity lane hides them all. Older,
		// unloaded pages may still hold user actions, and export walks every page.
		render(<AlertHistoryWall history={state({ data: { alertId: 'a', data: [entry({})] }, hasMore: true })} />);
		fireEvent.click(screen.getByRole('button', { name: 'Activity', pressed: false }));

		expect(screen.getByRole('button', { name: /export history/i })).toBeEnabled();
	});

	test('a partial export is marked partial in the filename and announced', async () => {
		const loadAll = vi.fn().mockResolvedValue({ entries: [entry({})], complete: false });
		Object.assign(URL, { createObjectURL: vi.fn().mockReturnValue('blob:x'), revokeObjectURL: vi.fn() });
		let downloadName = '';
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
			this: HTMLAnchorElement
		) {
			downloadName = this.download;
		});
		render(
			<AlertHistoryWall
				history={state({ data: { alertId: 'a', data: [entry({})], total: 500 }, hasMore: true, loadAll })}
			/>
		);
		const user = userEvent.setup();
		await user.click(screen.getByRole('button', { name: /export history/i }));
		await user.click(await screen.findByText('Export as JSON'));
		await waitFor(() => expect(loadAll).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(click).toHaveBeenCalled());
		expect(downloadName).toContain('-partial');
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Partial history export' }));
		click.mockRestore();
	});

	test('no older entries means no Load older button', () => {
		render(<AlertHistoryWall history={state({ data: { alertId: 'a', data: [entry({})] }, hasMore: false })} />);

		expect(screen.queryByRole('button', { name: /load older entries/i })).not.toBeInTheDocument();
		expect(screen.getByText('1')).toBeInTheDocument();
	});
});
