import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { FilterPanel, FilterPanelConfig } from '@/components/shared/FilterPanel';

// The sidebar's option rows use +/− controls (no checkboxes): row click or "+" includes,
// "−" filters the value OUT (stored under a "!<field>" key), and the two states are
// mutually exclusive per value.

const config: FilterPanelConfig = {
	fields: ['severity'],
	fieldLabels: { severity: 'Severity' },
};

const facets = {
	severity: [
		{ value: 'Critical', count: 3 },
		{ value: 'Info', count: 5 },
	],
};

describe('FilterPanel +/− controls', () => {
	test('the + button includes a value', () => {
		const onFilterChange = vi.fn();
		render(<FilterPanel config={config} facets={facets} filters={{}} onFilterChange={onFilterChange} />);

		fireEvent.click(screen.getByRole('button', { name: 'Filter Critical' }));
		expect(onFilterChange).toHaveBeenCalledWith({ severity: ['Critical'] });
	});

	test('clicking the row body also includes (the old checkbox gesture)', () => {
		const onFilterChange = vi.fn();
		render(<FilterPanel config={config} facets={facets} filters={{}} onFilterChange={onFilterChange} />);

		fireEvent.click(screen.getByTitle('Info'));
		expect(onFilterChange).toHaveBeenCalledWith({ severity: ['Info'] });
	});

	test('the − button excludes a value under the !field key', () => {
		const onFilterChange = vi.fn();
		render(<FilterPanel config={config} facets={facets} filters={{}} onFilterChange={onFilterChange} />);

		fireEvent.click(screen.getByRole('button', { name: 'Filter out Critical' }));
		expect(onFilterChange).toHaveBeenCalledWith({ '!severity': ['Critical'] });
	});

	test('excluding an included value drops the include (mutually exclusive)', () => {
		const onFilterChange = vi.fn();
		render(
			<FilterPanel
				config={config}
				facets={facets}
				filters={{ severity: ['Critical'] }}
				onFilterChange={onFilterChange}
			/>
		);

		fireEvent.click(screen.getByRole('button', { name: 'Filter out Critical' }));
		expect(onFilterChange).toHaveBeenCalledWith({ severity: [], '!severity': ['Critical'] });
	});

	test('including an excluded value drops the exclusion', () => {
		const onFilterChange = vi.fn();
		render(
			<FilterPanel
				config={config}
				facets={facets}
				filters={{ '!severity': ['Critical'] }}
				onFilterChange={onFilterChange}
			/>
		);

		fireEvent.click(screen.getByRole('button', { name: 'Filter Critical' }));
		expect(onFilterChange).toHaveBeenCalledWith({ severity: ['Critical'], '!severity': [] });
	});

	test('an excluded value shows a red ≠ chip that removes the exclusion on click', () => {
		const onFilterChange = vi.fn();
		render(
			<FilterPanel
				config={config}
				facets={facets}
				filters={{ '!severity': ['Critical'] }}
				onFilterChange={onFilterChange}
			/>
		);

		const chip = screen.getByRole('button', { name: 'Remove Severity ≠ Critical' });
		fireEvent.click(chip);
		expect(onFilterChange).toHaveBeenCalledWith({ '!severity': [] });
	});

	test('an excluded value that no longer appears in any facet still renders as an option', () => {
		const onFilterChange = vi.fn();
		render(
			<FilterPanel
				config={config}
				facets={{ severity: [{ value: 'Info', count: 5 }] }}
				filters={{ '!severity': ['Critical'] }}
				onFilterChange={onFilterChange}
			/>
		);

		expect(screen.getByTitle('Critical')).toBeInTheDocument();
	});

	test('a seen value that later disappears from the facets stays listed with count 0', () => {
		// Regression: the seen-value Set created on first render must be the SAME
		// object the tracking effects mutate — if they diverge, a facet that vanishes
		// (e.g. its last alert resolves) silently drops out instead of showing 0.
		const onFilterChange = vi.fn();
		const { rerender } = render(
			<FilterPanel config={config} facets={facets} filters={{}} onFilterChange={onFilterChange} />
		);
		expect(screen.getByTitle('Critical')).toBeInTheDocument();

		rerender(
			<FilterPanel
				config={config}
				facets={{ severity: [{ value: 'Info', count: 5 }] }}
				filters={{}}
				onFilterChange={onFilterChange}
			/>
		);

		const row = screen.getByTitle('Critical').closest('div');
		expect(row).not.toBeNull();
		// Exact match: the count badge must read exactly "0" (a substring check
		// would also accept e.g. "10").
		expect(within(row as HTMLElement).getByText('0')).toBeInTheDocument();
	});
});

// The optional "advanced" slot: a filter the panel hosts but does not own (the alerts
// page's expression). It renders above the sections, counts as one active filter, and
// "Reset all filters" clears it together with the field filters.
describe('FilterPanel advanced slot', () => {
	test('renders the node and counts an active advanced filter', () => {
		render(
			<FilterPanel
				config={config}
				facets={facets}
				filters={{ severity: ['Critical'] }}
				onFilterChange={vi.fn()}
				advanced={{ node: <div>advanced row</div>, active: true, onClear: vi.fn() }}
			/>
		);
		expect(screen.getByText('advanced row')).toBeInTheDocument();
		expect(screen.getByText('2')).toBeInTheDocument();
	});

	test('an inactive advanced filter adds nothing to the count', () => {
		render(
			<FilterPanel
				config={config}
				facets={facets}
				filters={{}}
				onFilterChange={vi.fn()}
				advanced={{ node: <div>advanced row</div>, active: false, onClear: vi.fn() }}
			/>
		);
		expect(screen.queryByTitle('Reset all filters')).not.toBeInTheDocument();
	});

	test('Reset all filters clears the advanced filter too', () => {
		const onFilterChange = vi.fn();
		const onClear = vi.fn();
		render(
			<FilterPanel
				config={config}
				facets={facets}
				filters={{}}
				onFilterChange={onFilterChange}
				advanced={{ node: <div>advanced row</div>, active: true, onClear }}
			/>
		);
		fireEvent.click(screen.getByTitle('Reset all filters'));
		expect(onFilterChange).toHaveBeenCalledWith({});
		expect(onClear).toHaveBeenCalledTimes(1);
	});
});
