import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { FilterSidebar } from '@/components/shared/FilterSidebar';

const STORAGE_KEY = 'opsimate-alerts-filter-sidebar-width';

const widthOf = (container: HTMLElement) => (container.firstChild as HTMLElement).style.width;

beforeEach(() => {
	localStorage.clear();
	document.body.style.userSelect = '';
	document.body.style.cursor = '';
});

afterEach(() => {
	// Release a drag left active by a failed assertion so it cannot leak into the next test.
	fireEvent(window, new MouseEvent('pointerup'));
	localStorage.clear();
	document.body.style.userSelect = '';
	document.body.style.cursor = '';
});

describe('FilterSidebar', () => {
	test('replaces the collapse toggle with an accessible resize handle', () => {
		const { container } = render(
			<FilterSidebar>
				<span>Filter fields</span>
			</FilterSidebar>
		);

		expect(screen.getByText('Filter fields')).toBeDefined();
		expect(screen.queryByRole('button', { name: /filters/i })).toBeNull();
		const handle = screen.getByRole('separator', { name: 'Resize filter sidebar' });
		expect(handle.getAttribute('aria-orientation')).toBe('vertical');
		expect(handle.getAttribute('tabindex')).toBe('0');
		expect(handle.getAttribute('aria-valuenow')).toBe('192');
		expect(handle.getAttribute('aria-valuemin')).toBe('192');
		expect(handle.getAttribute('aria-valuemax')).toBe('480');
		expect(widthOf(container)).toBe('192px');
	});

	test('restores a saved width', () => {
		localStorage.setItem(STORAGE_KEY, '300');
		const { container } = render(
			<FilterSidebar>
				<span>Filter fields</span>
			</FilterSidebar>
		);
		expect(widthOf(container)).toBe('300px');
	});

	test('dragging the right edge widens and narrows the sidebar within bounds', () => {
		const { container } = render(
			<FilterSidebar>
				<span>Filter fields</span>
			</FilterSidebar>
		);
		const handle = screen.getByRole('separator', { name: 'Resize filter sidebar' });

		fireEvent.pointerDown(handle);
		expect(document.body.style.cursor).toBe('col-resize');
		fireEvent(window, new MouseEvent('pointermove', { clientX: 320 }));
		expect(widthOf(container)).toBe('320px');
		// localStorage is only written on release.
		expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

		fireEvent(window, new MouseEvent('pointermove', { clientX: 50 }));
		expect(widthOf(container)).toBe('192px');
		fireEvent(window, new MouseEvent('pointermove', { clientX: 900 }));
		expect(widthOf(container)).toBe('480px');
		fireEvent(window, new MouseEvent('pointerup'));
		expect(localStorage.getItem(STORAGE_KEY)).toBe('480');
		expect(document.body.style.cursor).toBe('');
	});

	test('double-clicking the handle resets and persists the default width', () => {
		localStorage.setItem(STORAGE_KEY, '300');
		const { container } = render(
			<FilterSidebar>
				<span>Filter fields</span>
			</FilterSidebar>
		);
		fireEvent.doubleClick(screen.getByRole('separator', { name: 'Resize filter sidebar' }));
		expect(widthOf(container)).toBe('192px');
		expect(localStorage.getItem(STORAGE_KEY)).toBe('192');
	});

	test('the handle is keyboard operable: arrows resize, End clamps, Enter resets', () => {
		const { container } = render(
			<FilterSidebar>
				<span>Filter fields</span>
			</FilterSidebar>
		);
		const handle = screen.getByRole('separator', { name: 'Resize filter sidebar' });

		fireEvent.keyDown(handle, { key: 'ArrowRight' });
		expect(widthOf(container)).toBe('208px');
		expect(handle.getAttribute('aria-valuenow')).toBe('208');
		expect(localStorage.getItem(STORAGE_KEY)).toBe('208');

		fireEvent.keyDown(handle, { key: 'End' });
		expect(widthOf(container)).toBe('480px');
		fireEvent.keyDown(handle, { key: 'Enter' });
		expect(widthOf(container)).toBe('192px');
		expect(localStorage.getItem(STORAGE_KEY)).toBe('192');
	});
});
