import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FULL_SCREEN_STORAGE_KEY, useFullScreen } from '@/components/Alerts/hooks/useFullScreen';

// Full screen on the alerts page: a remembered toggle that also asks the browser for its
// fullscreen (best effort) and follows the browser back out of it.

const requestFullscreen = vi.fn(() => Promise.resolve());
const exitFullscreen = vi.fn(() => Promise.resolve());

const setBrowserFullscreen = (on: boolean) => {
	Object.defineProperty(document, 'fullscreenElement', {
		configurable: true,
		get: () => (on ? document.documentElement : null),
	});
};

beforeEach(() => {
	localStorage.clear();
	requestFullscreen.mockClear();
	exitFullscreen.mockClear();
	Object.defineProperty(document.documentElement, 'requestFullscreen', {
		configurable: true,
		value: requestFullscreen,
	});
	Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen });
	setBrowserFullscreen(false);
});

afterEach(() => localStorage.clear());

describe('useFullScreen', () => {
	test('is off until asked, and remembers the choice', () => {
		const { result } = renderHook(() => useFullScreen());
		expect(result.current.fullScreen).toBe(false);

		act(() => result.current.toggleFullScreen());
		expect(result.current.fullScreen).toBe(true);
		expect(localStorage.getItem(FULL_SCREEN_STORAGE_KEY)).toBe('true');
		expect(requestFullscreen).toHaveBeenCalledTimes(1);

		const { result: again } = renderHook(() => useFullScreen());
		expect(again.current.fullScreen).toBe(true);
	});

	test('turning it off leaves browser fullscreen only when the browser is in it', () => {
		localStorage.setItem(FULL_SCREEN_STORAGE_KEY, 'true');
		const { result } = renderHook(() => useFullScreen());
		act(() => result.current.toggleFullScreen());
		expect(result.current.fullScreen).toBe(false);
		expect(localStorage.getItem(FULL_SCREEN_STORAGE_KEY)).toBe('false');
		expect(exitFullscreen).not.toHaveBeenCalled();

		act(() => result.current.toggleFullScreen());
		setBrowserFullscreen(true);
		act(() => result.current.toggleFullScreen());
		expect(exitFullscreen).toHaveBeenCalledTimes(1);
	});

	test('leaving browser fullscreen (Esc, F11) leaves this mode too', () => {
		const { result } = renderHook(() => useFullScreen());
		act(() => result.current.toggleFullScreen());
		setBrowserFullscreen(true);
		act(() => {
			document.dispatchEvent(new Event('fullscreenchange'));
		});
		expect(result.current.fullScreen).toBe(true);

		setBrowserFullscreen(false);
		act(() => {
			document.dispatchEvent(new Event('fullscreenchange'));
		});
		expect(result.current.fullScreen).toBe(false);
		expect(localStorage.getItem(FULL_SCREEN_STORAGE_KEY)).toBe('false');
	});

	test('F toggles it, except while typing or with a modifier held', () => {
		const { result } = renderHook(() => useFullScreen());
		const press = (target: EventTarget, init: KeyboardEventInit = {}) =>
			act(() => {
				target.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, ...init }));
			});

		press(document.body);
		expect(result.current.fullScreen).toBe(true);
		press(document.body);
		expect(result.current.fullScreen).toBe(false);

		const input = document.createElement('input');
		document.body.appendChild(input);
		press(input);
		expect(result.current.fullScreen).toBe(false);
		input.remove();

		const editable = document.createElement('div');
		Object.defineProperty(editable, 'isContentEditable', { value: true });
		document.body.appendChild(editable);
		press(editable);
		expect(result.current.fullScreen).toBe(false);
		editable.remove();

		const dialog = document.createElement('div');
		dialog.setAttribute('role', 'dialog');
		const inside = document.createElement('button');
		dialog.appendChild(inside);
		document.body.appendChild(dialog);
		press(inside);
		expect(result.current.fullScreen).toBe(false);
		dialog.remove();

		press(document.body, { metaKey: true });
		press(document.body, { ctrlKey: true });
		press(document.body, { shiftKey: true, key: 'F' });
		expect(result.current.fullScreen).toBe(false);
	});

	test('works where the browser refuses or lacks the Fullscreen API', () => {
		Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: undefined });
		const { result } = renderHook(() => useFullScreen());
		expect(() => act(() => result.current.toggleFullScreen())).not.toThrow();
		expect(result.current.fullScreen).toBe(true);

		Object.defineProperty(document.documentElement, 'requestFullscreen', {
			configurable: true,
			value: () => Promise.reject(new TypeError('not allowed')),
		});
		act(() => result.current.toggleFullScreen());
		expect(() => act(() => result.current.toggleFullScreen())).not.toThrow();
		expect(result.current.fullScreen).toBe(true);
	});
});
