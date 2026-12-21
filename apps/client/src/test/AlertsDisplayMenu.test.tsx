import { AlertsDisplayMenu } from '@/components/Alerts/AlertsDisplayMenu';
import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from './test-utils';

// The toolbar's Display menu: the view toggles that used to be three buttons, plus Fit
// columns. Toggles keep the menu open (people set several at once); Fit closes it.

const renderMenu = (overrides: Partial<Parameters<typeof AlertsDisplayMenu>[0]> = {}) => {
	const props = {
		splitByOwner: false,
		onToggleSplitByOwner: vi.fn(),
		severityColors: false,
		onToggleSeverityColors: vi.fn(),
		expandRows: false,
		onToggleExpandRows: vi.fn(),
		onFitColumns: vi.fn(),
		...overrides,
	};
	render(<AlertsDisplayMenu {...props} />);
	return props;
};

// Radix opens its menu on pointerdown (plus Enter for the keyboard), not on click.
const open = () => {
	const trigger = screen.getByRole('button', { name: /Display options/ });
	fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
	if (!screen.queryByRole('menu')) fireEvent.keyDown(trigger, { key: 'Enter' });
};

describe('AlertsDisplayMenu', () => {
	test('lists the three toggles and Fit columns, with the current state', () => {
		renderMenu({ severityColors: true });
		open();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Split by owner' })).not.toBeChecked();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Severity colors' })).toBeChecked();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Expand rows' })).not.toBeChecked();
		expect(screen.getByRole('menuitem', { name: 'Fit columns to content' })).toBeInTheDocument();
	});

	test('the trigger says how many toggles are on', () => {
		renderMenu({ severityColors: true, expandRows: true });
		expect(screen.getByRole('button', { name: 'Display options, 2 on' })).toHaveTextContent('2');
	});

	test('a toggle calls its handler and keeps the menu open; Fit calls its handler and closes', () => {
		const props = renderMenu();
		open();
		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Expand rows' }));
		expect(props.onToggleExpandRows).toHaveBeenCalledTimes(1);
		expect(screen.getByRole('menu')).toBeInTheDocument();

		fireEvent.click(screen.getByRole('menuitem', { name: 'Fit columns to content' }));
		expect(props.onFitColumns).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole('menu')).not.toBeInTheDocument();
	});

	test('Split by owner is offered only where the parent offers it', () => {
		renderMenu({ splitByOwner: undefined, onToggleSplitByOwner: undefined, expandRows: true });
		expect(screen.getByRole('button', { name: 'Display options, 1 on' })).toBeInTheDocument();
		open();
		expect(screen.queryByRole('menuitemcheckbox', { name: 'Split by owner' })).not.toBeInTheDocument();
		expect(screen.getAllByRole('menuitemcheckbox')).toHaveLength(2);
	});
});
