import { AdvancedFilterDialog } from '@/components/Alerts/AdvancedFilter';
import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from './test-utils';

// The advanced filter dialog: a rule builder and a text tab over one expression.
// Switching tabs converts; invalid text says where it broke and blocks Apply; Apply
// hands back the canonical text; Clear filter hands back ''.

interface RenderOptions {
	expression?: string;
	tagKeys?: string[];
}

const renderDialog = ({ expression = '', tagKeys = ['service', 'site'] }: RenderOptions = {}) => {
	const onApply = vi.fn();
	const onOpenChange = vi.fn();
	render(
		<AdvancedFilterDialog
			open
			onOpenChange={onOpenChange}
			expression={expression}
			onApply={onApply}
			tagKeys={tagKeys}
		/>
	);
	return { onApply, onOpenChange };
};

// Radix Tabs activate on mousedown, not on click.
const switchTab = (name: string) => {
	fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
};

describe('AdvancedFilterDialog', () => {
	test('starts in the builder with one empty condition and reads as nothing yet', () => {
		renderDialog();
		expect(screen.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
		expect(screen.getByRole('textbox', { name: 'Value' })).toHaveValue('');
		expect(screen.getByText(/nothing yet/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Clear filter' })).toBeDisabled();
		// The empty rule is incomplete, so there is nothing to apply yet.
		expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
	});

	test('an incomplete rule blocks Apply instead of being dropped silently', () => {
		const { onApply } = renderDialog();
		fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: 'a' } });
		fireEvent.click(screen.getByRole('button', { name: 'Condition' }));
		expect(screen.getByRole('alert')).toHaveTextContent('Complete or remove 1 incomplete rule to apply.');
		expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(onApply).not.toHaveBeenCalled();
		fireEvent.click(screen.getAllByRole('button', { name: 'Remove this condition' })[1]);
		expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
	});

	test('a parsed empty value is an incomplete rule: it blocks Apply and the Text tab rather than vanishing', () => {
		const { onApply } = renderDialog({ expression: 'summary = "" AND alertName = "x"' });
		expect(screen.getByRole('alert')).toHaveTextContent('Complete or remove 1 incomplete rule to apply.');
		expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
		expect(screen.getByRole('tab', { name: 'Text' })).toBeDisabled();
		switchTab('Text');
		expect(screen.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(onApply).not.toHaveBeenCalled();
		// Giving the rule a value releases both.
		fireEvent.change(screen.getAllByRole('textbox', { name: 'Value' })[0], { target: { value: 'disk' } });
		expect(screen.getByRole('tab', { name: 'Text' })).toBeEnabled();
		switchTab('Text');
		expect(screen.getByRole('textbox', { name: 'Advanced filter text' })).toHaveValue(
			'summary = "disk" AND alertName = "x"'
		);
	});

	test('removing every rule and switching to Text gives an empty text, not the old expression', () => {
		renderDialog({ expression: 'service = kafka' });
		fireEvent.click(screen.getByRole('button', { name: 'Remove this condition' }));
		switchTab('Text');
		expect(screen.getByRole('textbox', { name: 'Advanced filter text' })).toHaveValue('');
	});

	test('a reopened expression whose only rule has an empty value reaches the Text tab intact', () => {
		renderDialog({ expression: 'summary = ""' });
		expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
		expect(screen.getByRole('tab', { name: 'Text' })).toBeEnabled();
		switchTab('Text');
		expect(screen.getByRole('textbox', { name: 'Advanced filter text' })).toHaveValue('summary = ""');
		expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
	});

	test('a builder value that pushes the expression past the parser caps blocks Apply', () => {
		renderDialog();
		fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: 'x'.repeat(5100) } });
		expect(screen.getByRole('alert')).toHaveTextContent(/longer than 5000 characters/);
		expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
	});

	test('typing a value in the default rule applies "alertName contains"', () => {
		const { onApply, onOpenChange } = renderDialog();
		fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: '1234' } });
		expect(screen.getByText('alertName contains "1234"')).toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(onApply).toHaveBeenCalledWith('alertName contains "1234"');
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	test('an existing expression opens as its rules, negations included', () => {
		renderDialog({ expression: '(service = kafka OR service = redis) AND NOT severity = info' });
		const values = screen
			.getAllByRole('textbox', { name: 'Value' })
			.map((input) => (input as HTMLInputElement).value);
		expect(values).toEqual(['kafka', 'redis', 'info']);
		const nots = screen.getAllByRole('button', { name: 'Negate this condition' });
		expect(nots[2]).toHaveAttribute('aria-pressed', 'true');
		expect(nots[0]).toHaveAttribute('aria-pressed', 'false');
		expect(screen.getByRole('button', { name: 'Clear filter' })).toBeEnabled();
	});

	test('the text tab shows the canonical text and rejects what does not parse', () => {
		const { onApply } = renderDialog({ expression: 'service = kafka' });
		switchTab('Text');
		const textarea = screen.getByRole('textbox', { name: 'Advanced filter text' });
		expect(textarea).toHaveValue('service = "kafka"');

		fireEvent.change(textarea, { target: { value: 'service = kafka AND (' } });
		expect(screen.getByRole('alert')).toHaveTextContent('Expected a field name (at character 22)');
		expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(onApply).not.toHaveBeenCalled();

		fireEvent.change(textarea, { target: { value: 'service = kafka AND site != japan' } });
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
		expect(onApply).toHaveBeenCalledWith('service = kafka AND site != japan');
	});

	test('Format rewrites the text in canonical form', () => {
		renderDialog();
		switchTab('Text');
		const textarea = screen.getByRole('textbox', { name: 'Advanced filter text' });
		fireEvent.change(textarea, { target: { value: 'app=shark && !site=israel' } });
		fireEvent.click(screen.getByRole('button', { name: 'Format' }));
		expect(textarea).toHaveValue('app = "shark" AND NOT site = "israel"');
	});

	test('text that parses but is too long to send once URL-encoded cannot be applied', () => {
		renderDialog();
		switchTab('Text');
		const textarea = screen.getByRole('textbox', { name: 'Advanced filter text' });
		fireEvent.change(textarea, { target: { value: `summary = "${'漢'.repeat(1500)}"` } });
		expect(screen.getByRole('alert')).toHaveTextContent(/too long to send: \d+ bytes once URL-encoded/);
		expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
	});

	test('Format is unavailable when the canonical text would exceed the caps', () => {
		renderDialog();
		switchTab('Text');
		const textarea = screen.getByRole('textbox', { name: 'Advanced filter text' });
		// 199 leaves of 23 characters parse (4577 < 5000) but print past the cap (+8 each).
		const text = Array.from({ length: 199 }, () => 'env=abcdefghijklmnopqr').join('&');
		fireEvent.change(textarea, { target: { value: text } });
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Format' })).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Apply' })).toBeEnabled();
		expect(textarea).toHaveValue(text);
	});

	test('switching back to the builder keeps the edited text, and refuses while it is invalid', () => {
		renderDialog();
		switchTab('Text');
		const textarea = screen.getByRole('textbox', { name: 'Advanced filter text' });
		fireEvent.change(textarea, { target: { value: 'owner = (' } });
		switchTab('Builder');
		expect(screen.getByRole('tab', { name: 'Text' })).toHaveAttribute('aria-selected', 'true');

		fireEvent.change(textarea, { target: { value: 'owner = dana OR owner = sam' } });
		switchTab('Builder');
		expect(screen.getByRole('tab', { name: 'Builder' })).toHaveAttribute('aria-selected', 'true');
		const values = screen
			.getAllByRole('textbox', { name: 'Value' })
			.map((input) => (input as HTMLInputElement).value);
		expect(values).toEqual(['dana', 'sam']);
	});

	test('Clear filter applies the empty expression and closes', () => {
		const { onApply, onOpenChange } = renderDialog({ expression: 'service = kafka' });
		fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
		expect(onApply).toHaveBeenCalledWith('');
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	test('adding and removing conditions updates what it reads as', () => {
		renderDialog();
		fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: 'a' } });
		fireEvent.click(screen.getByRole('button', { name: 'Condition' }));
		const values = screen.getAllByRole('textbox', { name: 'Value' });
		expect(values).toHaveLength(2);
		fireEvent.change(values[1], { target: { value: 'b' } });
		expect(screen.getByText('alertName contains "a" AND alertName contains "b"')).toBeInTheDocument();
		fireEvent.click(screen.getAllByRole('button', { name: 'Remove this condition' })[0]);
		expect(screen.getByText('alertName contains "b"')).toBeInTheDocument();
	});
});
