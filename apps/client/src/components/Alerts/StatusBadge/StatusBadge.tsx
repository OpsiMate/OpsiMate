import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { Alert } from '@OpsiMate/shared';
import { getStatusIndicator } from './StatusBadge.utils';

interface StatusBadgeProps {
	alert: Alert;
	className?: string;
}

// Icon-only alert status (firing / resolved / muted / silenced); the label lives in a
// styled tooltip (same Radix tooltip the table headers use) and in an aria-label.
export const StatusBadge = ({ alert, className }: StatusBadgeProps) => {
	const { Icon, label, className: colorClass, testId } = getStatusIndicator(alert);
	const fullLabel = `Status: ${label}`;

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<span
					className={cn('inline-flex items-center shrink-0', colorClass, className)}
					aria-label={fullLabel}
					data-testid={testId}
				>
					<Icon className="h-3.5 w-3.5" aria-hidden />
				</span>
			</TooltipTrigger>
			<TooltipContent>{fullLabel}</TooltipContent>
		</Tooltip>
	);
};
