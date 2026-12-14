import { ColumnSettingsDropdown } from '@/components/Alerts/AlertsTable/ColumnSettingsDropdown';
import { SortableHeader } from '@/components/Alerts/AlertsTable/SortableHeader';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from './test-utils';

afterEach(cleanup);

describe('Fit columns to content — entry points', () => {
	test('the column settings menu offers Fit, and Reset only while a manual width exists', () => {
		const onFit = vi.fn();
		const onReset = vi.fn();
		render(
			<ColumnSettingsDropdown
				visibleColumns={['alertName']}
				onColumnToggle={() => undefined}
				columnLabels={{ alertName: 'Alert Name' }}
				onFitColumnWidths={onFit}
				onResetColumnWidths={onReset}
				hasCustomColumnWidths={false}
			/>
		);
		// Radix opens its menu on pointerdown (plus Enter for the keyboard), not on click.
		const trigger = screen.getByRole('button', { name: 'Toggle columns' });
		fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
		if (!screen.queryByRole('menu')) fireEvent.keyDown(trigger, { key: 'Enter' });
		expect(screen.queryByText('Reset column widths')).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole('menuitem', { name: 'Fit columns to content' }));
		expect(onFit).toHaveBeenCalledTimes(1);
	});

	test('double-click on a resize handle fits that column; Backspace still resets it', () => {
		const onFit = vi.fn();
		const onReset = vi.fn();
		render(
			<table>
				<thead>
					<tr>
						<SortableHeader
							column="alertName"
							label="Alert Name"
							sortField="startsAt"
							sortDirection="desc"
							onSort={() => undefined}
							onResizeStart={() => undefined}
							onResizeReset={onReset}
							onResizeFit={onFit}
						/>
					</tr>
				</thead>
			</table>
		);
		const handle = screen.getByRole('separator', { name: 'Resize Alert Name column' });
		fireEvent.doubleClick(handle);
		expect(onFit).toHaveBeenCalledWith('alertName');
		expect(onReset).not.toHaveBeenCalled();
		fireEvent.keyDown(handle, { key: 'Enter' });
		expect(onFit).toHaveBeenCalledTimes(2);
		fireEvent.keyDown(handle, { key: 'Backspace' });
		expect(onReset).toHaveBeenCalledWith('alertName');
	});

	test('without a fit handler, double-click keeps resetting (old behaviour)', () => {
		const onReset = vi.fn();
		render(
			<table>
				<thead>
					<tr>
						<SortableHeader
							column="owner"
							label="Owner"
							sortField="startsAt"
							sortDirection="desc"
							onSort={() => undefined}
							onResizeStart={() => undefined}
							onResizeReset={onReset}
						/>
					</tr>
				</thead>
			</table>
		);
		fireEvent.doubleClick(screen.getByRole('separator', { name: 'Resize Owner column' }));
		expect(onReset).toHaveBeenCalledWith('owner');
	});
});
