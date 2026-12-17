import { SessionSettings, describeSessionTtl } from '@/components/Settings/SessionSettings/SessionSettings';
import { useSessionSettings, useUpdateSessionSettings } from '@/hooks/queries/users/useSessionSettings';
import { SessionSettings as SessionSettingsData } from '@OpsiMate/shared';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from './test-utils';

// Settings → Users → Login session: an admin picks how long a login lasts; when the
// deployment pins it (config.yml / AUTH_SESSION_TTL) the page only shows it.

vi.mock('@/hooks/queries/users/useSessionSettings');
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const settings = (overrides: Partial<SessionSettingsData> = {}): SessionSettingsData => ({
	sessionTtl: '7h',
	sessionTtlSeconds: 7 * 3600,
	source: 'default',
	updatedAt: null,
	...overrides,
});

const mutate = vi.fn();

beforeEach(() => {
	mutate.mockReset();
	vi.mocked(useUpdateSessionSettings).mockReturnValue({ mutate, isPending: false } as unknown as ReturnType<
		typeof useUpdateSessionSettings
	>);
});
afterEach(cleanup);

const renderWith = (data: SessionSettingsData) => {
	vi.mocked(useSessionSettings).mockReturnValue({ data, isLoading: false, error: null } as unknown as ReturnType<
		typeof useSessionSettings
	>);
	render(<SessionSettings />);
};

describe('describeSessionTtl', () => {
	test('reads a length aloud', () => {
		expect(describeSessionTtl('7h')).toBe('7 hours');
		expect(describeSessionTtl('1h')).toBe('1 hour');
		expect(describeSessionTtl('45m')).toBe('45 minutes');
		expect(describeSessionTtl('2d')).toBe('2 days');
		expect(describeSessionTtl('3600')).toBe('3600 seconds');
	});
});

describe('SessionSettings', () => {
	test('shows the length in force and saves a new one straight away', () => {
		renderWith(settings());
		const select = screen.getByRole('combobox', { name: 'Login session length' });
		expect(select).toHaveTextContent('7 hours');
		expect(select).toBeEnabled();

		fireEvent.click(select);
		fireEvent.click(screen.getByRole('option', { name: '12 hours' }));
		expect(mutate).toHaveBeenCalledWith({ sessionTtl: '12h' }, expect.anything());
	});

	test('picking the length already in force saves nothing', () => {
		renderWith(settings());
		fireEvent.click(screen.getByRole('combobox', { name: 'Login session length' }));
		fireEvent.click(screen.getByRole('option', { name: '7 hours' }));
		expect(mutate).not.toHaveBeenCalled();
	});

	test('a length that is not a preset is still shown, in order', () => {
		renderWith(settings({ sessionTtl: '45m', sessionTtlSeconds: 45 * 60, source: 'database' }));
		const select = screen.getByRole('combobox', { name: 'Login session length' });
		expect(select).toHaveTextContent('45 minutes');
		fireEvent.click(select);
		const names = screen.getAllByRole('option').map((o) => o.textContent);
		expect(names.slice(0, 3)).toEqual(['45 minutes', '1 hour', '2 hours']);
	});

	test('a value pinned by the deployment is read-only and says where to change it', () => {
		renderWith(settings({ sessionTtl: '12h', sessionTtlSeconds: 12 * 3600, source: 'config' }));
		expect(screen.getByRole('combobox', { name: 'Login session length' })).toBeDisabled();
		expect(screen.getByText(/takes priority over this page/)).toBeInTheDocument();
		expect(screen.getByText('AUTH_SESSION_TTL')).toBeInTheDocument();
	});

	test('the select is frozen while a save is in flight', () => {
		vi.mocked(useUpdateSessionSettings).mockReturnValue({ mutate, isPending: true } as unknown as ReturnType<
			typeof useUpdateSessionSettings
		>);
		renderWith(settings());
		expect(screen.getByRole('combobox', { name: 'Login session length' })).toBeDisabled();
	});
});
