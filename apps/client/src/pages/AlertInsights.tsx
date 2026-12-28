import { ByNameTab } from '@/components/Analytics/ByNameTab';
import { DashboardScopePicker } from '@/components/Analytics/DashboardScopePicker';
import { HourBarChart, SeverityDonut, TopList, VolumeAreaChart, WeekdayBarChart } from '@/components/Analytics/charts';
import { KpiCard } from '@/components/Analytics/KpiCard';
import { ReliabilityTab } from '@/components/Analytics/ReliabilityTab';
import { TagResearchTab } from '@/components/Analytics/TagResearchTab';
import { formatPercent, TIME_PRESETS } from '@/components/Analytics/analytics.utils';
import { DashboardLayout } from '@/components/DashboardLayout';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { Dashboard } from '@/hooks/queries/dashboards/dashboards.types';
import { AnalyticsScope, useAlertAnalytics } from '@/hooks/queries/useAlertAnalytics';
import { BarChart3, BellOff, CheckCircle2, Flame, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

// The Insights page: aggregate analytics over the alert history, scoped by a time
// window and split into three views — Overview (volume and distributions),
// Reliability (DORA-style restore metrics), and By alert (per-name breakdown).
// All numbers come pre-aggregated from one endpoint; the page renders the same
// whether the installation has a hundred alerts or a million.
// The window's "now" anchor advances in 5-minute steps: fine-grained enough that a
// page left open stays honest, coarse enough that the query key (and cache) doesn't
// churn per render.
const NOW_BUCKET_MS = 5 * 60 * 1000;

const AlertInsights = () => {
	const [preset, setPreset] = useState('7d');
	const [scopeDashboard, setScopeDashboard] = useState<Dashboard | null>(null);
	const [tagKey, setTagKey] = useState<string | null>(null);
	const scope: AnalyticsScope = {
		filters: scopeDashboard?.filters,
		search: scopeDashboard?.query || undefined,
		expression: scopeDashboard?.expression || undefined,
		// The tag key rides the same request: the response then carries tagInsights
		// computed under the SAME window and dashboard scope as everything else.
		tagKey: tagKey ?? undefined,
	};
	const [nowBucket, setNowBucket] = useState(() => Math.floor(Date.now() / NOW_BUCKET_MS) * NOW_BUCKET_MS);
	useEffect(() => {
		const roll = () => setNowBucket(Math.floor(Date.now() / NOW_BUCKET_MS) * NOW_BUCKET_MS);
		// Align the first tick to the next bucket boundary, then tick every bucket. Without
		// this the interval fires at mount+5min, so "Today" could lag the midnight rollover.
		let interval: number | undefined;
		const msToBoundary = NOW_BUCKET_MS - (Date.now() % NOW_BUCKET_MS);
		const timeout = window.setTimeout(() => {
			roll();
			interval = window.setInterval(roll, NOW_BUCKET_MS);
		}, msToBoundary);
		return () => {
			window.clearTimeout(timeout);
			if (interval !== undefined) window.clearInterval(interval);
		};
	}, []);
	const from = useMemo(() => {
		if (preset === 'today') {
			// Start of the current LOCAL day → now (a short window, so the server buckets
			// it hourly). Re-anchors with nowBucket, so it rolls over at local midnight.
			const midnight = new Date(nowBucket);
			midnight.setHours(0, 0, 0, 0);
			return midnight.toISOString();
		}
		const hours = TIME_PRESETS.find((p) => p.key === preset)?.hours ?? null;
		return hours === null ? null : new Date(nowBucket - hours * 60 * 60 * 1000).toISOString();
	}, [preset, nowBucket]);

	const { data, isLoading, isError, isFetching } = useAlertAnalytics(from, scope);

	return (
		<DashboardLayout>
			<div className="container mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6">
				<div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
					<div>
						<div className="flex items-center gap-2">
							<BarChart3 className="h-6 w-6 text-muted-foreground" />
							<h1 className="text-2xl font-semibold tracking-tight">Insights</h1>
						</div>
						<p className="mt-1 text-sm text-muted-foreground">
							How your alerts behave over time — volume, peak hours, restore times and the alerts that
							keep coming back.
						</p>
					</div>
					<div className="flex flex-col items-end gap-2">
						<div className="flex flex-wrap items-center gap-2">
							<DashboardScopePicker
								selectedId={scopeDashboard?.id ?? null}
								onSelect={setScopeDashboard}
							/>
							<div className="flex items-center rounded-lg border border-border p-0.5">
								{TIME_PRESETS.map((option) => (
									<button
										key={option.key}
										type="button"
										onClick={() => setPreset(option.key)}
										aria-pressed={preset === option.key}
										className={cn(
											'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
											preset === option.key
												? 'bg-primary text-primary-foreground'
												: 'text-muted-foreground hover:text-foreground'
										)}
									>
										{option.label}
									</button>
								))}
							</div>
						</div>
					</div>
				</div>

				{isLoading ? (
					<div className="flex items-center justify-center gap-2 py-24 text-sm text-muted-foreground">
						<Loader2 className="h-4 w-4 animate-spin" /> Crunching the history…
					</div>
				) : isError ? (
					<div className="py-24 text-center text-sm text-destructive">Failed to load analytics</div>
				) : data ? (
					<Tabs defaultValue="overview">
						<TabsList>
							<TabsTrigger value="overview">Overview</TabsTrigger>
							<TabsTrigger value="reliability">Reliability</TabsTrigger>
							<TabsTrigger value="byName">By alert</TabsTrigger>
							<TabsTrigger value="tags">Tags</TabsTrigger>
						</TabsList>

						<TabsContent value="overview" className="mt-4 space-y-4">
							<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
								<KpiCard
									label="Alert episodes"
									value={String(data.overview.totalEpisodes.value)}
									rawValue={data.overview.totalEpisodes.value}
									rawPrevious={data.overview.totalEpisodes.previous}
									upIsGood={false}
									hint="Firing episodes started in the window"
									icon={<Flame className="h-3.5 w-3.5" />}
								/>
								<KpiCard
									label="Resolved"
									value={String(data.overview.resolvedInRange.value)}
									rawValue={data.overview.resolvedInRange.value}
									rawPrevious={data.overview.resolvedInRange.previous}
									upIsGood={true}
									hint="Resolutions in the window"
									icon={<CheckCircle2 className="h-3.5 w-3.5" />}
								/>
								<KpiCard
									label="Firing now"
									value={String(data.overview.firingNow)}
									hint={`${data.overview.silencedNow} silenced or muted`}
									icon={<Flame className="h-3.5 w-3.5" />}
								/>
								<KpiCard
									label="Noise ratio"
									value={formatPercent(data.overview.noiseRatio)}
									hint="Active alerts currently suppressed"
									icon={<BellOff className="h-3.5 w-3.5" />}
								/>
							</div>
							<VolumeAreaChart data={data.overview.volumeByDay} granularity={data.range.granularity} />
							<div className="grid gap-4 lg:grid-cols-2">
								<HourBarChart data={data.overview.volumeByHour} />
								<WeekdayBarChart data={data.overview.volumeByWeekday} />
							</div>
							<div className="grid gap-4 lg:grid-cols-2">
								<SeverityDonut data={data.overview.severity} />
								<TopList
									title="Top responders"
									hint="Alert actions by user in the window"
									items={data.overview.topResponders}
								/>
							</div>
							<div className="grid gap-4 lg:grid-cols-2">
								<TopList
									title="Top alerts"
									hint="Most frequent alert names in the window"
									items={data.overview.topAlertNames}
								/>
								<TopList
									title="Common tags"
									hint="Most frequent tag values across alerting alerts"
									items={data.overview.topTags}
								/>
							</div>
						</TabsContent>

						<TabsContent value="reliability" className="mt-4">
							<ReliabilityTab reliability={data.reliability} granularity={data.range.granularity} />
						</TabsContent>

						<TabsContent value="byName" className="mt-4">
							<ByNameTab rows={data.byName} />
						</TabsContent>

						<TabsContent value="tags" className="mt-4">
							<TagResearchTab
								availableTagKeys={data.overview.availableTagKeys}
								selectedKey={tagKey}
								onSelectKey={setTagKey}
								insights={data.tagInsights}
								isFetching={isFetching}
								granularity={data.range.granularity}
							/>
						</TabsContent>
					</Tabs>
				) : null}
			</div>
		</DashboardLayout>
	);
};

export default AlertInsights;
