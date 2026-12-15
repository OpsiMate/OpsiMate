import { SecretMetadata, SecretType } from '@OpsiMate/shared';
import userEvent from '@testing-library/user-event';
import type React from 'react';
import { describe, expect, test, vi } from 'vitest';
import { EditSecretDialog } from '@/components/EditSecretDialog';
import { updateSecretOnServer } from '@/lib/sslKeys';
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
vi.mock('@/lib/sslKeys', () => ({ updateSecretOnServer: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const productionKey: SecretMetadata = { id: 1, name: 'Production key', fileName: 'prod.pem', type: SecretType.SSH };
const stagingConfig: SecretMetadata = {
	id: 2,
	name: 'Staging config',
	fileName: 'staging.yaml',
	type: SecretType.KUBECONFIG,
};

describe('EditSecretDialog', () => {
	test('shows the values of the secret being edited from the first render', () => {
		const onClose = vi.fn();
		const onSuccess = vi.fn();
		const { rerender } = render(
			<EditSecretDialog secret={productionKey} open onClose={onClose} onSuccess={onSuccess} />
		);
		rerender(<EditSecretDialog secret={productionKey} open={false} onClose={onClose} onSuccess={onSuccess} />);
		renderedValues.length = 0;

		rerender(<EditSecretDialog secret={stagingConfig} open onClose={onClose} onSuccess={onSuccess} />);

		expect(renderedValues).not.toContain('Production key');
		expect(screen.getByLabelText('Secret name')).toHaveValue('Staging config');
		expect(screen.getByText('Current file: staging.yaml')).toBeInTheDocument();

		renderedValues.length = 0;
		rerender(<EditSecretDialog secret={productionKey} open onClose={onClose} onSuccess={onSuccess} />);

		expect(renderedValues).not.toContain('Staging config');
		expect(screen.getByLabelText('Secret name')).toHaveValue('Production key');
	});

	test('Escape does not close the dialog while an update is in flight', async () => {
		const keyboard = userEvent.setup();
		vi.mocked(updateSecretOnServer).mockReturnValue(new Promise(() => {}));
		const onClose = vi.fn();
		render(<EditSecretDialog secret={productionKey} open onClose={onClose} onSuccess={vi.fn()} />);

		await keyboard.click(screen.getByRole('button', { name: 'Update Secret' }));
		await keyboard.keyboard('{Escape}');

		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByRole('button', { name: 'Updating...' })).toBeDisabled();
	});
});
