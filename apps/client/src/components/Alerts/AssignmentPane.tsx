import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { cloneElement, isValidElement, ReactElement, ReactNode } from 'react';
import { usePaneDropTarget } from './hooks/usePaneDropTarget';

type PaneTone = 'amber' | 'emerald';

const TONE_CLASS: Record<PaneTone, string> = {
	amber: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30',
	emerald: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
};

// The caption band is tinted with the pane's tone so the boundary between the two
// sections is seen at a glance, not inferred from a gap — operators scanning fast were
// reading straight past the split.
const BAND_CLASS: Record<PaneTone, string> = {
	amber: 'bg-amber-500/15 border-b-amber-500/40 dark:bg-amber-500/20',
	emerald: 'bg-emerald-500/15 border-b-emerald-500/40 dark:bg-emerald-500/20',
};
const TITLE_CLASS: Record<PaneTone, string> = {
	amber: 'text-amber-900 dark:text-amber-200',
	emerald: 'text-emerald-900 dark:text-emerald-200',
};

// Compact "Title 428" caption rendered inside the table (via AlertsTable's `heading` prop)
// so the split panes don't need a separate header row above the table.

interface PaneHeadingProps {
	title: string;
	count: number;
	tone: PaneTone;
}

const PaneHeading = ({ title, count, tone }: PaneHeadingProps) => (
	<>
		<span className={cn('text-sm font-bold uppercase tracking-wide', TITLE_CLASS[tone])}>{title}</span>
		<Badge variant="outline" className={cn('h-5 px-1.5 text-[11px]', TONE_CLASS[tone])}>
			{count}
		</Badge>
	</>
);

interface AssignmentPaneProps {
	title: string;
	count: number;
	tone: PaneTone;
	isEmpty?: boolean;
	emptyText?: string;
	/** An <AlertsTable /> element; the pane injects the heading caption into it. */
	children: ReactNode;
	/** Makes the pane a drop target with this id (see AlertDragAndDrop); rows inside it still win. */
	dropTargetId?: string;
	/** A drag that this pane can take is in progress: light up while the pointer is over it. */
	dropActive?: boolean;
}

interface HeadingSlotProps {
	heading?: ReactNode;
	headingClassName?: string;
}
// One pane of the split-by-assignment view. When it has alerts it renders the table with the
// count caption injected; when empty it shows the same caption over a short message so both
// panes always stay labelled.
export const AssignmentPane = ({
	title,
	count,
	tone,
	isEmpty,
	emptyText,
	children,
	dropTargetId,
	dropActive = false,
}: AssignmentPaneProps) => {
	const heading = <PaneHeading title={title} count={count} tone={tone} />;
	const { setNodeRef, dropClass } = usePaneDropTarget(dropTargetId, dropActive);

	if (isEmpty) {
		return (
			<div
				ref={setNodeRef}
				className={cn('h-full min-w-0 flex flex-col min-h-0 border rounded-lg overflow-hidden', dropClass)}
			>
				<div className={cn('flex items-center gap-2 px-3 py-1.5 border-b shrink-0', BAND_CLASS[tone])}>
					{heading}
				</div>
				<div className="flex-1 flex items-center justify-center p-6 text-center text-sm text-muted-foreground">
					{emptyText ?? 'No alerts.'}
				</div>
			</div>
		);
	}

	const table = isValidElement(children)
		? cloneElement(children as ReactElement<HeadingSlotProps>, { heading, headingClassName: BAND_CLASS[tone] })
		: children;

	return (
		<div ref={setNodeRef} className={cn('h-full min-w-0 flex flex-col min-h-0', dropClass)}>
			{table}
		</div>
	);
};
