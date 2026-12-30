import { useRedState } from '@/hooks/queries/alerts';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { BarChart3, Bell, BellOff, LayoutDashboard, PhoneCall, Puzzle, Settings, Sparkles, Zap } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { isAdmin, isEditor } from '../lib/auth';
import { AppIcon } from './icons/AppIcon';
import { ALERTS_PATHS } from './LeftSidebar.constants';
import { PreserveQueryLink } from './PreserveQueryLink';
import { UserMenu } from './UserMenu';
import { VersionBadge } from './VersionBadge';
import { ROUTES } from '@/lib/routes';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@radix-ui/react-tooltip';

interface LeftSidebarProps {
	collapsed: boolean;
}

export const LeftSidebar = ({ collapsed }: LeftSidebarProps) => {
	// Shares the layout's red-state query (react-query dedupes it): the logo wears a red ring
	// while an emergency alert is firing.
	const { data: redState } = useRedState();
	const location = useLocation();
	const isAlertsActive = ALERTS_PATHS.includes(location.pathname as (typeof ALERTS_PATHS)[number]);
	const showIntegrations = isEditor();
	const showSettings = isAdmin();
	return (
		<div
			className={cn(
				'w-full bg-background flex flex-col h-full overflow-x-hidden overflow-y-auto',
				collapsed && 'items-center'
			)}
		>
			<PreserveQueryLink
				to={ROUTES.home}
				className={cn(
					'flex items-center h-20 px-5 border-b cursor-pointer transition-all duration-200',
					collapsed && 'justify-center px-2'
				)}
			>
				<div className="flex items-center">
					<div
						className={cn(
							'relative w-11 h-11 shrink-0 transition-all duration-200 hover:drop-shadow-lg hover:scale-110',
							redState?.active &&
								'rounded-full ring-4 ring-red-700 ring-offset-2 ring-offset-background animate-pulse'
						)}
						title={redState?.active ? 'Emergency alert firing' : undefined}
					>
						<AppIcon className="w-full h-full text-primary" />
					</div>
					<div className={cn('ml-3', collapsed && 'sr-only')}>
						<h2 className="text-xl font-bold text-foreground whitespace-nowrap tracking-tight">OpsiMate</h2>
						<p className="text-xs text-foreground">Operational Insights</p>
					</div>
				</div>
			</PreserveQueryLink>

			<div
				className={cn(
					'px-4 space-y-2 w-full grow flex flex-col pt-4',
					collapsed && 'px-2 items-center space-y-1'
				)}
			>
				<Button
					variant={isAlertsActive ? 'default' : 'ghost'}
					className={cn('gap-3 h-10', collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3')}
					asChild
				>
					<PreserveQueryLink to={ROUTES.home}>
						<Bell className="h-5 w-5 shrink-0" />
						<span className={cn('font-medium', collapsed && 'sr-only')}>Alerts</span>
					</PreserveQueryLink>
				</Button>

				<Button
					variant={location.pathname === ROUTES.dashboards ? 'default' : 'ghost'}
					className={cn('gap-3 h-10', collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3')}
					asChild
				>
					<PreserveQueryLink to={ROUTES.dashboards}>
						<LayoutDashboard className="h-5 w-5 shrink-0" />
						<span className={cn('font-medium', collapsed && 'sr-only')}>Dashboards</span>
					</PreserveQueryLink>
				</Button>

				<Button
					variant={location.pathname === ROUTES.insights ? 'default' : 'ghost'}
					className={cn('gap-3 h-10', collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3')}
					asChild
				>
					<PreserveQueryLink to={ROUTES.insights}>
						<BarChart3 className="h-5 w-5 shrink-0" />
						<span className={cn('font-medium', collapsed && 'sr-only')}>Insights</span>
					</PreserveQueryLink>
				</Button>

				<Button
					variant={location.pathname === ROUTES.mutePolicies ? 'default' : 'ghost'}
					className={cn('gap-3 h-10', collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3')}
					asChild
				>
					<PreserveQueryLink to={ROUTES.mutePolicies}>
						<BellOff className="h-5 w-5 shrink-0" />
						<span className={cn('font-medium', collapsed && 'sr-only')}>Mute Policies</span>
					</PreserveQueryLink>
				</Button>

				<Button
					variant={location.pathname === ROUTES.actions ? 'default' : 'ghost'}
					className={cn('gap-3 h-10', collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3')}
					asChild
				>
					<PreserveQueryLink to={ROUTES.actions}>
						<Zap className="h-5 w-5 shrink-0" />
						<span className={cn('font-medium', collapsed && 'sr-only')}>Actions</span>
					</PreserveQueryLink>
				</Button>

				<Button
					variant={location.pathname === ROUTES.enrichments ? 'default' : 'ghost'}
					className={cn('gap-3 h-10', collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3')}
					asChild
				>
					<PreserveQueryLink to={ROUTES.enrichments}>
						<Sparkles className="h-5 w-5 shrink-0" />
						<span className={cn('font-medium', collapsed && 'sr-only')}>Enrichment</span>
					</PreserveQueryLink>
				</Button>
			</div>

			<div className={cn('p-4 mt-auto flex flex-col gap-3', collapsed && 'items-center')}>
				<div className={cn('flex flex-col gap-2 items-center')}>
					{showIntegrations && (
						<Button
							variant={location.pathname === ROUTES.integrations ? 'default' : 'ghost'}
							className={cn(
								'gap-3 h-10 items-center',
								collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3'
							)}
							asChild
						>
							<PreserveQueryLink to={ROUTES.integrations}>
								<Puzzle className="h-5 w-5 shrink-0" />
								<span className={cn('font-medium', collapsed && 'sr-only')}>Integrations</span>
							</PreserveQueryLink>
						</Button>
					)}
					{showSettings && (
						<Button
							variant={location.pathname === ROUTES.settings ? 'default' : 'ghost'}
							className={cn(
								'gap-3 h-10 items-center',
								collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3'
							)}
							asChild
						>
							<PreserveQueryLink to={ROUTES.settings}>
								<Settings className="h-5 w-5 shrink-0 items-center" />
								<span className={cn('font-medium', collapsed && 'sr-only')}>Settings</span>
							</PreserveQueryLink>
						</Button>
					)}
					<Button
						variant={location.pathname === ROUTES.oncall ? 'default' : 'ghost'}
						className={cn(
							'gap-3 h-10 items-center',
							collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3'
						)}
						asChild
					>
						<PreserveQueryLink to={ROUTES.oncall}>
							<PhoneCall className="h-5 w-5 shrink-0" />
							<span className={cn('font-medium', collapsed && 'sr-only')}>On-Call</span>
						</PreserveQueryLink>
					</Button>
					<UserMenu collapsed={collapsed} />

					<TooltipProvider>
						<div className="flex flex-col items-center gap-2">
							<div className={cn('flex gap-2', collapsed && 'gap-0.5')}>
								<Tooltip>
									<TooltipTrigger asChild>
										<a
											href="https://join.slack.com/t/opsimate/shared_invite/zt-39bq3x6et-NrVCZzH7xuBGIXmOjJM7gA"
											target="_blank"
											rel="noopener noreferrer"
											aria-label="Join our Slack community"
											className="h-8 w-8 p-1 flex items-center justify-center transition-all duration-200 cursor-pointer hover:bg-muted rounded-md"
										>
											<img
												src="/images/slack.png"
												alt="Slack"
												className="h-5 w-5 object-contain invert dark:invert-0"
											/>
										</a>
									</TooltipTrigger>
									<TooltipContent
										side="top"
										align="center"
										className="rounded-md bg-popover text-popover-foreground px-2 py-1 text-sm border"
									>
										Join our Slack community
									</TooltipContent>
								</Tooltip>

								<Tooltip>
									<TooltipTrigger asChild>
										<a
											href="https://github.com/opsimate/opsimate"
											target="_blank"
											rel="noopener noreferrer"
											aria-label="Star OpsiMate on GitHub"
											className="h-8 w-8 p-1 flex items-center justify-center transition-all duration-200 cursor-pointer hover:bg-muted rounded-md"
										>
											<img
												src="/images/git.png"
												alt="GitHub"
												className="h-5 w-5 object-contain invert dark:invert-0"
											/>
										</a>
									</TooltipTrigger>
									<TooltipContent
										side="top"
										align="center"
										className="rounded-md bg-popover text-popover-foreground px-2 py-1 text-sm border"
									>
										Star us on GitHub ⭐
									</TooltipContent>
								</Tooltip>
							</div>

							<VersionBadge collapsed={collapsed} />
						</div>
					</TooltipProvider>
				</div>
			</div>
		</div>
	);
};
