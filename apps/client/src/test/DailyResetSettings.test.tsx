import { DailyResetSettings } from '@/components/Settings/DailyResetSettings';
import { useDailyResetSettings, useUpdateDailyResetSettings } from '@/hooks/queries/alerts/useDailyReset';
import { DailyResetSettings as DailyResetSettingsData } from '@OpsiMate/shared';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from './test-utils';

vi.mock('@/hooks/queries/alerts/useDailyReset');
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const settings = (overrides: Partial<DailyResetSettingsData> = {}): DailyResetSettingsData => ({
	hour: 6,
	silences: { enabled: true, lastClearedAt: null },
	comments: { enabled: false, lastClearedAt: null },
	...overrides,
});

const mutate = vi.fn();

beforeEach(() => {
	mutate.mockReset();
	vi.mocked(useUpdateDailyResetSettings).mockReturnValue({ mutate, isPending: false } as unknown as ReturnType<
		typeof useUpdateDailyResetSettings
	>);
});
afterEach(cleanup);

const renderWith = (data: DailyResetSettingsData) => {
	vi.mocked(useDailyResetSettings).mockReturnValue({ data, isLoading: false, error: null } as unknown as ReturnType<
		typeof useDailyResetSettings
	>);
	render(<DailyResetSettings />);
};

describe('DailyResetSettings', () => {
	test('shows the shared hour and one switch per target', () => {
		renderWith(settings());
		expect(screen.getByText(/Every day at 06:00 \(server time\)\./)).toBeInTheDocument();
		expect(screen.getByRole('switch', { name: 'Clear all silences daily' })).toBeChecked();
		expect(screen.getByRole('switch', { name: 'Delete all comments daily' })).not.toBeChecked();
	});

	test('turning silences off saves straight away, as a partial update', () => {
		renderWith(settings());
		fireEvent.click(screen.getByRole('switch', { name: 'Clear all silences daily' }));
		expect(mutate).toHaveBeenCalledWith({ silences: { enabled: false } }, expect.anything());
	});

	test('turning comment deletion on asks first; Cancel saves nothing', () => {
		renderWith(settings());
		fireEvent.click(screen.getByRole('switch', { name: 'Delete all comments daily' }));
		expect(screen.getByRole('alertdialog', { name: 'Delete every alert comment daily?' })).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(mutate).not.toHaveBeenCalled();
	});

	test('confirming the dialog enables comment deletion', () => {
		renderWith(settings());
		fireEvent.click(screen.getByRole('switch', { name: 'Delete all comments daily' }));
		fireEvent.click(screen.getByRole('button', { name: 'Delete comments daily' }));
		expect(mutate).toHaveBeenCalledWith({ comments: { enabled: true } }, expect.anything());
	});

	test('turning comment deletion off needs no confirmation', () => {
		renderWith(settings({ comments: { enabled: true, lastClearedAt: '2026-12-08T06:00:00.000Z' } }));
		fireEvent.click(screen.getByRole('switch', { name: 'Delete all comments daily' }));
		expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
		expect(mutate).toHaveBeenCalledWith({ comments: { enabled: false } }, expect.anything());
	});

	test('with nothing enabled the time row says so', () => {
		renderWith(settings({ silences: { enabled: false, lastClearedAt: null } }));
		expect(screen.getByText('Nothing is reset yet — turn on a target below.')).toBeInTheDocument();
	});
});
