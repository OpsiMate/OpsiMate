import { PanelResizeHandle } from '@/components/Alerts/AlertDetails/AlertDetailsPanel/PanelResizeHandle';
import { useResizablePanelWidth } from '@/components/Alerts/AlertDetails/AlertDetailsPanel/useResizablePanelWidth';
import { cn } from '@/lib/utils';
import { ReactNode } from 'react';

interface FilterSidebarProps {
	children: ReactNode;
	className?: string;
}

const DEFAULT_WIDTH = 192;
const MIN_WIDTH = 192;
const MAX_WIDTH = 480;
const STORAGE_KEY = 'opsimate-alerts-filter-sidebar-width';

// Left-docked counterpart of the alert details panel: drag the right edge to resize,
// double-click to reset, and remember the width across sessions.
export const FilterSidebar = ({ children, className }: FilterSidebarProps) => {
	const { width, minWidth, maxWidth, panelRef, startResizing, resetWidth, onKeyDown } =
		useResizablePanelWidth({
		edge: 'left',
		defaultWidth: DEFAULT_WIDTH,
		minWidth: MIN_WIDTH,
		maxWidth: MAX_WIDTH,
		storageKey: STORAGE_KEY,
	});

	return (
		<div
			ref={panelRef}
			style={{ width }}
			className={cn('border-r border-border shrink-0 relative', className)}
		>
			<div className="h-full flex flex-col pr-4">{children}</div>
			<PanelResizeHandle
				edge="right"
				ariaLabel="Resize filter sidebar"
				onPointerDown={startResizing}
				onDoubleClick={resetWidth}
				onKeyDown={onKeyDown}
				valueNow={width}
				valueMin={minWidth}
				valueMax={maxWidth}
			/>
		</div>
	);
};
