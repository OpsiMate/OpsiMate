import { AdvancedFilterRow } from '@/components/Alerts/AdvancedFilter';
import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from './test-utils';

// The sidebar row: opens the dialog, and while an expression is set shows a summary
// with the text and offers Clear.

describe('AdvancedFilterRow', () => {
	test('with no expression it is just the entry point', () => {
		render(<AdvancedFilterRow expression="" onExpressionChange={vi.fn()} tagKeys={[]} />);
		expect(screen.getByRole('button', { name: 'Advanced filter' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Clear advanced filter' })).not.toBeInTheDocument();
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
	});

	test('clicking it opens the dialog', () => {
		render(<AdvancedFilterRow expression="" onExpressionChange={vi.fn()} tagKeys={[]} />);
		fireEvent.click(screen.getByRole('button', { name: 'Advanced filter' }));
		expect(screen.getByRole('dialog', { name: 'Advanced filter' })).toBeInTheDocument();
	});

	test('with an expression it shows the summary and clears on X', () => {
		const onExpressionChange = vi.fn();
		render(
			<AdvancedFilterRow
				expression='service = "kafka" AND NOT site = "israel"'
				onExpressionChange={onExpressionChange}
				tagKeys={['service']}
			/>
		);
		expect(screen.getByRole('button', { name: /Edit advanced filter/ })).toHaveTextContent(
			'2 conditions · service = "kafka" AND NOT site = "israel"'
		);
		fireEvent.click(screen.getByRole('button', { name: 'Clear advanced filter' }));
		expect(onExpressionChange).toHaveBeenCalledWith('');
	});
});
