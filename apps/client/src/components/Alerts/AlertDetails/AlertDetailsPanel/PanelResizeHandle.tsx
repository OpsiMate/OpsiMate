import { cn } from '@/lib/utils';
import type { ResizablePanelEdge } from './useResizablePanelWidth';

interface PanelResizeHandleProps {
	onPointerDown: (e: React.PointerEvent) => void;
	onDoubleClick: () => void;
	ariaLabel?: string;
	/** Edge the handle sits on: right-docked panels grab the left edge, left-docked panels the right edge. */
	edge?: ResizablePanelEdge;
	/** Keyboard resizing callback; when supplied the handle becomes focusable. */
	onKeyDown?: (e: React.KeyboardEvent) => void;
	/** Current/limits exposed as ARIA separator values for assistive technology. */
	valueNow?: number;
	valueMin?: number;
	valueMax?: number;
}

// The invisible grab strip on a panel edge; highlights on hover while dragging.
// It is a focusable separator so keyboard users can resize without a pointer.
export const PanelResizeHandle = ({
	onPointerDown,
	onDoubleClick,
	ariaLabel = 'Resize alert details panel',
	edge = 'left',
	onKeyDown,
	valueNow,
	valueMin,
	valueMax,
}: PanelResizeHandleProps) => (
	<div
		role="separator"
		aria-orientation="vertical"
		aria-label={ariaLabel}
		aria-valuenow={valueNow}
		aria-valuemin={valueMin}
		aria-valuemax={valueMax}
		aria-valuetext={valueNow === undefined ? undefined : `${valueNow}px`}
		tabIndex={onKeyDown ? 0 : undefined}
		title="Drag to resize · double-click to reset · arrow keys to resize"
		onPointerDown={onPointerDown}
		onDoubleClick={onDoubleClick}
		onKeyDown={onKeyDown}
		className={cn(
			'group absolute top-0 z-10 h-full w-1.5 cursor-col-resize flex items-stretch focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary',
			edge === 'left' ? 'left-0' : 'right-0 justify-end'
		)}
	>
		<div className="w-0.5 h-full bg-transparent group-hover:bg-primary/60 group-active:bg-primary transition-colors" />
	</div>
);
