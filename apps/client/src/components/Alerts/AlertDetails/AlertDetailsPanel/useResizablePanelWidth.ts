import { RefObject, useCallback, useRef, useState } from 'react';

const DEFAULT_WIDTH = 340;
const MIN_WIDTH = 280;
const MAX_WIDTH = 640;
const WIDTH_STORAGE_KEY = 'opsimate-alert-details-panel-width';
const KEYBOARD_STEP = 16;

/** Which edge carries the drag handle. Right-docked panels grow leftward; left-docked panels grow rightward. */
export type ResizablePanelEdge = 'left' | 'right';

export interface ResizablePanelOptions {
	edge?: ResizablePanelEdge;
	defaultWidth?: number;
	minWidth?: number;
	maxWidth?: number;
	storageKey?: string;
}

interface ResizablePanelWidth {
	width: number;
	minWidth: number;
	maxWidth: number;
	panelRef: RefObject<HTMLDivElement | null>;
	/** Attach to the drag handle's onPointerDown. */
	startResizing: (e: React.PointerEvent) => void;
	/** Restore the default width (double-click on the handle). */
	resetWidth: () => void;
	/** Keyboard counterpart of dragging: arrows step, Home/End clamp, Enter/Space reset. */
	onKeyDown: (e: React.KeyboardEvent) => void;
}

// Pointer-drag width shared by the right-docked details panels and the left-docked
// alerts filter sidebar. The panel's measured edge is the drag origin; jsdom hook
// tests without a rendered panel fall back to the window edge. The chosen width
// persists across sessions in localStorage, and never during the drag itself.
// Keyboard resizing persists immediately because there is no pointerup event.
export const useResizablePanelWidth = ({
	edge = 'right',
	defaultWidth = DEFAULT_WIDTH,
	minWidth = MIN_WIDTH,
	maxWidth = MAX_WIDTH,
	storageKey = WIDTH_STORAGE_KEY,
}: ResizablePanelOptions = {}): ResizablePanelWidth => {
	const loadSavedWidth = () => {
		const saved = Number(localStorage.getItem(storageKey));
		if (Number.isFinite(saved) && saved >= minWidth && saved <= maxWidth) return saved;
		return defaultWidth;
	};

	const [width, setWidth] = useState(loadSavedWidth);
	const widthRef = useRef(width);
	const panelRef = useRef<HTMLDivElement>(null);

	const commitWidth = useCallback(
		(next: number) => {
			const clamped = Math.min(maxWidth, Math.max(minWidth, next));
			widthRef.current = clamped;
			setWidth(clamped);
			localStorage.setItem(storageKey, String(clamped));
		},
		[minWidth, maxWidth, storageKey]
	);

	const onPointerMove = useCallback(
		(e: PointerEvent) => {
			const rect = panelRef.current?.getBoundingClientRect();
			const origin = edge === 'right' ? (rect?.right ?? window.innerWidth) : (rect?.left ?? 0);
			const distance = edge === 'right' ? origin - e.clientX : e.clientX - origin;
			const next = Math.min(maxWidth, Math.max(minWidth, distance));
			widthRef.current = next;
			setWidth(next);
		},
		[edge, minWidth, maxWidth]
	);

	const stopResizing = useCallback(() => {
		window.removeEventListener('pointermove', onPointerMove);
		window.removeEventListener('pointerup', stopResizing);
		document.body.style.userSelect = '';
		document.body.style.cursor = '';
		localStorage.setItem(storageKey, String(widthRef.current));
	}, [onPointerMove, storageKey]);

	const startResizing = useCallback(
		(e: React.PointerEvent) => {
			e.preventDefault();
			window.addEventListener('pointermove', onPointerMove);
			window.addEventListener('pointerup', stopResizing);
			document.body.style.userSelect = 'none';
			document.body.style.cursor = 'col-resize';
		},
		[onPointerMove, stopResizing]
	);

	const resetWidth = useCallback(() => {
		widthRef.current = defaultWidth;
		setWidth(defaultWidth);
		localStorage.setItem(storageKey, String(defaultWidth));
	}, [defaultWidth, storageKey]);

	// The arrow that grows the panel depends on which edge the handle sits on:
	// a right-docked panel grows on ArrowLeft, a left-docked one on ArrowRight.
	const onKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			let next: number;
			switch (e.key) {
				case 'ArrowLeft':
					next = widthRef.current + (edge === 'right' ? KEYBOARD_STEP : -KEYBOARD_STEP);
					break;
				case 'ArrowRight':
					next = widthRef.current + (edge === 'right' ? -KEYBOARD_STEP : KEYBOARD_STEP);
					break;
				case 'ArrowUp':
					next = widthRef.current + (edge === 'right' ? KEYBOARD_STEP : -KEYBOARD_STEP);
					break;
				case 'ArrowDown':
					next = widthRef.current + (edge === 'right' ? -KEYBOARD_STEP : KEYBOARD_STEP);
					break;
				case 'Home':
					next = minWidth;
					break;
				case 'End':
					next = maxWidth;
					break;
				case 'Enter':
				case ' ':
					e.preventDefault();
					resetWidth();
					return;
				default:
					return;
			}
			e.preventDefault();
			commitWidth(next);
		},
		[edge, minWidth, maxWidth, commitWidth, resetWidth]
	);

	return { width, minWidth, maxWidth, panelRef, startResizing, resetWidth, onKeyDown };
};
