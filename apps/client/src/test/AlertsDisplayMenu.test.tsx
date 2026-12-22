import { AlertsDisplayMenu } from '@/components/Alerts/AlertsDisplayMenu';
import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from './test-utils';

// The toolbar's Display menu: the view toggles that used to be three buttons. Toggles
// keep the menu open (people set several at once). Fit columns is a frequent one-shot
// action and lives on the toolbar as its own icon, not in here.

const renderMenu = (overrides: Partial<Parameters<typeof AlertsDisplayMenu>[0]> = {}) => {
	const props = {
		splitByOwner: false,
		onToggleSplitByOwner: vi.fn(),
		severityColors: false,
		onToggleSeverityColors: vi.fn(),
		expandRows: false,
		onToggleExpandRows: vi.fn(),
		...overrides,
	};
	render(<AlertsDisplayMenu {...props} />);
	return props;
};

// Radix opens its menu on pointerdown, not on click. No keyboard fallback here: a
// regression that stopped mouse users opening the menu must fail these tests.
const open = () => {
	const trigger = screen.getByRole('button', { name: /Display options/ });
	fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
	expect(screen.getByRole('menu')).toBeInTheDocument();
};

describe('AlertsDisplayMenu', () => {
	test('lists the three toggles with their current state, and nothing else', () => {
		renderMenu({ severityColors: true });
		open();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Split by owner' })).not.toBeChecked();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Severity colors' })).toBeChecked();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Expand rows' })).not.toBeChecked();
		expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
	});

	test('opens from the keyboard too', () => {
		renderMenu();
		fireEvent.keyDown(screen.getByRole('button', { name: /Display options/ }), { key: 'Enter' });
		expect(screen.getByRole('menu')).toBeInTheDocument();
		expect(screen.getAllByRole('menuitemcheckbox')).toHaveLength(3);
	});

	test('the trigger says how many toggles are on', () => {
		renderMenu({ severityColors: true, expandRows: true });
		expect(screen.getByRole('button', { name: 'Display options, 2 on' })).toHaveTextContent('2');
	});

	test('a toggle calls its handler and keeps the menu open for the next one', () => {
		const props = renderMenu();
		open();
		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Expand rows' }));
		expect(props.onToggleExpandRows).toHaveBeenCalledTimes(1);
		expect(screen.getByRole('menu')).toBeInTheDocument();

		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Severity colors' }));
		expect(props.onToggleSeverityColors).toHaveBeenCalledTimes(1);
		expect(screen.getByRole('menu')).toBeInTheDocument();
	});

	test('Split by owner is offered only where the parent offers it', () => {
		renderMenu({ splitByOwner: undefined, onToggleSplitByOwner: undefined, expandRows: true });
		expect(screen.getByRole('button', { name: 'Display options, 1 on' })).toBeInTheDocument();
		open();
		expect(screen.queryByRole('menuitemcheckbox', { name: 'Split by owner' })).not.toBeInTheDocument();
		expect(screen.getAllByRole('menuitemcheckbox')).toHaveLength(2);
	});
});
