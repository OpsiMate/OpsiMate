import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { Columns2, FoldHorizontal, Palette, SlidersHorizontal, WrapText } from 'lucide-react';

export interface AlertsDisplayMenuProps {
	// Offered only where the split applies (the Active view); undefined hides the item.
	splitByOwner?: boolean;
	onToggleSplitByOwner?: () => void;
	severityColors: boolean;
	onToggleSeverityColors: () => void;
	expandRows: boolean;
	onToggleExpandRows: () => void;
	onFitColumns: () => void;
}

// How the table is shown, in one menu: the three view toggles that used to be three
// toolbar buttons, and the one-shot "fit columns". What the table shows (view, search,
// time, silenced) stays out on the toolbar — those are the questions a NOC asks all day;
// these are set once and left. The trigger carries how many toggles are on, so a saved
// view's "severity colors + split" is visible without opening the menu.
export const AlertsDisplayMenu = ({
	splitByOwner,
	onToggleSplitByOwner,
	severityColors,
	onToggleSeverityColors,
	expandRows,
	onToggleExpandRows,
	onFitColumns,
}: AlertsDisplayMenuProps) => {
	const offersSplit = splitByOwner !== undefined && onToggleSplitByOwner !== undefined;
	const onCount = [offersSplit && splitByOwner, severityColors, expandRows].filter(Boolean).length;

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="outline"
					size="sm"
					className="gap-1.5 shrink-0"
					aria-label={`Display options${onCount > 0 ? `, ${onCount} on` : ''}`}
				>
					<SlidersHorizontal className="h-4 w-4" />
					<span className="hidden lg:inline">Display</span>
					{onCount > 0 && (
						<span
							aria-hidden
							className="rounded-full bg-primary px-1.5 text-[10px] font-semibold tabular-nums text-primary-foreground"
						>
							{onCount}
						</span>
					)}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-60">
				<DropdownMenuLabel className="text-xs text-muted-foreground">Display</DropdownMenuLabel>
				{offersSplit && (
					<DropdownMenuCheckboxItem
						checked={splitByOwner}
						onCheckedChange={onToggleSplitByOwner}
						// Several toggles are often set together; keep the menu open for them.
						onSelect={(event) => event.preventDefault()}
						className="gap-2"
					>
						<Columns2 className="h-4 w-4 text-muted-foreground" />
						<span className="flex-1">Split by owner</span>
					</DropdownMenuCheckboxItem>
				)}
				<DropdownMenuCheckboxItem
					checked={severityColors}
					onCheckedChange={onToggleSeverityColors}
					onSelect={(event) => event.preventDefault()}
					className="gap-2"
				>
					<Palette className="h-4 w-4 text-muted-foreground" />
					<span className="flex-1">Severity colors</span>
				</DropdownMenuCheckboxItem>
				<DropdownMenuCheckboxItem
					checked={expandRows}
					onCheckedChange={onToggleExpandRows}
					onSelect={(event) => event.preventDefault()}
					className="gap-2"
				>
					<WrapText className="h-4 w-4 text-muted-foreground" />
					<span className="flex-1">Expand rows</span>
				</DropdownMenuCheckboxItem>
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={onFitColumns} className={cn('gap-2')}>
					<FoldHorizontal className="h-4 w-4 text-muted-foreground" />
					<span className="flex-1">Fit columns to content</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
