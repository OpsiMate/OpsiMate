import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Alert } from '@OpsiMate/shared';
import { IntegrationAvatar } from '../../../IntegrationAvatar';
import { getIntegrationLabel, resolveAlertIntegration } from '../../../IntegrationAvatar.utils';

export interface TypeAvatarStackProps {
	alert: Alert;
}

// Icon-only: the integration name lives in the tooltip to keep the column narrow.
export const TypeAvatarStack = ({ alert }: TypeAvatarStackProps) => {
	const integration = resolveAlertIntegration(alert);
	const integrationLabel = getIntegrationLabel(integration);

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<div className="flex -space-x-1.5 shrink-0" aria-label={`${integrationLabel} alert type`}>
					<IntegrationAvatar
						integration={integration}
						size="sm"
						className="ring-2 ring-background shadow-xs"
					/>
				</div>
			</TooltipTrigger>
			<TooltipContent>{integrationLabel}</TooltipContent>
		</Tooltip>
	);
};
