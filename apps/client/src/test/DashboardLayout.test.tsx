import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DashboardLayout } from '@/components/DashboardLayout';
import { fireEvent, render, screen } from './test-utils';

// Stands in for the alerts page: local state that must survive a full-screen toggle.
const Draft = () => {
	const [text, setText] = useState('');
	return <input aria-label="Draft" value={text} onChange={(e) => setText(e.target.value)} />;
};

let originalSidebarCollapsed: string | null;

beforeEach(() => {
	originalSidebarCollapsed = localStorage.getItem('sidebarCollapsed');
	vi.stubGlobal('innerWidth', 1280);
	localStorage.removeItem('sidebarCollapsed');
});

afterEach(() => {
	vi.unstubAllGlobals();
	if (originalSidebarCollapsed === null) {
		localStorage.removeItem('sidebarCollapsed');
	} else {
		localStorage.setItem('sidebarCollapsed', originalSidebarCollapsed);
	}
});

describe('DashboardLayout full screen', () => {
	test('renders only the page content: no sidebar, no sidebar toggle', () => {
		render(
			<DashboardLayout fullScreen>
				<div data-testid="page">table</div>
			</DashboardLayout>
		);
		expect(screen.getByTestId('page')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /sidebar/i })).not.toBeInTheDocument();
		expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
		expect(screen.queryByText('OpsiMate')).not.toBeInTheDocument();
	});

	test('toggling keeps the page content mounted, so its state survives', () => {
		const { rerender } = render(
			<DashboardLayout>
				<Draft />
			</DashboardLayout>
		);
		fireEvent.change(screen.getByLabelText('Draft'), { target: { value: 'half-written comment' } });

		rerender(
			<DashboardLayout fullScreen>
				<Draft />
			</DashboardLayout>
		);
		expect(screen.getByLabelText('Draft')).toHaveValue('half-written comment');
		expect(screen.queryByRole('button', { name: /sidebar/i })).not.toBeInTheDocument();

		rerender(
			<DashboardLayout>
				<Draft />
			</DashboardLayout>
		);
		expect(screen.getByLabelText('Draft')).toHaveValue('half-written comment');
		expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
	});
});

describe('DashboardLayout sidebar preference', () => {
	test.each(['not json', 'false', null, '"yes"'])(
		'renders expanded without throwing when the saved preference is %s',
		(savedPreference) => {
			if (savedPreference !== null) {
				localStorage.setItem('sidebarCollapsed', savedPreference);
			}

			expect(() =>
				render(
					<DashboardLayout>
						<div />
					</DashboardLayout>
				)
			).not.toThrow();

			expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
		}
	);

	test('restores a saved collapsed preference', () => {
		localStorage.setItem('sidebarCollapsed', 'true');

		render(
			<DashboardLayout>
				<div />
			</DashboardLayout>
		);

		expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
	});

	test('updates the toggle label and persists the preference in both directions', () => {
		render(
			<DashboardLayout>
				<div />
			</DashboardLayout>
		);

		fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
		expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
		expect(localStorage.getItem('sidebarCollapsed')).toBe('true');

		fireEvent.click(screen.getByRole('button', { name: 'Expand sidebar' }));
		expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
		expect(localStorage.getItem('sidebarCollapsed')).toBe('false');
	});
});
