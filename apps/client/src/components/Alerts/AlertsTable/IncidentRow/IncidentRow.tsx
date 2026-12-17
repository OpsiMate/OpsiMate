import { SeverityBadge } from '@/components/Alerts/SeverityBadge';
import { IncidentCountBadge } from './IncidentCountBadge';
import { INCIDENT_SELECTION_LABELS, IncidentSelectionState } from './IncidentRow.constants';
import { MemberCheckbox } from '../MemberCheckbox';
import { formatShortDateTime } from '@/lib/datetime';
import { cn } from '@/lib/utils';
import { useCallback, useId } from 'react';
import { PersonPicker } from '@/components/PersonPicker';
import { useUsers } from '@/hooks/queries/users';
import { useSetIncidentOwner } from '@/hooks/queries/incidents';
import { useToast } from '@/hooks/use-toast';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IncidentSummary } from '@OpsiMate/shared';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import { dropId, incidentDragId } from '../../AlertDragAndDrop';
import { ChevronDown, ChevronRight, FolderOpen, Folder, MoreVertical, Pencil, Ungroup } from 'lucide-react';

interface IncidentRowProps {
	incident: IncidentSummary;
	// Members passing the current filters/search/time window (what expanding shows).
	shownCount: number;
	isExpanded: boolean;
	onToggle: (incidentId: number) => void;
	// Opens the incident details panel (separate from expand/collapse).
	onOpen?: (incidentId: number) => void;
	// Rename/edit-details dialog.
	onEdit?: (incidentId: number) => void;
	// Deletes the incident, leaving its alerts untouched.
	onUngroup?: (incidentId: number) => void;
	isActive?: boolean;
	// How many of the folded members are selected; undefined hides the checkbox (no selection on this table).
	selectionState?: IncidentSelectionState;
	// The folder checkbox: select every member, or unselect them all.
	onToggleSelection?: () => void;
	// Accept alerts dropped on the folder and allow dragging the folder to a person.
	dropTarget?: boolean;
}

// The folder row an incident renders as in the alerts table. The row body toggles
// expansion — the same gesture as group headers — and the name opens the incident
// panel. Roll-ups show worst severity and the firing/resolved split so a CLOSED
// folder still tells the story.
export const IncidentRow = ({
	incident,
	shownCount,
	isExpanded,
	onToggle,
	onOpen,
	onEdit,
	onUngroup,
	isActive,
	selectionState,
	onToggleSelection,
	dropTarget = false,
}: IncidentRowProps) => {
	// An incident spanning several group-by segments renders one folder per segment; each
	// is its own drop target.
	const dropScope = useId();
	const { setNodeRef, isOver, active } = useDroppable({
		id: dropId.incident(incident.id, dropScope),
		disabled: !dropTarget,
	});
	const {
		setNodeRef: setDragNodeRef,
		listeners,
		isDragging,
	} = useDraggable({
		id: incidentDragId(incident.id, dropScope),
		data: { incident },
		disabled: !dropTarget || incident.id <= 0,
	});
	const setRowRef = useCallback(
		(node: HTMLDivElement | null) => {
			setNodeRef(node);
			setDragNodeRef(node);
		},
		[setNodeRef, setDragNodeRef]
	);
	const { data: users = [], isLoading: usersLoading } = useUsers();
	const setOwnerMutation = useSetIncidentOwner();
	const { toast } = useToast();

	const handleOwnerChange = (userId: string | null) => {
		if (userId === (incident.ownerId === null ? null : String(incident.ownerId))) {
			return;
		}

		setOwnerMutation.mutate(
			{
				id: incident.id,
				ownerId: userId,
			},
			{
				onError: (error) => {
					toast({
						title: 'Failed to update incident owner',
						description: error.message,
						variant: 'destructive',
					});
				},
			}
		);
	};
	return (
		<div
			ref={setRowRef}
			{...listeners}
			className={cn(
				'flex items-center gap-2 h-9 border-b border-border bg-primary/[0.04] hover:bg-primary/[0.08] pr-2 cursor-pointer select-none',
				isOver && !active?.data.current?.incident && 'ring-2 ring-inset ring-primary bg-primary/15',
				isDragging && 'opacity-40',
				// Without a checkbox cell the chevron takes the select column's padding.
				selectionState === undefined && 'pl-2',
				isActive && 'bg-primary/10 shadow-[inset_3px_0_0_0] shadow-primary'
			)}
			onClick={() => onToggle(incident.id)}
			role="row"
			data-selection-scope
		>
			{selectionState !== undefined && (
				<MemberCheckbox
					state={selectionState}
					labels={{
						select: INCIDENT_SELECTION_LABELS.select(incident.name),
						unselect: INCIDENT_SELECTION_LABELS.unselect(incident.name),
					}}
					onToggle={onToggleSelection}
				/>
			)}
			{/* A real button, not just the clickable row: keyboard users need a focusable
			    toggle, and aria-expanded belongs on the control that toggles. */}
			<button
				type="button"
				aria-expanded={isExpanded}
				aria-label={isExpanded ? 'Collapse incident' : 'Expand incident'}
				className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
				onClick={(e) => {
					e.stopPropagation();
					onToggle(incident.id);
				}}
			>
				{isExpanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
			</button>
			<IncidentCountBadge incident={incident} shownCount={shownCount} />
			{isExpanded ? (
				<FolderOpen className="h-4 w-4 shrink-0 text-primary" />
			) : (
				<Folder className="h-4 w-4 shrink-0 text-primary" />
			)}
			<button
				type="button"
				className="text-sm font-semibold text-foreground truncate hover:underline"
				onClick={(e) => {
					e.stopPropagation();
					onOpen?.(incident.id);
				}}
				title={incident.description || incident.name}
			>
				{incident.name}
			</button>
			{incident.worstSeverity && <SeverityBadge severity={incident.worstSeverity} />}
			<div className="max-w-36 shrink-0" onClick={(e) => e.stopPropagation()}>
				<PersonPicker
					selectedUserId={incident.ownerId === null ? null : String(incident.ownerId)}
					users={users}
					onSelect={handleOwnerChange}
					disabled={setOwnerMutation.isPending || usersLoading || incident.id <= 0}
					label={`Incident owner for ${incident.name}`}
					placeholder={
						incident.ownerName ?? (incident.ownerId == null ? 'Unassigned' : `User #${incident.ownerId}`)
					}
				/>
			</div>
			<span className="ml-auto text-xs text-muted-foreground shrink-0">
				{incident.latestUpdatedAt ? formatShortDateTime(incident.latestUpdatedAt, '') : ''}
			</span>
			{(onEdit || onUngroup) && (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							aria-label="Incident actions"
							className="rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted shrink-0"
							onClick={(e) => e.stopPropagation()}
						>
							<MoreVertical className="h-3.5 w-3.5" />
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{onEdit && (
							<DropdownMenuItem
								onClick={(e) => {
									e.stopPropagation();
									onEdit(incident.id);
								}}
							>
								<Pencil className="mr-2 h-3 w-3" />
								Rename / edit details
							</DropdownMenuItem>
						)}
						{onEdit && onUngroup && <DropdownMenuSeparator />}
						{onUngroup && (
							<DropdownMenuItem
								className="text-destructive focus:text-destructive"
								onClick={(e) => {
									e.stopPropagation();
									onUngroup(incident.id);
								}}
							>
								<Ungroup className="mr-2 h-3 w-3" />
								Ungroup (keep alerts)
							</DropdownMenuItem>
						)}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	);
};
