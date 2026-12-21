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

	test('the browser leaving its fullscreen (Esc closing a dialog, F11) does not leave this mode', () => {
		const { result } = renderHook(() => useFullScreen());
		act(() => result.current.toggleFullScreen());
		setBrowserFullscreen(true);
		act(() => {
			document.dispatchEvent(new Event('fullscreenchange'));
		});
		expect(result.current.fullScreen).toBe(true);

		// The browser drops its fullscreen on every Esc — the one that closed a menu too.
		setBrowserFullscreen(false);
		act(() => {
			document.dispatchEvent(new Event('fullscreenchange'));
		});
		expect(result.current.fullScreen).toBe(true);
		expect(localStorage.getItem(FULL_SCREEN_STORAGE_KEY)).toBe('true');

		// Now out of browser fullscreen, a plain Esc with nothing open leaves the mode.
		act(() => {
			document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		});
		expect(result.current.fullScreen).toBe(false);
	});

	test('an Esc an overlay already handled (defaultPrevented) is not a shortcut', () => {
		localStorage.setItem(FULL_SCREEN_STORAGE_KEY, 'true');
		const { result } = renderHook(() => useFullScreen());
		act(() => {
			const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
			event.preventDefault();
			document.body.dispatchEvent(event);
		});
		expect(result.current.fullScreen).toBe(true);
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

		for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true, key: 'F' }]) {
			press(document.body, modifier);
			expect(result.current.fullScreen, JSON.stringify(modifier)).toBe(false);
		}
	});

	test('Esc leaves the mode when the browser is not in fullscreen (after a reload, or a refused request)', () => {
		localStorage.setItem(FULL_SCREEN_STORAGE_KEY, 'true');
		const { result } = renderHook(() => useFullScreen());
		expect(result.current.fullScreen).toBe(true);

		// With a dialog open, Esc belongs to the dialog.
		const dialog = document.createElement('div');
		dialog.setAttribute('role', 'dialog');
		const inside = document.createElement('button');
		dialog.appendChild(inside);
		document.body.appendChild(dialog);
		act(() => {
			inside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		});
		expect(result.current.fullScreen).toBe(true);
		dialog.remove();

		act(() => {
			document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		});
		expect(result.current.fullScreen).toBe(false);
		expect(exitFullscreen).not.toHaveBeenCalled();

		// While the browser IS in fullscreen, Esc is the browser's: the hook waits for
		// fullscreenchange instead of toggling on its own.
		act(() => result.current.toggleFullScreen());
		setBrowserFullscreen(true);
		act(() => {
			document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		});
		expect(result.current.fullScreen).toBe(true);
	});

	test('disabling before the browser request settles still exits browser fullscreen once it does', async () => {
		let settle: (() => void) | null = null;
		requestFullscreen.mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					settle = () => {
						setBrowserFullscreen(true);
						resolve();
					};
				})
		);
		const { result } = renderHook(() => useFullScreen());
		act(() => result.current.toggleFullScreen());
		// Disabled while the request is still pending: nothing to exit yet.
		act(() => result.current.toggleFullScreen());
		expect(result.current.fullScreen).toBe(false);
		expect(exitFullscreen).not.toHaveBeenCalled();

		await act(async () => {
			settle?.();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(exitFullscreen).toHaveBeenCalledTimes(1);
	});

	test('a storage that throws even on read still lets the page render, with the mode off', () => {
		const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new DOMException('blocked', 'SecurityError');
		});
		const { result } = renderHook(() => useFullScreen());
		expect(result.current.fullScreen).toBe(false);
		getItem.mockRestore();
	});

	test('a full or blocked storage does not stop the toggle', () => {
		const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('quota', 'QuotaExceededError');
		});
		const { result } = renderHook(() => useFullScreen());
		act(() => result.current.toggleFullScreen());
		expect(result.current.fullScreen).toBe(true);
		act(() => result.current.toggleFullScreen());
		expect(result.current.fullScreen).toBe(false);
		setItem.mockRestore();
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
