import userEvent from '@testing-library/user-event';
import { Role } from '@OpsiMate/shared';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EditUserModal } from '@/components/EditUserModal';
import { apiRequest } from '@/lib/api';
import { User } from '@/types';
import { render, screen, waitFor } from './test-utils';

// The dialog used to listen for keys on window: Enter saved even with Cancel focused,
// and Escape ran onClose twice (once from the listener, once from the Dialog). It is a
// form now, so Enter submits through the Save button and Escape is left to the Dialog.

vi.mock('@/lib/api', () => ({ apiRequest: vi.fn() }));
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

const mockedApiRequest = vi.mocked(apiRequest);

const user: User = {
	id: 7,
	username: 'dana',
	email: 'dana@example.com',
	fullName: 'Dana Scully',
	role: Role.Viewer,
	createdAt: '2026-01-01T00:00:00.000Z',
};

const otherUser: User = {
	id: 8,
	username: 'fox',
	email: 'fox@example.com',
	fullName: 'Fox Mulder',
	role: Role.Viewer,
	createdAt: '2026-01-01T00:00:00.000Z',
};

const renderDialog = () => {
	const onClose = vi.fn();
	const onUserUpdated = vi.fn();
	render(<EditUserModal user={user} isOpen onClose={onClose} onUserUpdated={onUserUpdated} />);
	return { onClose, onUserUpdated };
};

beforeEach(() => {
	mockedApiRequest.mockReset().mockResolvedValue({ success: true, data: user });
});

describe('EditUserModal keyboard', () => {
	test('Enter in a text field saves once', async () => {
		const keyboard = userEvent.setup();
		const { onClose } = renderDialog();

		await keyboard.click(screen.getByLabelText('Full Name'));
		await keyboard.keyboard('{Enter}');

		await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
		expect(mockedApiRequest).toHaveBeenCalledTimes(1);
		expect(mockedApiRequest).toHaveBeenCalledWith('/users/7', 'PATCH', {
			fullName: 'Dana Scully',
			username: 'dana',
			email: 'dana@example.com',
		});
	});

	test('Enter on Cancel closes without saving', async () => {
		const keyboard = userEvent.setup();
		const { onClose } = renderDialog();

		screen.getByRole('button', { name: 'Cancel' }).focus();
		await keyboard.keyboard('{Enter}');

		expect(mockedApiRequest).not.toHaveBeenCalled();
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	test('Escape calls onClose exactly once', async () => {
		const keyboard = userEvent.setup();
		const { onClose } = renderDialog();

		await keyboard.click(screen.getByLabelText('Full Name'));
		await keyboard.keyboard('{Escape}');

		expect(onClose).toHaveBeenCalledTimes(1);
		expect(mockedApiRequest).not.toHaveBeenCalled();
	});

	test('Enter does not save while a required field is empty', async () => {
		const keyboard = userEvent.setup();
		const { onClose } = renderDialog();

		await keyboard.clear(screen.getByLabelText('Full Name'));
		await keyboard.click(screen.getByLabelText('Email (optional)'));
		await keyboard.keyboard('{Enter}');

		expect(mockedApiRequest).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});
});

describe('EditUserModal reopening', () => {
	test('shows the user being edited from the first render', () => {
		const onClose = vi.fn();
		const onUserUpdated = vi.fn();
		const { rerender } = render(
			<EditUserModal user={user} isOpen onClose={onClose} onUserUpdated={onUserUpdated} />
		);
		rerender(<EditUserModal user={user} isOpen={false} onClose={onClose} onUserUpdated={onUserUpdated} />);
		renderedValues.length = 0;

		rerender(<EditUserModal user={otherUser} isOpen onClose={onClose} onUserUpdated={onUserUpdated} />);

		expect(renderedValues).not.toContain('Dana Scully');
		expect(screen.getByLabelText('Full Name')).toHaveValue('Fox Mulder');
		expect(screen.getByLabelText('Username')).toHaveValue('fox');

		renderedValues.length = 0;
		rerender(<EditUserModal user={user} isOpen onClose={onClose} onUserUpdated={onUserUpdated} />);

		expect(renderedValues).not.toContain('Fox Mulder');
		expect(screen.getByLabelText('Full Name')).toHaveValue('Dana Scully');
	});

	test('Escape does not close the dialog while a save is in flight', async () => {
		const keyboard = userEvent.setup();
		mockedApiRequest.mockReturnValue(new Promise(() => {}));
		const onClose = vi.fn();
		render(<EditUserModal user={user} isOpen onClose={onClose} onUserUpdated={vi.fn()} />);

		await keyboard.click(screen.getByRole('button', { name: 'Save Changes' }));
		await keyboard.keyboard('{Escape}');

		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
	});
});

describe('EditUserModal request failure', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('a thrown request is logged and the user still sees the message', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const consoleDir = vi.spyOn(console, 'dir').mockImplementation(() => {});
		mockedApiRequest.mockRejectedValue(new Error('boom'));
		const keyboard = userEvent.setup();
		const { onClose } = renderDialog();

		await keyboard.click(screen.getByLabelText('Full Name'));
		await keyboard.keyboard('{Enter}');

		expect(await screen.findByText('Failed to update user')).toBeInTheDocument();
		expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('[EditUserModal] Failed to update user'));
		expect(consoleDir).toHaveBeenCalledWith(
			{ extraArgs: { err: expect.objectContaining({ message: 'boom' }) } },
			expect.anything()
		);
		expect(onClose).not.toHaveBeenCalled();
	});
});
