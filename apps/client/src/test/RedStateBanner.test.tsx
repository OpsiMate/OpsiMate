import { RedStateBanner } from '@/components/RedState';
import { RED_STATE_COLLAPSED_UNTIL_KEY } from '@/components/RedState/redState.utils';
import { AlertRedState } from '@OpsiMate/shared';
import { afterEach, describe, expect, test } from 'vitest';
import { fireEvent, render, screen } from './test-utils';

const state: AlertRedState = {
	active: true,
	count: 3,
	alerts: [
		{ id: 'a', alertName: 'Checkout API down', startsAt: '2026-12-30T09:00:00Z' },
		{ id: 'b', alertName: 'Payments DB fatal', startsAt: '2026-12-30T09:02:00Z' },
	],
	since: '2026-12-30T09:00:00Z',
};

// The band shown while an emergency alert is firing: names, count, a way to the alerts,
// and a collapse (never a dismiss).
describe('RedStateBanner', () => {
	afterEach(() => localStorage.removeItem(RED_STATE_COLLAPSED_UNTIL_KEY));

	test('names the emergency, counts the rest and links to the filtered alerts page', () => {
		render(<RedStateBanner state={state} />);
		const banner = screen.getByRole('alert');
		expect(banner).toHaveTextContent('Emergency · 3 alerts firing');
		expect(banner).toHaveTextContent('Checkout API down · Payments DB fatal · +1 more');
		expect(screen.getByRole('link', { name: 'Open the alerts' })).toHaveAttribute(
			'href',
			'/alerts?expression=severity+%3D+%22emergency%22'
		);
		expect(screen.queryByRole('button', { name: /dismiss|close/i })).not.toBeInTheDocument();
	});

	test('collapses to a strip that still says how many are firing, and expands again', () => {
		render(<RedStateBanner state={state} />);
		fireEvent.click(screen.getByRole('button', { name: 'Collapse the emergency banner for 30 minutes' }));
		const strip = screen.getByRole('alert');
		expect(strip).toHaveTextContent('EMERGENCY · 3 alerts firing');
		expect(strip).not.toHaveTextContent('Checkout API down');
		expect(screen.getByRole('link', { name: 'Open' })).toBeInTheDocument();
		expect(localStorage.getItem(RED_STATE_COLLAPSED_UNTIL_KEY)).not.toBeNull();

		fireEvent.click(screen.getByRole('button', { name: 'Expand the emergency banner' }));
		expect(screen.getByRole('alert')).toHaveTextContent('Checkout API down');
		expect(localStorage.getItem(RED_STATE_COLLAPSED_UNTIL_KEY)).toBeNull();
	});

	test('starts collapsed when a collapse is still in force', () => {
		localStorage.setItem(RED_STATE_COLLAPSED_UNTIL_KEY, new Date(Date.now() + 10 * 60_000).toISOString());
		render(<RedStateBanner state={{ ...state, count: 1, alerts: [state.alerts[0]] }} />);
		expect(screen.getByRole('alert')).toHaveTextContent('EMERGENCY · 1 alert firing');
		expect(screen.getByRole('alert')).not.toHaveTextContent('Checkout API down');
	});
});
