import { describe, expect, it } from 'vitest';
import { distributeWidths } from '@/components/Alerts/AlertsTable/hooks/useContentColumnWidths';

describe('distributeWidths', () => {
	it('gives every column its desired width when everything fits', () => {
		const result = distributeWidths({ a: 200, b: 150 }, { a: 100, b: 100 }, 500);
		expect(result).toEqual({ a: 200, b: 150 });
	});

	it('gives every column its desired width when the fit is exact', () => {
		const result = distributeWidths({ a: 200, b: 150 }, { a: 100, b: 100 }, 350);
		expect(result).toEqual({ a: 200, b: 150 });
	});

	it('shrinks columns proportionally to their slack when space is tight', () => {
		// Overflow 100 over slack 100+50: a gives up 2/3 of the overflow, b 1/3.
		const result = distributeWidths({ a: 200, b: 150 }, { a: 100, b: 100 }, 250);
		expect(result.a + result.b).toBe(250);
		expect(result).toEqual({ a: 133, b: 117 });
	});

	it('clamps every column to its floor when even the floors overflow', () => {
		const result = distributeWidths({ a: 200, b: 150 }, { a: 100, b: 100 }, 150);
		expect(result).toEqual({ a: 100, b: 100 });
	});

	it('keeps floors when available space is negative', () => {
		const result = distributeWidths({ a: 200 }, { a: 100 }, -50);
		expect(result).toEqual({ a: 100 });
	});

	it('never shrinks a column below its floor', () => {
		for (const available of [0, 120, 200, 260, 320, 349]) {
			const result = distributeWidths({ a: 200, b: 150 }, { a: 120, b: 110 }, available);
			expect(result.a).toBeGreaterThanOrEqual(120);
			expect(result.b).toBeGreaterThanOrEqual(110);
		}
	});

	it('shrunk widths sum to exactly the budget, never a pixel over', () => {
		// The case from the field: eleven content columns, a budget the columns overshoot by
		// one pixel when each is rounded on its own. Rounded sums used to come out 1px
		// over the container, which flickered the horizontal scrollbar on Chrome/Windows.
		const desired = { a: 120, b: 131, c: 137, d: 137, e: 211, f: 124, g: 103, h: 149, i: 160, j: 131, k: 136 };
		const floors = Object.fromEntries(Object.keys(desired).map((col) => [col, 83]));
		for (let available = 920; available <= 1538; available += 1) {
			const result = distributeWidths(desired, floors, available);
			const sum = Object.values(result).reduce((s, w) => s + w, 0);
			expect(sum).toBe(available);
			for (const w of Object.values(result)) expect(Number.isInteger(w)).toBe(true);
		}
	});

	it('a fractional container budget is floored so the columns fit inside it', () => {
		const result = distributeWidths({ a: 200, b: 150 }, { a: 100, b: 100 }, 250.7);
		expect(result.a + result.b).toBe(250);
		expect(distributeWidths({ a: 200, b: 150 }, { a: 100, b: 100 }, 349.9)).toEqual({ a: 199, b: 150 });
	});

	it('handles a single column', () => {
		expect(distributeWidths({ a: 300 }, { a: 150 }, 200)).toEqual({ a: 200 });
		expect(distributeWidths({ a: 300 }, { a: 150 }, 400)).toEqual({ a: 300 });
	});
});
