import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { AlertRedState } from '@OpsiMate/shared';
import { ChevronDown, ChevronUp, Siren } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
	collapseRedState,
	expandRedState,
	isRedStateCollapsed,
	redStateAlertsHref,
	redStateSince,
} from './redState.utils';

interface RedStateBannerProps {
	state: AlertRedState;
}

// The band across the top of the app while an emergency alert is firing. It cannot be
// dismissed — the only ways out are resolving or silencing the alert — but it can be
// collapsed to a thin strip for half an hour per browser, so a NOC that has already
// acknowledged it keeps its screen. Also shown in full-screen mode.
export const RedStateBanner = ({ state }: RedStateBannerProps) => {
	const [collapsed, setCollapsed] = useState(() => isRedStateCollapsed());
	// A clock that ticks each minute: it re-checks whether a collapse has expired so the
	// band comes back on its own, and keeps "for 12 minutes" current while the state is
	// unchanged (the poll answers with equal data, which alone would not re-render).
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const id = window.setInterval(() => {
			const tick = Date.now();
			setNow(tick);
			setCollapsed(isRedStateCollapsed(tick));
		}, 60_000);
		return () => window.clearInterval(id);
	}, []);

	const names = state.alerts.map((alert) => alert.alertName);
	const more = state.count - names.length;
	const duration = state.since ? redStateSince(state.since, now) : null;

	if (collapsed) {
		return (
			<div
				role="alert"
				data-testid="red-state-banner"
				className="flex items-center justify-between gap-3 bg-red-700 px-4 py-1 text-xs font-semibold text-white"
			>
				<span className="flex items-center gap-2">
					<Siren className="h-3.5 w-3.5 animate-pulse" aria-hidden />
					EMERGENCY · {state.count} {state.count === 1 ? 'alert' : 'alerts'} firing
					{duration && <span className="font-normal opacity-90">{duration}</span>}
				</span>
				<span className="flex items-center gap-2">
					<Button asChild size="sm" variant="secondary" className="h-6 px-2 text-xs">
						<Link to={redStateAlertsHref()}>Open</Link>
					</Button>
					<button
						type="button"
						onClick={() => {
							expandRedState();
							setCollapsed(false);
						}}
						className="rounded p-0.5 hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
						aria-label="Expand the emergency banner"
					>
						<ChevronDown className="h-4 w-4" />
					</button>
				</span>
			</div>
		);
	}

	return (
		<div
			role="alert"
			data-testid="red-state-banner"
			className={cn(
				'flex flex-col gap-2 bg-red-700 px-4 py-3 text-white shadow-[0_4px_24px_rgba(185,28,28,0.5)] sm:flex-row sm:items-center sm:justify-between'
			)}
		>
			<div className="flex min-w-0 items-start gap-3">
				<Siren className="mt-0.5 h-6 w-6 shrink-0 animate-pulse" aria-hidden />
				<div className="min-w-0">
					<div className="text-base font-bold uppercase tracking-wide">
						Emergency · {state.count} {state.count === 1 ? 'alert' : 'alerts'} firing
						{duration && (
							<span className="ml-2 text-sm font-medium normal-case opacity-90">{duration}</span>
						)}
					</div>
					<div className="truncate text-sm opacity-95" title={names.join(', ')}>
						{names.join(' · ')}
						{more > 0 && ` · +${more} more`}
					</div>
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-2">
				<Button asChild variant="secondary" className="font-semibold">
					<Link to={redStateAlertsHref()}>Open the alerts</Link>
				</Button>
				<button
					type="button"
					onClick={() => {
						collapseRedState();
						setCollapsed(true);
					}}
					className="rounded p-1 hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
					aria-label="Collapse the emergency banner for 30 minutes"
					title="Collapse for 30 minutes"
				>
					<ChevronUp className="h-5 w-5" />
				</button>
			</div>
		</div>
	);
};
