import { Button } from '@/components/ui/button';
import { Sigma, X } from 'lucide-react';
import { useState } from 'react';
import { AdvancedFilterDialog } from './AdvancedFilterDialog';
import { describeExpressionText } from './AdvancedFilter.utils';

export interface AdvancedFilterRowProps {
	expression: string;
	onExpressionChange: (expression: string) => void;
	tagKeys: string[];
}

// The filter sidebar's entry point for the advanced filter: a row that opens the
// dialog and, while a filter is set, shows it (the text, truncated, with the full text
// on hover) and offers Clear. Not a sidebar section: the builder would not fit in 192px.
export const AdvancedFilterRow = ({ expression, onExpressionChange, tagKeys }: AdvancedFilterRowProps) => {
	const [open, setOpen] = useState(false);
	const active = expression.trim() !== '';

	return (
		<div className="border-b border-border px-3 py-2">
			<div className="flex items-center justify-between gap-2">
				<button
					type="button"
					onClick={() => setOpen(true)}
					className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left text-[13px] font-bold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					title={active ? expression : 'Build a filter with AND, OR and NOT'}
				>
					<Sigma className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate">Advanced filter</span>
				</button>
				{active && (
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
						onClick={() => onExpressionChange('')}
						aria-label="Clear advanced filter"
						title="Clear advanced filter"
					>
						<X className="h-3.5 w-3.5" />
					</Button>
				)}
			</div>
			{active && (
				<button
					type="button"
					onClick={() => setOpen(true)}
					className="mt-1 block w-full truncate rounded-sm text-left font-mono text-[11px] text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					title={expression}
					aria-label={`Edit advanced filter: ${expression}`}
				>
					{describeExpressionText(expression)} · {expression}
				</button>
			)}
			<AdvancedFilterDialog
				open={open}
				onOpenChange={setOpen}
				expression={expression}
				onApply={onExpressionChange}
				tagKeys={tagKeys}
			/>
		</div>
	);
};
