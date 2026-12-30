import { AlertRedState } from '@OpsiMate/shared';
import { afterEach, describe, expect, test } from 'vitest';
import {
	applyRedStateChrome,
	clearRedStateChrome,
	collapseRedState,
	expandRedState,
	isRedStateCollapsed,
	redStateAlertsHref,
	redStateDuration,
	redStateSince,
	RED_STATE_COLLAPSED_UNTIL_KEY,
} from '@/components/RedState/redState.utils';

const state = (count: number): AlertRedState => ({ active: count > 0, count, alerts: [], since: null });

describe('red state helpers', () => {
	afterEach(() => {
		clearRedStateChrome();
		localStorage.removeItem(RED_STATE_COLLAPSED_UNTIL_KEY);
	});

	test('the Open link lands on the alerts page in its emergency view', () => {
		expect(redStateAlertsHref()).toBe('/alerts?view=emergency');
	});

	test('a storage that refuses writes still collapses for this page', () => {
		const setItem = Storage.prototype.setItem;
		Storage.prototype.setItem = () => {
			throw new DOMException('quota', 'QuotaExceededError');
		};
		try {
			const now = Date.parse('2026-12-30T10:00:00Z');
			expect(() => collapseRedState(now)).not.toThrow();
			expect(isRedStateCollapsed(now + 60_000)).toBe(true);
			expandRedState();
			expect(isRedStateCollapsed(now + 60_000)).toBe(false);
		} finally {
			Storage.prototype.setItem = setItem;
		}
	});

	test('collapsing lasts half an hour, expanding ends it', () => {
		const now = Date.parse('2026-12-30T10:00:00Z');
		expect(isRedStateCollapsed(now)).toBe(false);
		collapseRedState(now);
		expect(isRedStateCollapsed(now + 29 * 60_000)).toBe(true);
		expect(isRedStateCollapsed(now + 31 * 60_000)).toBe(false);
		collapseRedState(now);
		expandRedState();
		expect(isRedStateCollapsed(now)).toBe(false);
	});

	test('durations read as minutes, hours or days', () => {
		const now = Date.parse('2026-12-30T10:00:00Z');
		expect(redStateDuration('2026-12-30T09:59:50Z', now)).toBe('just now');
		expect(redStateDuration('2026-12-30T09:48:00Z', now)).toBe('12 minutes');
		expect(redStateDuration('2026-12-30T07:00:00Z', now)).toBe('3 hours');
		expect(redStateDuration('2026-12-27T10:00:00Z', now)).toBe('3 days');
		expect(redStateSince('2026-12-30T09:59:50Z', now)).toBe('started just now');
		expect(redStateSince('2026-12-30T09:48:00Z', now)).toBe('for 12 minutes');
	});

	test('the tab title gets the prefix while active and comes back afterwards', () => {
		document.title = 'OpsiMate';
		const link = document.createElement('link');
		link.rel = 'icon';
		link.href = 'http://localhost/favicon.ico';
		document.head.appendChild(link);

		applyRedStateChrome(state(2));
		expect(document.title).toBe('🔴 EMERGENCY (2) · OpsiMate');
		applyRedStateChrome(state(3));
		// Re-applying never stacks prefixes.
		expect(document.title).toBe('🔴 EMERGENCY (3) · OpsiMate');

		clearRedStateChrome();
		expect(document.title).toBe('OpsiMate');
		expect(link.href).toBe('http://localhost/favicon.ico');
		link.remove();
	});
});
