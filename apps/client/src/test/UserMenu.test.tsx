import { UserMenu } from '@/components/UserMenu';
import { AUTH_TOKEN_STORAGE_KEY } from '@/lib/auth';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { AllTheProviders } from './TestProviders';

// An unsigned token is enough: the client only decodes the payload.
const tokenFor = (payload: Record<string, unknown>) =>
	['eyJhbGciOiJIUzI1NiJ9', btoa(JSON.stringify(payload)).replace(/=+$/, ''), 'sig'].join('.');

const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
	await user.click(screen.getByRole('button', { name: 'noc.operator account menu' }));
	return screen.findByRole('menu');
};

// The sidebar account menu: theme and log out without leaving the dashboard.
describe('UserMenu', () => {
	beforeEach(() => {
		localStorage.setItem(
			AUTH_TOKEN_STORAGE_KEY,
			tokenFor({ id: 7, username: 'noc.operator', email: 'noc@example.com', role: 'editor', iat: 0, exp: 0 })
		);
		window.location.href = 'http://localhost/';
	});

	afterEach(() => {
		localStorage.clear();
		document.documentElement.removeAttribute('data-theme');
	});

	test('the trigger shows the user initials and username', () => {
		render(
			<AllTheProviders>
				<UserMenu collapsed={false} />
			</AllTheProviders>
		);
		const trigger = screen.getByRole('button', { name: 'noc.operator account menu' });
		expect(trigger).toHaveTextContent('N');
		expect(trigger).toHaveTextContent('noc.operator');
	});

	test('opens with who is signed in, the theme picker, the profile link and log out', async () => {
		const user = userEvent.setup();
		render(
			<AllTheProviders>
				<UserMenu collapsed={false} />
			</AllTheProviders>
		);
		const menu = await openMenu(user);
		expect(menu).toHaveTextContent('noc@example.com');
		expect(menu).toHaveTextContent('editor');
		expect(screen.getByRole('menuitemradio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
		expect(screen.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'false');
		expect(screen.getByRole('menuitemradio', { name: 'System' })).toBeInTheDocument();
		expect(screen.getByRole('menuitem', { name: 'Profile & account' })).toHaveAttribute('href', '/profile');
		expect(screen.getByRole('menuitem', { name: 'Log out' })).toBeInTheDocument();
	});

	test('picking a theme applies it and keeps the menu open', async () => {
		const user = userEvent.setup();
		render(
			<AllTheProviders>
				<UserMenu collapsed={false} />
			</AllTheProviders>
		);
		await openMenu(user);
		await user.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
		// The test ThemeProvider uses next-themes' default attribute (the app passes attribute="class").
		await waitFor(() => expect(document.documentElement).toHaveAttribute('data-theme', 'dark'));
		expect(screen.getByRole('menu')).toBeInTheDocument();
		expect(screen.getByRole('menuitemradio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true');
	});

	test('log out clears the token and goes to the login page', async () => {
		const user = userEvent.setup();
		render(
			<AllTheProviders>
				<UserMenu collapsed={false} />
			</AllTheProviders>
		);
		await openMenu(user);
		await user.click(screen.getByRole('menuitem', { name: 'Log out' }));
		expect(localStorage.getItem(AUTH_TOKEN_STORAGE_KEY)).toBeNull();
		expect(window.location.href).toBe('/login');
	});

	test('collapsed sidebar keeps the initials visible and the name for screen readers only', () => {
		render(
			<AllTheProviders>
				<UserMenu collapsed />
			</AllTheProviders>
		);
		const trigger = screen.getByRole('button', { name: 'noc.operator account menu' });
		expect(trigger).toHaveTextContent('N');
		expect(screen.getByText('noc.operator')).toHaveClass('sr-only');
	});
});
