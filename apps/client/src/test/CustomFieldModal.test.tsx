import { ServiceCustomField } from '@OpsiMate/shared';
import type React from 'react';
import { describe, expect, test, vi } from 'vitest';
import { CustomFieldModal } from '@/components/CustomFieldModal';
import { render, screen } from './test-utils';

// Records the value of every text input as it renders, to catch a previous record's value shown for a frame.
const { renderedValues } = vi.hoisted(() => ({ renderedValues: [] as string[] }));

vi.mock('@/components/ui/input', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/components/ui/input')>();
	const { forwardRef } = await import('react');
	const Input = forwardRef<HTMLInputElement, React.ComponentProps<'input'>>((props, ref) => {
		renderedValues.push(String(props.value));
		return <actual.Input ref={ref} {...props} />;
	});
	return { Input };
});
vi.mock('@/hooks/queries/custom-fields', () => ({
	useCreateCustomField: () => ({ mutateAsync: vi.fn() }),
	useUpdateCustomField: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const environment: ServiceCustomField = { id: 1, name: 'Environment', createdAt: '2026-01-01T00:00:00.000Z' };
const owner: ServiceCustomField = { id: 2, name: 'Owner', createdAt: '2026-01-01T00:00:00.000Z' };

describe('CustomFieldModal', () => {
	test('shows the name of the field being edited from the first render', () => {
		const onOpenChange = vi.fn();
		const { rerender } = render(<CustomFieldModal open onOpenChange={onOpenChange} editingField={environment} />);
		rerender(<CustomFieldModal open={false} onOpenChange={onOpenChange} editingField={environment} />);
		renderedValues.length = 0;

		rerender(<CustomFieldModal open onOpenChange={onOpenChange} editingField={owner} />);

		expect(renderedValues).not.toContain('Environment');
		expect(screen.getByLabelText('Field Name')).toHaveValue('Owner');

		renderedValues.length = 0;
		rerender(<CustomFieldModal open onOpenChange={onOpenChange} editingField={environment} />);

		expect(renderedValues).not.toContain('Owner');
		expect(screen.getByLabelText('Field Name')).toHaveValue('Environment');
	});
});
