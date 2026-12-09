import { cn } from '@/lib/utils';
import type { ResizablePanelEdge } from './useResizablePanelWidth';

interface PanelResizeHandleProps {
	onPointerDown: (e: React.PointerEvent) => void;
	onDoubleClick: () => void;
	ariaLabel?: string;
	/** Edge the handle sits on: right-docked panels grab the left edge, left-docked panels the right edge. */
	edge?: ResizablePanelEdge;
}

// The invisible grab strip on a panel edge; highlights on hover while dragging.
export const PanelResizeHandle = ({
	onPointerDown,
	onDoubleClick,
	ariaLabel = 'Resize alert details panel',
	edge = 'left',
}: PanelResizeHandleProps) => (
	<div
		role="separator"
		aria-orientation="vertical"
		aria-label={ariaLabel}
		title="Drag to resize · double-click to reset"
		onPointerDown={onPointerDown}
		onDoubleClick={onDoubleClick}
		className={cn(
			'group absolute top-0 z-10 h-full w-1.5 cursor-col-resize flex items-stretch',
			edge === 'left' ? 'left-0' : 'right-0 justify-end'
		)}
	>
		<div className="w-0.5 h-full bg-transparent group-hover:bg-primary/60 group-active:bg-primary transition-colors" />
	</div>
);
