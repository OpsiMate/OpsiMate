import { Badge } from '@/components/ui/badge';
import { pluralize } from '@/lib/text';
import { Alert, IncidentSummary } from '@OpsiMate/shared';
import { DragOverlay } from '@dnd-kit/core';
import { Folder, GripVertical } from 'lucide-react';
import { followPointer } from './followPointer';

interface AlertDragOverlayProps {
	// The alerts being dragged; null when nothing is.
	dragging: Alert[] | null;
	draggingIncident: IncidentSummary | null;
}

export const AlertDragOverlay = ({ dragging, draggingIncident }: AlertDragOverlayProps) => {
	const count = draggingIncident?.alertCount ?? dragging?.length;
	const name = draggingIncident?.name ?? (dragging?.length === 1 ? dragging[0].alertName : 'Alerts');
	return (
		<DragOverlay dropAnimation={null} modifiers={[followPointer]}>
			{count !== undefined && (
				<div className="pointer-events-none inline-flex max-w-xs items-center gap-2 rounded-md border border-border bg-background px-3 py-1.5 text-sm shadow-lg">
					{draggingIncident ? (
						<Folder className="h-4 w-4 shrink-0 text-primary" />
					) : (
						<GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" />
					)}
					<span className="truncate">{name}</span>
					<Badge variant="secondary" className="h-5 shrink-0 px-1.5 text-xs">
						{count} {pluralize(count, 'alert')}
					</Badge>
				</div>
			)}
		</DragOverlay>
	);
};
