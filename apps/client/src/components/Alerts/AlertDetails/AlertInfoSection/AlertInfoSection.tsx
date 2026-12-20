import { PersonPicker } from '@/components/PersonPicker';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSetAlertOwner, useSetResolvedAlertOwner } from '@/hooks/queries/alerts';
import { useUsers } from '@/hooks/queries/users';
import { Alert } from '@OpsiMate/shared';
import { Sparkle } from 'lucide-react';
import { IntegrationAvatar } from '../../IntegrationAvatar';
import { resolveAlertIntegration } from '../../IntegrationAvatar.utils';
import { AlertLabelsPopover } from '../AlertLabelsPopover';
import { AlertTeamPopover } from '../AlertTeamPopover';
import { FixBadge } from '../../FixBadge';
import { SeverityBadge } from '../../SeverityBadge';
import { StatusBadge } from '../../StatusBadge';
import { getAlertFix } from '../../utils/fix.utils';
import { getAlertSeverity } from '../../utils/severity.utils';

interface AlertInfoSectionProps {
	alert: Alert;
	// The alert is in the resolved list: its owner is set through the resolved endpoint.
	isResolved?: boolean;
}

export const AlertInfoSection = ({ alert, isResolved = false }: AlertInfoSectionProps) => {
	const integration = resolveAlertIntegration(alert);
	const fix = getAlertFix(alert);
	const { data: users = [] } = useUsers();
	const { mutate: setActiveOwner } = useSetAlertOwner();
	const { mutate: setResolvedOwner } = useSetResolvedAlertOwner();
	// Same rule as the table's owner column: the active endpoint 404s on a resolved alert.
	// alert.isResolved is the per-row flag of the combined "All" view.
	const setOwner = isResolved || alert.isResolved ? setResolvedOwner : setActiveOwner;

	const handleOwnerChange = (userId: string | null) => {
		setOwner({ alertId: alert.id, ownerId: userId });
	};

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center gap-3">
				<div className="shrink-0">
					<IntegrationAvatar
						integration={integration}
						size="md"
						className="ring-2 ring-background shadow-xs"
					/>
				</div>
				<div className="flex-1 min-w-0">
					<h3 className="text-lg font-semibold wrap-break-word min-w-0 text-foreground">{alert.alertName}</h3>
				</div>
			</div>
			<div className="flex items-center gap-2 flex-wrap">
				<span className="text-sm text-muted-foreground">Owner:</span>
				<PersonPicker selectedUserId={alert.ownerId} onSelect={handleOwnerChange} users={users} />
				{alert.team && <AlertTeamPopover team={alert.team} onAssignOwner={handleOwnerChange} />}
				{/* Icon-only indicators (labels, severity, status, enriched) — names live in
				    tooltips so the owner row stays compact even in a narrow panel. */}
				<div className="ml-auto flex items-center gap-2">
					<AlertLabelsPopover alert={alert} />
					<SeverityBadge severity={getAlertSeverity(alert)} />
					{fix && <FixBadge fix={fix} />}
					<StatusBadge alert={alert} />
					{alert.appliedEnrichments && alert.appliedEnrichments.length > 0 && (
						<Tooltip>
							<TooltipTrigger asChild>
								<span
									className="shrink-0 text-violet-500"
									aria-label={`Enriched by: ${alert.appliedEnrichments.map((e) => e.name).join(', ')}`}
								>
									<Sparkle className="h-3.5 w-3.5" aria-hidden />
								</span>
							</TooltipTrigger>
							<TooltipContent>
								Enriched by: {alert.appliedEnrichments.map((e) => e.name).join(', ')}
							</TooltipContent>
						</Tooltip>
					)}
				</div>
			</div>
		</div>
	);
};
