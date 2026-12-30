import { useSearchParams } from 'react-router-dom';
import { DashboardLayout } from '@/components/DashboardLayout';
import { FilterSidebar } from '@/components/shared';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useDashboard } from '@/context/useDashboard';
import { deserializeTimeRange, readLegacySeverityColors, serializeTimeRange } from '@/context/DashboardContext.utils';
import { FilterChange, diffFilterChanges, splitOwnerPaneCounts } from './Alerts.utils';
import { ViewNotice, ViewNoticeAction } from './ViewNotice';
import {
	useAlertFacets,
	useAlertGroupSummaries,
	useAlertMatchCount,
	useAlerts,
	useBulkAlertAction,
	useResolvedAlerts,
	useMarkAlertRead,
} from '@/hooks/queries/alerts';
import { IncidentDialog } from './IncidentDialog';
import { IncidentPanel } from './IncidentPanel';
import {
	useCreateDashboard,
	useDeleteDashboard,
	useGetDashboards,
	useUpdateDashboard,
} from '@/hooks/queries/dashboards';
import { CreateDashboardInput, Dashboard } from '@/hooks/queries/dashboards/dashboards.types';
import { useToast } from '@/hooks/use-toast';
import { useUsers } from '@/hooks/queries/users';
import { AlertFacetsResponse } from '@/lib/api';
import { ACTIVE_ALERTS_POLL_MS, GROUPED_ALERTS_POLL_MS } from '@/lib/pollIntervals';
import { pluralize } from '@/lib/text';
import { getCurrentUser } from '@/lib/auth';
import { isPlaygroundMode } from '@/lib/playground';
import { cn } from '@/lib/utils';
import {
	AiFilterResult,
	Alert,
	RED_STATE_EXPRESSION,
	AUTO_FIX_RESOLVE_REFUSED,
	isAutoFixed,
	IncidentSummary,
} from '@OpsiMate/shared';
import {
	Bell,
	BellOff,
	CheckCircle2,
	ChevronDown,
	Download,
	Filter,
	FoldHorizontal,
	LayoutList,
	Maximize2,
	Minimize2,
	Search,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertsDisplayMenu, AlertsFilterPanel } from '.';
import { describeExpressionText } from './AdvancedFilter/AdvancedFilter.utils';
import { AlertDetailsPanel } from './AlertDetails';
import { AlertsSelectionBar } from './AlertsSelectionBar';
import { ConfirmAlertActionDialog, PendingAlertAction } from './ConfirmAlertActionDialog';
import { AlertsTable } from './AlertsTable';
import { alertsByIdPreferringActive, alertsCsvFilename, alertsToCsv, resolveSelected } from './alertsCsv.utils';
import { AlertDragOverlay, dropId, IncidentDropTray, preferSpecificTargets } from './AlertDragAndDrop';
import { useAlertDragAndDrop } from './hooks/useAlertDragAndDrop';
import { DndContext, pointerWithin } from '@dnd-kit/core';
import { AssignmentPane } from './AssignmentPane';
import { VerticalSplit } from './VerticalSplit';
import { ACTIONS_COLUMN, COLUMN_LABELS } from './AlertsTable/AlertsTable.constants';
import { fitColumnWidths } from './AlertsTable/fitColumnWidths';
import { filterAlerts } from './AlertsTable/AlertsTable.utils';
import { aiFilterTimeRange } from './utils/aiFilter.utils';
import { areSilencedAlertsShown, toggleSilencedAlerts } from './utils/silenced.utils';
import { AlertTab, GroupStatus } from './AlertsTable/AlertsTable.types';
import { SearchBar } from './AlertsTable/SearchBar';
import { TimeFilter, createEmptyTimeRange } from './AlertsTable/TimeFilter';
import { resolveTimeRange } from './AlertsTable/TimeFilter/TimeFilter.utils';
import { TimeRange } from './AlertsTable/TimeFilter/TimeFilter.types';
import { DashboardHeader } from './DashboardHeader';
import { DashboardSettingsDrawer } from './DashboardSettingsDrawer';
import { SaveDashboardAsDialog, SaveDashboardAsValues } from './SaveDashboardAsDialog';
import {
	useAlertActions,
	useAlertTagKeys,
	useAlertsFiltering,
	useAlertsRefresh,
	useClickAwayDeselect,
	useColumnManagement,
	useExpandRows,
	useFilterPanelCollapsed,
	useFullScreen,
	useIncidentActions,
} from './hooks';

// Options for the alert-list picker (one dropdown instead of three toggle buttons);
// per-tab counts come from the filtered lists at render time.
const ALERT_TAB_OPTIONS = [
	{ value: AlertTab.Active, label: 'Active', Icon: Bell },
	{ value: AlertTab.Resolved, label: 'Resolved', Icon: CheckCircle2 },
	{ value: AlertTab.All, label: 'All', Icon: LayoutList },
] as const;

// One page of server-filtered alerts; views under this size (the overwhelmingly common
// case — real deployments run 1-3k active) load completely and every client-side
// behavior — grouping, sorting, select-all — is exactly what it was before server-side
// querying existed. 1000 is the server schema's max, and it's near-free on the wire
// (~33KB gzipped, ~50ms measured at 10k alerts); bigger pages also mean FEWER poll
// requests for deep scrollers, since every loaded page refetches on each poll.
const SERVER_PAGE_SIZE = 1000;

// How many added filters the notice spells out before collapsing the rest into
// "+N more". Keeps the strip to one line on a narrow pane without hiding that more
// filters are on.
const MAX_NAMED_FILTERS = 3;

// Grouped views up to this size load whole (complete client-side grouping, the original
// UX). Above it — resolved tabs holding 50-60k in real deployments — rows page in like a
// flat view while group headers read TRUE totals from the server summaries endpoint.
const GROUP_LOAD_ALL_MAX = 5000;

// Rolling presets re-anchor to "now" continuously; a raw resolved window in the query
// would mint a new cache key every tick. Rounding the window OUTWARD to the minute keeps
// the key stable for a minute at a time while the server window stays a superset — the
// client pipeline narrows to the exact rolling window on top. A preset has no end
// (resolveTimeRange), so only `from` is ever rounded for one; `to` is a custom range's.
const toCoarseWindow = (timeRange: TimeRange | undefined) => {
	if (!timeRange) return { from: null, to: null };
	const resolved = resolveTimeRange(timeRange);
	const floorMinute = (d: Date) => new Date(Math.floor(d.getTime() / 60000) * 60000);
	const ceilMinute = (d: Date) => new Date(Math.ceil(d.getTime() / 60000) * 60000);
	return {
		from: resolved.from ? floorMinute(resolved.from).toISOString() : null,
		to: resolved.to ? ceilMinute(resolved.to).toISOString() : null,
	};
};

// The All view describes active + resolved together: counts add, tag keys union.
const mergeFacetsResponses = (a?: AlertFacetsResponse, b?: AlertFacetsResponse): AlertFacetsResponse | undefined => {
	if (!a || !b) return a ?? b;
	const facets: Record<string, Record<string, number>> = {};
	for (const field of new Set([...Object.keys(a.facets), ...Object.keys(b.facets)])) {
		const merged: Record<string, number> = { ...a.facets[field] };
		for (const [value, count] of Object.entries(b.facets[field] ?? {})) {
			merged[value] = (merged[value] ?? 0) + count;
		}
		facets[field] = merged;
	}
	const tagKeys = new Map<string, { key: string; label: string; values: Set<string> }>();
	for (const tk of [...a.tagKeys, ...b.tagKeys]) {
		const entry = tagKeys.get(tk.key) ?? { key: tk.key, label: tk.label, values: new Set<string>() };
		tk.values.forEach((v) => entry.values.add(v));
		tagKeys.set(tk.key, entry);
	}
	return {
		facets,
		total: a.total + b.total,
		silencedTotal: a.silencedTotal + b.silencedTotal,
		tagKeys: Array.from(tagKeys.values())
			.map((e) => ({ key: e.key, label: e.label, values: Array.from(e.values).sort() }))
			.sort((x, y) => x.label.localeCompare(y.label)),
	};
};

const Alerts = () => {
	const { toast } = useToast();
	const { data: dashboards = [], isPending: dashboardsPending, isError: dashboardsFailed } = useGetDashboards();
	const createDashboardMutation = useCreateDashboard();
	const updateDashboardMutation = useUpdateDashboard();
	const deleteDashboardMutation = useDeleteDashboard();

	const {
		dashboardState,
		isDirty,
		initialState,
		updateDashboardField,
		markAsClean,
		resetDashboard,
		setShowUnsavedChangesDialog,
		setPendingNavigation,
		setInitialState,
	} = useDashboard();

	// The Resolved and All VIEWS run with the status filter suspended — not deleted
	// (see the view notes below). The SERVER query always uses the suspended record:
	// it's the superset of all three views, so one active query serves them all and the
	// client pipeline narrows by status exactly as it always has.
	const statusSuspendedFilters = useMemo(() => {
		const { status: _status, ['!status']: _notStatus, ...rest } = dashboardState.filters;
		return rest;
	}, [dashboardState.filters]);

	// Sort drives the server query: the loaded page is the top-N under this sort across
	// ALL matching alerts, so sorting by severity surfaces the most critical in the whole
	// dataset — not a reorder of the newest 500. Kept as view-local state (not a dashboard
	// field) so changing it doesn't dirty the dashboard, matching the prior behaviour.
	const [alertSort, setAlertSort] = useState<{ field: string; dir: 'asc' | 'desc' }>({
		field: 'startsAt',
		dir: 'desc',
	});

	// Grouping needs the WHOLE matching set, or headers count only the loaded page — a
	// user grouping by severity must see 3,332 criticals, not "the 166 that happened to
	// load". So when a group-by is active the query drops its limit and the server returns
	// every matching alert (filtered/searched/time-bounded), which the client groups
	// exactly as it always did. Flat views keep the page limit and infinite-scroll.
	const [activeTab, setActiveTab] = useState<AlertTab>(AlertTab.Active);

	// Deep links. `?expression=…` sets the advanced filter on top of the current view.
	// `?view=emergency` (the red-state banner's Open button) must show every firing
	// emergency whatever the person was looking at, so it also selects the Active view
	// and clears the filters, the search and the time window that would otherwise hide
	// them; the draft's other settings (columns, grouping) stay, and the view notice
	// offers to undo the filter change. Applied once, then removed from the URL so a
	// reload or a shared link does not keep re-applying it over later changes.
	const [searchParams, setSearchParams] = useSearchParams();
	const linkedExpression = searchParams.get('expression');
	const linkedView = searchParams.get('view');
	useEffect(() => {
		if (linkedExpression === null && linkedView === null) return;
		if (linkedView === 'emergency') {
			setActiveTab(AlertTab.Active);
			handleSelectAlerts([]);
			updateDashboardField('filters', {});
			updateDashboardField('query', '');
			updateDashboardField('timeRange', { from: null, to: null, preset: null });
			updateDashboardField('expression', RED_STATE_EXPRESSION);
		} else if (linkedExpression !== null && linkedExpression.trim() !== '') {
			updateDashboardField('expression', linkedExpression.trim());
		}
		const next = new URLSearchParams(searchParams);
		next.delete('expression');
		next.delete('view');
		setSearchParams(next, { replace: true });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [linkedExpression, linkedView]);

	const isGrouping = dashboardState.groupBy.length > 0;

	// Grouping loads the WHOLE matching set, but only for the list you're actually
	// looking at. Active alerts number in the thousands; resolved can be 50-60k, so
	// pulling all resolved to group the active tab would be a huge wasted download.
	// Active data feeds the Active and All views; resolved data feeds Resolved and All.
	// The non-viewed list stays a cheap one-page fetch — enough for its tab-dropdown count
	// (the response carries the true total regardless of limit) and a ready first page.
	// Both queries already honor the time range, so narrowing the window trims what a
	// grouped view has to load.
	const activeViewed = activeTab === AlertTab.Active || activeTab === AlertTab.All;
	const resolvedViewed = activeTab === AlertTab.Resolved || activeTab === AlertTab.All;

	// Last-known per-list totals (Infinity = not yet known). Written after the queries
	// below resolve; their arrival re-renders, so the next render reads fresh values.
	const lastActiveTotal = useRef(Number.POSITIVE_INFINITY);
	const lastResolvedTotal = useRef(Number.POSITIVE_INFINITY);

	// The ONE clock for rolling windows. toCoarseWindow rounds to the minute so cache
	// keys stay stable for a minute at a time — but nothing ever re-ran this memo, so
	// the resolved window was actually frozen at the last filter/sort interaction and
	// every server total slowly aged. Ticking once a minute delivers what the rounding
	// promised. Every count that must agree with the list (split panes, status-aware
	// tab count) derives its window from THIS query, never resolves its own.
	const isRollingWindow = dashboardState.timeRange?.preset != null && dashboardState.timeRange.preset !== 'custom';
	const [windowTick, setWindowTick] = useState(0);
	useEffect(() => {
		if (!isRollingWindow) return;
		// Aligned to the minute boundary, not to mount time: toCoarseWindow quantizes
		// to the minute, so a free-running interval started at :59 would keep serving
		// the old bucket for most of the next minute. First tick at the boundary, then
		// every minute on the minute.
		let interval: ReturnType<typeof setInterval> | undefined;
		const untilNextMinute = 60000 - (Date.now() % 60000);
		const align = setTimeout(() => {
			setWindowTick((t) => t + 1);
			interval = setInterval(() => setWindowTick((t) => t + 1), 60 * 1000);
		}, untilNextMinute);
		return () => {
			clearTimeout(align);
			if (interval) clearInterval(interval);
		};
	}, [isRollingWindow]);

	// The alert open in the details panel; declared here because the resolved query
	// below depends on it.
	const [selectedAlert, setSelectedAlert] = useState<Alert | null>(null);

	const baseQuery = useMemo(() => {
		const window = toCoarseWindow(dashboardState.timeRange);
		return {
			filters: statusSuspendedFilters,
			expression: dashboardState.expression || undefined,
			from: window.from,
			to: window.to,
			search: dashboardState.query || undefined,
			sort: alertSort.field,
			dir: alertSort.dir,
		};
		// windowTick re-anchors rolling presets to the current minute.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [
		statusSuspendedFilters,
		dashboardState.expression,
		dashboardState.timeRange,
		dashboardState.query,
		alertSort,
		windowTick,
	]);

	// Load-all is gated on the last-known total staying under GROUP_LOAD_ALL_MAX: page
	// one's response carries the total (regardless of limit), and when it's small enough
	// the query re-keys to unlimited and grouping is complete — the original UX, at the
	// cost of one extra fetch when grouping turns on. Totals above the threshold keep
	// paging; the summaries endpoint supplies true header counts instead. Unknown totals
	// (first render) page conservatively.
	const activeGroupLoadAll = isGrouping && activeViewed && lastActiveTotal.current <= GROUP_LOAD_ALL_MAX;
	const resolvedGroupLoadAll = isGrouping && resolvedViewed && lastResolvedTotal.current <= GROUP_LOAD_ALL_MAX;

	const activeQuery = useMemo(
		() => ({ ...baseQuery, limit: activeGroupLoadAll ? undefined : SERVER_PAGE_SIZE }),
		[baseQuery, activeGroupLoadAll]
	);

	// The active list's ACTUAL poll cadence, shared with every count that must stay in
	// step with it (split panes, status-aware tab count). Grouping slows the list to
	// GROUPED_ALERTS_POLL_MS; counts polling faster than the list would race ahead of the rows
	// they describe — the exact desync this file just removed.
	const activeListPollMs = isGrouping && activeViewed ? GROUPED_ALERTS_POLL_MS : ACTIVE_ALERTS_POLL_MS;

	const {
		data: alerts = [],
		total: activeTotal,
		isLoading,
		refetch,
		isFetching: isFetchingActive,
		isError: isErrorActive,
		fetchNextPage: fetchMoreActive,
		hasNextPage: hasMoreActive,
	} = useAlerts(activeQuery, { refetchIntervalMs: activeListPollMs });
	// A tab that does not show resolved alerts asks for one row: the response still
	// carries the true total for the tab dropdown, and the Active tab's first paint no
	// longer downloads a page of resolved alerts nobody is looking at. The exception is
	// an open details panel whose alert has left the active list (it resolved, or was
	// deleted): the panel decides "active or resolved" by looking the id up in the
	// resolved rows, so that page is fetched whole until the panel closes.
	const openAlertLeftActive =
		selectedAlert !== null && !isLoading && !alerts.some((alert) => alert.id === selectedAlert.id);
	const resolvedQuery = useMemo(
		() => ({
			...baseQuery,
			limit: resolvedGroupLoadAll ? undefined : resolvedViewed || openAlertLeftActive ? SERVER_PAGE_SIZE : 1,
		}),
		[baseQuery, resolvedGroupLoadAll, resolvedViewed, openAlertLeftActive]
	);

	const {
		data: resolvedAlerts = [],
		total: resolvedTotal,
		isLoading: isLoadingResolved,
		refetch: refetchResolved,
		isFetching: isFetchingResolved,
		isError: isErrorResolved,
		fetchNextPage: fetchMoreResolved,
		hasNextPage: hasMoreResolved,
	} = useResolvedAlerts(resolvedQuery, {
		// Viewed, the resolved list polls like the active one; off-screen it keeps its
		// slow cadence (the one-row count above). Grouping slows it like the active list.
		refetchIntervalMs:
			isGrouping && resolvedViewed ? GROUPED_ALERTS_POLL_MS : resolvedViewed ? ACTIVE_ALERTS_POLL_MS : undefined,
	});
	lastActiveTotal.current = activeTotal;
	lastResolvedTotal.current = resolvedTotal;

	// True group-header counts for grouped views too large to load whole.
	//
	// Filters must match what the TAB actually renders: the Active view narrows rows by
	// the full filter record (status included), so its summaries query the full record
	// too — a suspended-status summary would count statuses the table excludes. The All
	// view (and Resolved) render with status suspended, so those summaries stay on the
	// suspended record.
	//
	// The All view renders ONE tree over both lists, so when it needs an override at
	// all, BOTH lists' summaries are fetched — merging only the paged side would
	// undercount buckets that exist in both lists.
	const allNeedsSummaries = activeTab === AlertTab.All && (!activeGroupLoadAll || !resolvedGroupLoadAll);
	const activeSummaryQuery = useMemo(
		() => (activeTab === AlertTab.Active ? { ...baseQuery, filters: dashboardState.filters } : baseQuery),
		[activeTab, baseQuery, dashboardState.filters]
	);
	const activeSummaries = useAlertGroupSummaries(dashboardState.groupBy, activeSummaryQuery, {
		enabled: isGrouping && ((activeTab === AlertTab.Active && !activeGroupLoadAll) || allNeedsSummaries),
	});
	const resolvedSummaries = useAlertGroupSummaries(dashboardState.groupBy, baseQuery, {
		resolved: true,
		enabled: isGrouping && ((activeTab === AlertTab.Resolved && !resolvedGroupLoadAll) || allNeedsSummaries),
	});

	// The tab's summary map for header overrides. The All view renders one tree over
	// active+resolved rows, so its buckets are the SUM of both lists' summaries.
	const groupSummaryByKey = useMemo(() => {
		if (!isGrouping) return undefined;
		const onAll = activeTab === AlertTab.All;
		const anyPagedOnAll = onAll && (!activeGroupLoadAll || !resolvedGroupLoadAll);
		const wantActive = anyPagedOnAll || (activeTab === AlertTab.Active && !activeGroupLoadAll);
		const wantResolved = anyPagedOnAll || (activeTab === AlertTab.Resolved && !resolvedGroupLoadAll);
		if (!wantActive && !wantResolved) return undefined;
		const merged = new Map<string, { count: number; status: GroupStatus }>();
		const precedence: GroupStatus[] = ['firing', 'muted', 'resolved', 'silenced'];
		const fold = (map?: Map<string, { count: number; status: GroupStatus }>) => {
			map?.forEach((node, key) => {
				const existing = merged.get(key);
				if (!existing) {
					merged.set(key, { count: node.count, status: node.status });
				} else {
					merged.set(key, {
						count: existing.count + node.count,
						status:
							precedence.indexOf(node.status) < precedence.indexOf(existing.status)
								? node.status
								: existing.status,
					});
				}
			});
		};
		if (wantActive) fold(activeSummaries.byKey);
		if (wantResolved) fold(resolvedSummaries.byKey);
		return merged.size > 0 ? merged : undefined;
	}, [
		isGrouping,
		activeTab,
		activeGroupLoadAll,
		resolvedGroupLoadAll,
		activeSummaries.byKey,
		resolvedSummaries.byKey,
	]);

	const [selectedAlerts, setSelectedAlerts] = useState<Alert[]>([]);
	// "Select all N matching" scope: when armed, bulk actions act on EVERY alert matching
	// the Active view's query — resolved server-side against the full dataset — not just
	// the loaded selection. Any change to the selection or to what the view shows drops
	// the flag: the N the user confirmed is no longer what the query means.
	const [allMatchingSelected, setAllMatchingSelected] = useState(false);
	const handleSelectAlerts = (next: Alert[]) => {
		setSelectedAlerts(next);
		setAllMatchingSelected(false);
	};
	useEffect(() => {
		setAllMatchingSelected(false);
	}, [activeTab, dashboardState.filters, dashboardState.expression, dashboardState.query, dashboardState.timeRange]);
	// A press on empty space lets the selection go (and closes the details), like a plain
	// click took it: see useClickAwayDeselect for what counts as "away".
	useClickAwayDeselect({
		active: selectedAlerts.length > 0 || selectedAlert !== null,
		onClickAway: () => {
			handleSelectAlerts([]);
			setSelectedAlert(null);
		},
	});
	const [showDashboardSettings, setShowDashboardSettings] = useState(false);
	const [showSaveAs, setShowSaveAs] = useState(false);
	const [pendingAction, setPendingAction] = useState<PendingAlertAction | null>(null);
	// Both toolbar toggles live in the dashboard, so a saved dashboard reproduces the view
	// the user actually works with; the draft state is persisted per-browser meanwhile.
	const { splitByAssignment, severityColors } = dashboardState;
	const { expandRows, toggleExpandRows } = useExpandRows();
	const { filterPanelCollapsed, toggleFilterPanelCollapsed } = useFilterPanelCollapsed();
	// Full screen: the toolbar and the table (and the details panel) are all that's left.
	const { fullScreen, toggleFullScreen } = useFullScreen();

	const allAlerts = useMemo(() => [...alerts, ...resolvedAlerts], [alerts, resolvedAlerts]);
	// Members of an open incident resolve to alert objects through this (loaded rows
	// only; the panel notes how many members the current view has not fetched).
	const loadedAlertsById = useMemo(() => new Map(allAlerts.map((a) => [a.id, a])), [allAlerts]);

	// Sidebar facets, tag keys and the silenced total come from the server, computed
	// over the RAW dataset — the loaded page is filtered, so deriving them from it
	// would shrink the sidebar to what's already visible. Three variants because each
	// view facets under its own effective filters. The client derivation stays as the
	// fallback (facets request in flight or failed).
	// Every variant carries the list's coarse window, so a count never disagrees with the
	// rows under it; the resolved counts are only fetched for a tab that shows resolved.
	// The advanced expression rides along: the sidebar then counts what the list under it
	// shows, the way it follows the window.
	const facetsWindow = useMemo(
		() => ({ from: baseQuery.from, to: baseQuery.to, expression: baseQuery.expression }),
		[baseQuery.from, baseQuery.to, baseQuery.expression]
	);
	const activeFacets = useAlertFacets(dashboardState.filters, facetsWindow);
	const suspendedActiveFacets = useAlertFacets(statusSuspendedFilters, facetsWindow);
	const resolvedFacets = useAlertFacets(statusSuspendedFilters, {
		...facetsWindow,
		resolved: true,
		enabled: resolvedViewed,
	});

	const clientTagKeys = useAlertTagKeys(allAlerts);
	const tagKeys = useMemo(() => {
		const active = activeFacets.data?.tagKeys;
		const resolved = resolvedFacets.data?.tagKeys;
		if (!active && !resolved) return clientTagKeys;
		const merged = new Map<string, { key: string; label: string; values: Set<string> }>();
		for (const tk of [...(active ?? []), ...(resolved ?? [])]) {
			const entry = merged.get(tk.key) ?? { key: tk.key, label: tk.label, values: new Set<string>() };
			tk.values.forEach((v) => entry.values.add(v));
			merged.set(tk.key, entry);
		}
		return Array.from(merged.values())
			.map((e) => ({ key: e.key, label: e.label, values: Array.from(e.values).sort() }))
			.sort((a, b) => a.label.localeCompare(b.label));
	}, [activeFacets.data?.tagKeys, resolvedFacets.data?.tagKeys, clientTagKeys]);

	const currentAlertData =
		activeTab === AlertTab.Active ? alerts : activeTab === AlertTab.Resolved ? resolvedAlerts : allAlerts;
	// Sync against both lists (not just the active tab's) so the details panel follows the
	// alert through resolve/unresolve transitions instead of freezing on its pre-action state.
	const syncedSelectedAlert = useMemo(() => {
		if (!selectedAlert) return null;
		const updatedAlert = allAlerts.find((alert) => alert.id === selectedAlert.id);
		return updatedAlert || selectedAlert;
	}, [selectedAlert, allAlerts]);

	const { isRefreshing: isRefreshingActive, handleManualRefresh: handleManualRefreshActive } = useAlertsRefresh(
		refetch,
		{ isFetching: isFetchingActive, isError: isErrorActive }
	);

	const { isRefreshing: isRefreshingResolved, handleManualRefresh: handleManualRefreshResolved } = useAlertsRefresh(
		refetchResolved,
		{ isFetching: isFetchingResolved, isError: isErrorResolved }
	);

	const isRefreshing =
		activeTab === AlertTab.Active
			? isRefreshingActive
			: activeTab === AlertTab.Resolved
				? isRefreshingResolved
				: isRefreshingActive || isRefreshingResolved;
	const handleManualRefresh =
		activeTab === AlertTab.Active
			? handleManualRefreshActive
			: activeTab === AlertTab.Resolved
				? handleManualRefreshResolved
				: () => {
						handleManualRefreshActive();
						handleManualRefreshResolved();
					};

	const { visibleColumns, columnOrder, handleColumnToggle, allColumnLabels } = useColumnManagement({
		tagKeys,
		visibleColumns: dashboardState.visibleColumns,
		columnOrder: dashboardState.columnOrder,
		onVisibleColumnsChange: (columns) =>
			updateDashboardField(
				'visibleColumns',
				columns.filter((col) => col !== ACTIONS_COLUMN)
			),
	});

	// Persist a user-arranged base-column order (tag columns follow the visible list).
	const handleColumnOrderChange = (columns: string[]) => {
		updateDashboardField(
			'columnOrder',
			columns.filter((col) => col !== ACTIONS_COLUMN)
		);
	};

	// Persist manually-dragged column widths; one commit per drag gesture (the table
	// keeps live drag state local), or {} from the reset entry.
	const handleColumnWidthsChange = (widths: Record<string, number>) => {
		updateDashboardField('columnWidths', widths);
	};

	// The view as it is on screen, in the shape the API stores — shared by Save (which
	// writes it over the open dashboard) and Save as (which writes it to a new one).
	const buildDashboardData = (): CreateDashboardInput => ({
		name: dashboardState.name || 'New Dashboard',
		type: dashboardState.type,
		description: dashboardState.description,
		filters: dashboardState.filters,
		// Persist the EFFECTIVE columns/order (what's rendered), not the raw state:
		// the raw state can be empty (render falls back to defaults) or missing the
		// injected severity / appended tag columns — saving it means the arrangement
		// on screen is not the arrangement that comes back on the next load.
		visibleColumns: visibleColumns.filter((col) => col !== ACTIONS_COLUMN),
		columnOrder: columnOrder.filter((col) => col !== ACTIONS_COLUMN),
		columnWidths: dashboardState.columnWidths,
		splitByAssignment: dashboardState.splitByAssignment,
		severityColors: dashboardState.severityColors,
		query: dashboardState.query,
		expression: dashboardState.expression || undefined,
		groupBy: dashboardState.groupBy,
		timeRange: serializeTimeRange(dashboardState.timeRange),
	});

	const handleSaveDashboard = async () => {
		const dashboardData = buildDashboardData();

		try {
			if (dashboardState.id) {
				await updateDashboardMutation.mutateAsync({
					id: dashboardState.id,
					...dashboardData,
				});
				markAsClean();
			} else {
				const result = await createDashboardMutation.mutateAsync(dashboardData);
				// The new id becomes part of the saved version too (see markAsClean).
				markAsClean(result?.id ? { id: result.id } : undefined);
			}
			toast({
				title: 'Dashboard saved',
				description: 'Your changes have been saved successfully.',
			});
		} catch {
			toast({
				title: 'Error saving dashboard',
				description: 'Failed to save dashboard changes',
				variant: 'destructive',
			});
		}
	};

	// Save as: the current view (unsaved changes included) becomes a NEW dashboard and
	// the page switches to it, clean. The dashboard it came from is not touched, so its
	// last saved version is exactly what the user left there — the whole point of the
	// feature. Only the id/name/description differ from the on-screen state, so the
	// switch is a plain re-baseline rather than a reload.
	const handleSaveDashboardAs = async ({ name, description }: SaveDashboardAsValues) => {
		try {
			const result = await createDashboardMutation.mutateAsync({ ...buildDashboardData(), name, description });
			if (!result?.id) throw new Error('No dashboard id returned');
			setInitialState({ ...dashboardState, id: result.id, name, description });
			setShowSaveAs(false);
			toast({
				title: 'Dashboard created',
				description: `Saved the current view as "${name}". "${dashboardState.name || 'New Dashboard'}" was left unchanged.`,
			});
		} catch (err) {
			toast({
				title: 'Error saving dashboard',
				description: err instanceof Error ? err.message : 'Failed to create the new dashboard',
				variant: 'destructive',
			});
		}
	};

	const handleFilterChange = (newFilters: Record<string, string[]>) => {
		updateDashboardField('filters', newFilters);
	};

	// The AI translation REPLACES the current view (the phrase describes the complete
	// desired state) — landing as ordinary chips/search/time controls the user can
	// adjust, which is the whole trust story of this feature.
	const applyAiFilter = (result: AiFilterResult) => {
		// A selection made under the old view must not survive into the new one (it
		// also feeds the bulk-actions gate).
		handleSelectAlerts([]);
		updateDashboardField('filters', result.filters);
		updateDashboardField('query', result.search ?? '');
		updateDashboardField('expression', result.expression ?? '');
		updateDashboardField('timeRange', aiFilterTimeRange(result));
	};

	// Scope of "apply to all N matching": the Active view's FULL query — the complete
	// filter record (status included, exactly what narrows the rows the user sees), the
	// time window and the search — which the server resolves against the whole dataset.
	// Built as a FUNCTION so the mutation resolves the rolling window at action time: a
	// memo would freeze "last 15 minutes" at mount (the preset's object identity never
	// changes) and a selection left open for an hour would act on an hour-stale window.
	const buildBulkScopeQuery = () => {
		const window = toCoarseWindow(dashboardState.timeRange);
		return {
			filters: dashboardState.filters,
			expression: dashboardState.expression || undefined,
			from: window.from ?? undefined,
			to: window.to ?? undefined,
			search: dashboardState.query || undefined,
		};
	};
	// The count query needs a STABLE object for its key, so it memoizes — with a slow
	// tick re-resolving the rolling window, keeping the displayed N within a minute of
	// what the action would do. The tick only runs while an open selection consumes the
	// count. (The split-by-owner panes no longer ride this clock — they derive their
	// window from baseQuery, so they can never disagree with the list total about
	// which "now" they describe.)
	const bulkCountEnabled = activeTab === AlertTab.Active && selectedAlerts.length > 0;
	const splitCountsEnabled = splitByAssignment === true && activeTab === AlertTab.Active;
	const [bulkWindowTick, setBulkWindowTick] = useState(0);
	useEffect(() => {
		if (!bulkCountEnabled) return;
		const timer = setInterval(() => setBulkWindowTick((t) => t + 1), 30 * 1000);
		return () => clearInterval(timer);
	}, [bulkCountEnabled]);
	const bulkCountQuery = useMemo(
		() => buildBulkScopeQuery(),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[
			dashboardState.filters,
			dashboardState.expression,
			dashboardState.timeRange,
			dashboardState.query,
			bulkWindowTick,
		]
	);
	const bulkMatchCount = useAlertMatchCount(bulkCountQuery, bulkCountEnabled);

	// True totals for the split-by-owner panes. The loaded page splits 500 rows into
	// "assigned 200 / unassigned 300" — a lie when thousands match — so each pane's count
	// comes from a limit-1 server query over the SAME full view query, constrained by
	// owner ('Unassigned' is the engine's display value for ownerless alerts; !owner
	// excludes it). Only fetched while the split view is on — and only while no explicit
	// owner filter is set: the filter record can't express an intersection on the same
	// key, so the pane constraint would REPLACE the user's owner filter and the header
	// would count alerts the pane doesn't display. Under an explicit owner filter the
	// panes fall back to loaded counts, which do match the displayed rows.
	const hasExplicitOwnerFilter =
		(dashboardState.filters.owner?.length ?? 0) > 0 || (dashboardState.filters['!owner']?.length ?? 0) > 0;
	const paneCountsEnabled = splitCountsEnabled && !hasExplicitOwnerFilter;
	// The FULL filter record over baseQuery's window: what the split panes actually
	// render (they narrow by status client-side), anchored to the same resolved window
	// as the list — a pane count must never freeze a different "now" than the total it
	// sits next to.
	const fullRecordCountQuery = useMemo(
		() => ({
			filters: dashboardState.filters,
			expression: dashboardState.expression || undefined,
			from: baseQuery.from ?? undefined,
			to: baseQuery.to ?? undefined,
			search: dashboardState.query || undefined,
		}),
		[dashboardState.filters, dashboardState.expression, baseQuery.from, baseQuery.to, dashboardState.query]
	);
	// ONE request for BOTH panes (grouped by owner), polled at the list's own 5s
	// cadence: the two headers can no longer disagree with each other, and against the
	// list they are at most one poll apart instead of three independent queries
	// describing three different moments.
	const paneSummaries = useAlertGroupSummaries(['owner'], fullRecordCountQuery, {
		enabled: paneCountsEnabled,
		refetchIntervalMs: activeListPollMs,
	});
	// Read through the enabled gate: a disabled query can still surface stale placeholder
	// data from before the split view was turned on.
	const paneCounts = paneCountsEnabled ? splitOwnerPaneCounts(paneSummaries.groups) : undefined;
	const unassignedTotal = paneCounts?.unassigned;
	const assignedTotal = paneCounts?.assigned;

	// The baseline the notice measures against: the SAVED dashboard's own filters, read
	// from the dashboards list rather than from initialState. initialState is restored
	// from the persisted draft on reload, so it would carry the user's unsaved filters
	// too and the notice would vanish after a refresh — the one moment a reminder of
	// "this view is narrowed" is most useful. With no dashboard open (a fresh draft),
	// the baseline is empty and every filter counts as added.
	const savedDashboard = useMemo(
		() => (dashboardState.id ? dashboards.find((d) => String(d.id) === String(dashboardState.id)) : undefined),
		[dashboards, dashboardState.id]
	);
	const savedFilters = savedDashboard?.filters ?? {};
	// With a dashboard open, the baseline is unknown until its record arrives. Showing
	// the notice then would report the dashboard's OWN filters as newly added, and its
	// action would "restore" them to {} — wiping the user's view with no way back from
	// the notice. Stay silent for that beat instead.
	const baselineReady = !dashboardState.id || (!dashboardsPending && savedDashboard !== undefined);

	// On the Resolved and All tabs the status filter is SUSPENDED (see
	// statusSuspendedFilters), so a status value the user picked is not narrowing the
	// table there. Announcing it would be a lie, and undoing it would silently change
	// the Active view from a tab that never showed its effect — so those tabs diff the
	// suspended record, and the undo below preserves the status entries untouched.
	const noticeFilters =
		activeViewed && activeTab === AlertTab.Active ? dashboardState.filters : statusSuspendedFilters;
	const noticeSavedFilters = useMemo(() => {
		if (activeViewed && activeTab === AlertTab.Active) return savedFilters;
		// Compare like with like: with status suspended on this tab, a saved status
		// filter isn't applied either, so counting it as "removed" would be noise.
		const { status: _status, ['!status']: _notStatus, ...rest } = savedFilters;
		return rest;
	}, [activeViewed, activeTab, savedFilters]);
	const filterChanges = useMemo(
		() => (baselineReady ? diffFilterChanges(noticeFilters, noticeSavedFilters) : []),
		[baselineReady, noticeFilters, noticeSavedFilters]
	);
	const hasSavedFilters = useMemo(
		() => Object.values(savedFilters).some((values) => (values?.length ?? 0) > 0),
		[savedFilters]
	);
	// Undo restores the saved record, but only for what the notice actually described:
	// on a suspended-status tab the user's status choices stay exactly as they were.
	const undoFilterChanges = useCallback(() => {
		const statusSuspended = !(activeViewed && activeTab === AlertTab.Active);
		const restored: Record<string, string[]> = { ...savedFilters };
		if (statusSuspended) {
			if (dashboardState.filters.status) restored.status = dashboardState.filters.status;
			if (dashboardState.filters['!status']) restored['!status'] = dashboardState.filters['!status'];
		}
		updateDashboardField('filters', restored);
	}, [activeViewed, activeTab, savedFilters, dashboardState.filters, updateDashboardField]);

	// allColumnLabels carries only the TAG columns' labels, so base fields need
	// COLUMN_LABELS too — without it the notice says "severity: Critical" while the
	// sidebar right next to it says "Severity".
	const describeChange = useCallback(
		(entry: FilterChange) => {
			const label = allColumnLabels[entry.field] ?? COLUMN_LABELS[entry.field] ?? entry.field;
			// Direction is carried by a sign rather than words: the line is capped at one
			// row, and "+"/"−" survive truncation better than "added"/"removed".
			const sign = entry.direction === 'added' ? '+' : '−';
			return `${sign}${label}${entry.excluded ? ' ≠ ' : ': '}${entry.value}`;
		},
		[allColumnLabels]
	);
	const namedChanges = useMemo(
		() => filterChanges.slice(0, MAX_NAMED_FILTERS).map(describeChange).join(', '),
		[filterChanges, describeChange]
	);
	const changeOverflow = Math.max(0, filterChanges.length - MAX_NAMED_FILTERS);
	// The hover text carries every one of them, since the visible line is capped.
	const changeSummary = useMemo(() => filterChanges.map(describeChange).join(', '), [filterChanges, describeChange]);
	const hasSearch = dashboardState.query.trim().length > 0;
	const hasExpression = dashboardState.expression.trim().length > 0;
	// One strip for every reason. Each still gets its own way out, so merging them
	// costs the user nothing but the second row.
	const noticeActions = useMemo(() => {
		const actions: ViewNoticeAction[] = [];
		if (hasSearch) actions.push({ label: 'Clear search', onClick: () => updateDashboardField('query', '') });
		if (hasExpression)
			actions.push({ label: 'Clear advanced filter', onClick: () => updateDashboardField('expression', '') });
		if (filterChanges.length > 0) {
			actions.push({
				label: hasSavedFilters ? 'Undo filter changes' : 'Clear filters',
				onClick: undoFilterChanges,
			});
		}
		return actions;
	}, [hasSearch, hasExpression, filterChanges.length, hasSavedFilters, undoFilterChanges, updateDashboardField]);

	// Derived from the filters themselves rather than tracked separately, so the button and
	// the sidebar's Status section always describe the same thing. The count comes from the
	// unfiltered active list — the point of the button is to reveal alerts the current
	// filters are hiding, so it has to say how many are out there.
	const silencedShown = areSilencedAlertsShown(dashboardState.filters);
	const silencedCount = activeFacets.data?.silencedTotal ?? alerts.filter((a) => a.isSilenced).length;

	const filteredAlerts = useAlertsFiltering(alerts, {
		filters: dashboardState.filters,
		timeRange: dashboardState.timeRange,
	});
	// Resolved: an active status like Firing/Silenced can never match resolved alerts,
	// so applying it would make the view silently empty. All: the tab's promise is
	// every alert regardless of status, so a status filter picked on Active must not
	// follow the user there — the stored filters stay intact and Active keeps applying
	// them (narrowing the suspended superset the server returned).
	const resolvedViewAlerts = useAlertsFiltering(resolvedAlerts, {
		filters: statusSuspendedFilters,
		timeRange: dashboardState.timeRange,
	});
	// Active alerts for the All view — same suspension, all statuses shown.
	const allViewActiveAlerts = useAlertsFiltering(alerts, {
		filters: statusSuspendedFilters,
		timeRange: dashboardState.timeRange,
	});

	// Split the active, filtered alerts by assignment for the side-by-side view.
	const unassignedAlerts = useMemo(() => filteredAlerts.filter((a) => !a.ownerId), [filteredAlerts]);
	const assignedAlerts = useMemo(() => filteredAlerts.filter((a) => !!a.ownerId), [filteredAlerts]);

	// Combined "All" view: active alerts followed by resolved ones tagged so each row can route
	// its own actions. resolvedIds lets shared callbacks tell which list an alert belongs to.
	const resolvedIds = useMemo(() => new Set(resolvedAlerts.map((a) => a.id)), [resolvedAlerts]);
	const filteredAllAlerts = useMemo(
		() => [...allViewActiveAlerts, ...resolvedViewAlerts.map((a) => ({ ...a, isResolved: true }))],
		[allViewActiveAlerts, resolvedViewAlerts]
	);

	// "Fit columns" (toolbar): the same measurement the table's handles use, over the rows
	// the selected tab shows under the current filters and search — on Active that is both
	// split panes together, since they share one width map.
	const { data: users = [] } = useUsers();
	const fitAllColumns = () => {
		const shown =
			activeTab === AlertTab.Resolved
				? resolvedViewAlerts
				: activeTab === AlertTab.All
					? filteredAllAlerts
					: filteredAlerts;
		updateDashboardField('columnWidths', {
			...dashboardState.columnWidths,
			...fitColumnWidths({
				alerts: filterAlerts(shown, dashboardState.query),
				columns: columnOrder.filter((column) => column !== ACTIONS_COLUMN && visibleColumns.includes(column)),
				columnLabels: { ...COLUMN_LABELS, ...allColumnLabels },
				users,
			}),
		});
	};

	const { handleSilenceAlert, handleUnsilenceAlert, handleDeleteAlert, handleUnresolveAlert } = useAlertActions();
	const markAlertReadMutation = useMarkAlertRead();
	const {
		incidentsById,
		selectedIncident,
		selectedIncidentId,
		openIncidentPanel,
		closeIncidentPanel,
		openDialog: openIncidentDialog,
		closeDialog: closeIncidentDialog,
		dialogTarget: incidentDialogTarget,
		handleDialogSubmit: handleIncidentDialogSubmit,
		isSubmitting: incidentSubmitting,
		ungroupIncident: handleUngroupIncident,
		removeAlertFromIncident: handleRemoveFromIncident,
		incidents,
		incidentsReady,
		addAlertsToIncident,
		removeAlertsFromIncidents,
		openCreateDialogFor,
	} = useIncidentActions({ selectedAlerts, onSelectAlerts: handleSelectAlerts, alertsById: loadedAlertsById });
	const alertDrag = useAlertDragAndDrop({
		selectedAlerts,
		onSelectAlerts: handleSelectAlerts,
		alertsById: loadedAlertsById,
		incidents,
		addAlertsToIncident,
		removeAlertsFromIncidents,
		openCreateDialogFor,
		// Defined further down (they need runBulkAction); only called when a drop lands.
		assignAlertsToMe: (alerts) => assignAlertsToMe(alerts),
		unassignAlerts: (alerts) => unassignAlerts(alerts),
		confirmUnassign: (alerts, dissolving) => confirmUnassign(alerts, dissolving),
	});
	const bulkAction = useBulkAlertAction();

	// Bulk actions run as ONE server request: over the explicit ids of the loaded
	// selection, or — when "all matching" is armed — over the view's query, resolved
	// server-side against the full dataset. The response counts drive the toast, so it
	// reports what actually happened rather than what the client hoped.
	const runBulkAction = async (
		vars: {
			action: 'silence' | 'unsilence' | 'resolve' | 'assignOwner' | 'comment';
			silencedUntil?: string | null;
			comment?: string;
			ownerId?: string | null;
		},
		labels: { title: string; verb: string },
		// Explicit targets (a drop) instead of the selection / the armed "all matching" scope.
		targets?: Alert[]
	) => {
		// The query is built HERE, not from a memo — the rolling window must be the one
		// the user is looking at when they confirm, not the one from when they selected.
		// One bulk action at a time: a second one started before the first settles could be
		// undone by the first one's rollback (on failure) or refetch (on success). The bar
		// disables its actions meanwhile; this also covers a confirm dialog left open.
		if (bulkAction.isPending) {
			toast({
				title: 'Previous action still running',
				description: 'Try again once it finishes.',
				variant: 'destructive',
			});
			return;
		}
		const scope = targets
			? { ids: targets.map((a) => a.id) }
			: allMatchingSelected
				? { query: buildBulkScopeQuery() }
				: { ids: selectedAlerts.map((a) => a.id) };
		// Cleared up front: the rows already show the change (optimistic), so a selection
		// bar still offering actions on them would invite a second request for the same ids.
		setSelectedAlerts([]);
		setAllMatchingSelected(false);
		try {
			const result = await bulkAction.mutateAsync({ ...vars, ...scope });
			toast(
				result.failed > 0
					? {
							title: `Partial ${labels.title.toLowerCase()}`,
							description: `${labels.verb} ${result.succeeded} of ${result.matched} alerts, ${result.failed} failed`,
							variant: 'destructive',
						}
					: {
							title: labels.title,
							description: `${labels.verb} ${result.succeeded} ${pluralize(result.succeeded, 'alert')}`,
						}
			);
		} catch (err) {
			toast({
				title: 'Bulk action failed',
				description: err instanceof Error ? err.message : 'Unknown error',
				variant: 'destructive',
			});
		}
	};

	const handleSilenceAllSelected = (silencedUntil?: string | null, comment?: string) =>
		runBulkAction(
			{ action: 'silence', silencedUntil: silencedUntil ?? null, comment },
			{ title: 'Alerts silenced', verb: 'Silenced' }
		);

	// Drop on the Assigned pane: the dragged unowned alerts become the dragger's. The same
	// bulk assign-owner path as the selection bar, so the server fires its usual
	// owner-assigned history entries and callbacks.
	// Drop on the Unassigned pane: the dragged owned alerts lose their owner — the same
	// bulk path as the selection bar's "unassign", so the server records it as usual (an
	// alert that leaves its owner also leaves its incident; see the server's incident rule).
	const unassignAlerts = async (alerts: Alert[]) =>
		runBulkAction({ action: 'assignOwner', ownerId: null }, { title: 'Unassigned', verb: 'Unassigned' }, alerts);

	// Unassigning the last owned members of an incident dissolves it: say so before doing it.
	const confirmUnassign = (alerts: Alert[], dissolving: IncidentSummary[]) =>
		setPendingAction({
			title: `Unassign ${alerts.length} ${pluralize(alerts.length, 'alert')}?`,
			description: `An alert that loses its owner also leaves its incident. This dissolves ${pluralize(dissolving.length, 'incident')} ${dissolving
				.map((incident) => `"${incident.name}"`)
				.join(', ')} — every member is being unassigned.`,
			confirmLabel: 'Unassign',
			destructive: true,
			run: () => void unassignAlerts(alerts),
		});

	const assignAlertsToMe = async (alerts: Alert[]) => {
		const me = getCurrentUser();
		if (!me) {
			toast({
				title: 'Not signed in',
				description: 'Sign in to take ownership of alerts.',
				variant: 'destructive',
			});
			return;
		}
		await runBulkAction(
			{ action: 'assignOwner', ownerId: String(me.id) },
			{ title: 'Assigned to you', verb: 'Assigned to you' },
			alerts
		);
	};

	const handleAssignOwnerAllSelected = (ownerId: string | null) =>
		runBulkAction(
			{ action: 'assignOwner', ownerId },
			{ title: ownerId ? 'Owner assigned' : 'Owner removed', verb: 'Updated owner on' }
		);

	const handleResolveAllSelected = (comment?: string) => {
		setSelectedAlert(null);
		return runBulkAction({ action: 'resolve', comment }, { title: 'Alerts resolved', verb: 'Resolved' });
	};

	// Silence and resolve change alert state in one click from several places, so each one
	// funnels through a confirmation dialog before running. Permanent deletion is not
	// offered anywhere in the UI (#1535): it is API-only, for admins.

	const confirmSilenceAlert = (alertId: string) =>
		setPendingAction({
			title: 'Silence this alert?',
			description:
				'The alert stays in the list but stops notifying for the chosen duration. You can unsilence it at any time, and silencing again restarts the timer.',
			confirmLabel: 'Silence',
			withSilenceDuration: true,
			withComment: true,
			commentLabel: 'Silence comment',
			commentPlaceholder: 'Why is this silenced?',
			run: (comment, silencedUntil) => void handleSilenceAlert(alertId, silencedUntil, comment),
		});

	// Resolve is refused up front for an alert its source fixes on its own — the buttons
	// are disabled, this covers any other way in (the server refuses too).
	const refuseAutoFixResolve = (alerts: Alert[]): boolean => {
		const autoFixed = alerts.filter(isAutoFixed);
		if (autoFixed.length === 0) return false;
		toast({
			title: 'Cannot resolve',
			description:
				alerts.length === 1
					? AUTO_FIX_RESOLVE_REFUSED
					: `${autoFixed.length} of the selected ${pluralize(alerts.length, 'alert')} ${pluralize(autoFixed.length, 'is', 'are')} fixed automatically; unselect ${pluralize(autoFixed.length, 'it', 'them')} to resolve the rest`,
			variant: 'destructive',
		});
		return true;
	};

	const confirmResolveAlert = (alertId: string) => {
		const alert = loadedAlertsById.get(alertId);
		if (alert && refuseAutoFixResolve([alert])) return;
		setPendingAction({
			title: 'Resolve this alert?',
			description: 'The alert moves to the Resolved list. You can unresolve it later if it is still an issue.',
			confirmLabel: 'Resolve',
			withComment: true,
			commentLabel: 'Resolve comment',
			commentPlaceholder: 'What fixed it / why is this resolved?',
			run: (comment) => void handleDeleteAlert(alertId, comment),
		});
	};

	// Direct (no confirmation dialog), matching the single-row unsilence: it's
	// non-destructive and instantly reversible by silencing again.
	const handleUnsilenceAllSelected = (): void =>
		void runBulkAction({ action: 'unsilence' }, { title: 'Alerts unsilenced', verb: 'Unsilenced' });

	// What the confirmation dialogs promise: the loaded selection's size, or — with "all
	// matching" armed — the server-counted total the user clicked, plus an explicit scope
	// note so "37 alerts" is never silently "37 you can see plus 3,000 you can't".
	const bulkCount = allMatchingSelected ? (bulkMatchCount ?? selectedAlerts.length) : selectedAlerts.length;
	const bulkScopeNote = allMatchingSelected
		? ' This applies to every alert matching the current filters, including ones not loaded into the list.'
		: '';

	// Gate for offering "Select all N matching": every VISIBLE row must be selected.
	// Membership, not a length comparison — a filter change keeps the old selection, so
	// a stale 10-row selection over a 3-row list must not read as "the page is selected".
	const allVisibleSelected = useMemo(() => {
		if (filteredAlerts.length === 0) return false;
		const selectedIds = new Set(selectedAlerts.map((a) => a.id));
		return filteredAlerts.every((a) => selectedIds.has(a.id));
	}, [filteredAlerts, selectedAlerts]);

	// Export what the table is showing, not the database: the selection when there is one
	// (checkboxes exist only on the Active tab), otherwise the rows the current tab,
	// filters, search and time range leave. Only LOADED rows go in the file — the button's
	// tooltip says so, because "export the view" otherwise reads as "every matching alert,
	// including the 3,000 not scrolled into existence yet".
	// The search term is applied here too, because the table applies it to the rows it
	// renders: between a keystroke and the server's answer the retained rows still match the
	// previous term, and exporting those would put rows in the file (and a count in the
	// toast) that the view no longer shows. Same helper the table uses, same term.
	const shownAlerts = useMemo(
		() =>
			filterAlerts(
				activeTab === AlertTab.Resolved
					? resolvedViewAlerts
					: activeTab === AlertTab.All
						? filteredAllAlerts
						: filteredAlerts,
				dashboardState.query
			),
		[activeTab, resolvedViewAlerts, filteredAllAlerts, filteredAlerts, dashboardState.query]
	);
	// Built for the export alone, so the shared loadedAlertsById map keeps its own order.
	const exportAlertsById = useMemo(
		() => alertsByIdPreferringActive(alerts, resolvedAlerts),
		[alerts, resolvedAlerts]
	);
	// "Select all N matching" is answered by a server-side count, and a CSV can only carry the
	// rows this browser has loaded, so the note is about MEMBERSHIP and not about the counts:
	// armed at 1,001 matches with 1,000 loaded, the count can drop to 1,000 (another client
	// resolved one) while the file still omits the row this browser never fetched. Equal
	// numbers are not equal membership, so for as long as the scope is "all matching" both
	// the tooltip and the toast say the loaded rows are what was written, and name the count
	// when there is one.
	const exportScopeNote = !allMatchingSelected
		? ''
		: bulkMatchCount !== undefined
			? ` Saved ${selectedAlerts.length} of ${bulkMatchCount} matching ${pluralize(bulkMatchCount, 'alert')} — only the loaded rows were written.`
			: ` Saved the ${selectedAlerts.length} loaded ${pluralize(selectedAlerts.length, 'alert')} — only the loaded rows were written.`;
	// The tooltip says the same thing before the click, so the limit is not learned from a
	// file that looks complete.
	const exportTooltip =
		selectedAlerts.length === 0
			? `Export the ${shownAlerts.length} loaded ${pluralize(shownAlerts.length, 'alert')} in this view to CSV`
			: !allMatchingSelected
				? `Export the ${selectedAlerts.length} selected ${pluralize(selectedAlerts.length, 'alert')} to CSV`
				: bulkMatchCount !== undefined
					? `Export the ${selectedAlerts.length} loaded of ${bulkMatchCount} matching ${pluralize(bulkMatchCount, 'alert')} to CSV — only the loaded rows can be written`
					: `Export the ${selectedAlerts.length} loaded ${pluralize(selectedAlerts.length, 'alert')} of every match — only the loaded rows can be written`;

	const handleExportCsv = () => {
		// The selection is resolved against the rows loaded now, so an alert edited since it
		// was ticked is written with its current values (see resolveSelected for the id that is
		// no longer loaded).
		const selectedRows = selectedAlerts.length > 0 ? resolveSelected(selectedAlerts, exportAlertsById) : [];
		const rows = selectedRows.length > 0 ? selectedRows : shownAlerts;
		if (rows.length === 0) return;
		const ownerNames = new Map(users.map((user) => [user.id, user.fullName || user.username]));
		// The table as shown: its visible columns in their order (the same derivation the
		// table uses), labelled as its header is — not a fixed schema of the alert model.
		const exportColumns = columnOrder.filter((column) => column !== 'actions' && visibleColumns.includes(column));
		const filename = alertsCsvFilename(rows.length, selectedRows.length > 0 ? 'selected' : 'view');
		const csv = alertsToCsv(rows, {
			columns: exportColumns,
			// Base column labels plus the tag-key labels the page derives (allColumnLabels
			// holds the latter only).
			columnLabels: { ...COLUMN_LABELS, ...allColumnLabels },
			ownerNames,
		});
		const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
		const link = document.createElement('a');
		link.href = url;
		link.download = filename;
		link.click();
		URL.revokeObjectURL(url);
		toast({
			title: `Exported ${rows.length} ${pluralize(rows.length, 'alert')} to CSV`,
			description: filename + exportScopeNote,
		});
	};

	const confirmSilenceAllSelected = () =>
		setPendingAction({
			title: `Silence ${bulkCount} ${pluralize(bulkCount, 'alert')}?`,
			description:
				'The selected alerts stay in the list but stop notifying for the chosen duration. You can unsilence them at any time, and silencing again restarts the timer. You take ownership of every silenced alert' +
				(allMatchingSelected ? ', and matches that are already silenced restart their timer.' : '.') +
				bulkScopeNote,
			confirmLabel: 'Silence',
			withSilenceDuration: true,
			withComment: true,
			commentLabel: 'Silence comment',
			commentPlaceholder: 'Why are these silenced?',
			run: (comment, silencedUntil) => void handleSilenceAllSelected(silencedUntil, comment),
		});

	const handleCommentAllSelected = (comment: string) =>
		runBulkAction({ action: 'comment', comment }, { title: 'Comment added', verb: 'Commented on' });

	const confirmCommentAllSelected = () =>
		setPendingAction({
			title: `Comment on ${bulkCount} ${pluralize(bulkCount, 'alert')}?`,
			description:
				'The same comment is added to every selected alert, visible in its comments and history.' +
				bulkScopeNote,
			confirmLabel: 'Comment',
			withComment: true,
			requireComment: true,
			commentLabel: 'Comment',
			commentPlaceholder: 'What should the team know about these alerts?',
			run: (comment) => {
				if (comment) void handleCommentAllSelected(comment);
			},
		});

	const confirmResolveAllSelected = () => {
		// The loaded selection is checked here; an "all matching" scope is the server's call.
		if (!allMatchingSelected && refuseAutoFixResolve(selectedAlerts)) return;
		setPendingAction({
			title: `Resolve ${bulkCount} ${pluralize(bulkCount, 'alert')}?`,
			description:
				'The selected alerts move to the Resolved list. You can unresolve them later if needed. An optional comment will be added to every resolved alert.' +
				bulkScopeNote,
			confirmLabel: 'Resolve',
			withComment: true,
			commentLabel: 'Resolve comment',
			commentPlaceholder: 'What fixed it / why is this resolved?',
			run: (comment) => void handleResolveAllSelected(comment),
		});
	};

	// Next-page triggers per view; undefined when the loaded set is complete so the
	// table doesn't keep firing at the bottom of a fully-loaded list.
	const loadMoreActive = hasMoreActive ? (): void => void fetchMoreActive() : undefined;
	const loadMoreResolved = hasMoreResolved ? (): void => void fetchMoreResolved() : undefined;
	const loadMoreAll =
		hasMoreActive || hasMoreResolved
			? () => {
					if (hasMoreActive) void fetchMoreActive();
					if (hasMoreResolved) void fetchMoreResolved();
				}
			: undefined;

	// Loaded vs total for the current view — drives the select-all scope note (bulk
	// actions apply only to loaded rows). Equal in grouping mode, where everything loads.
	const loadedCount =
		activeTab === AlertTab.Active
			? alerts.length
			: activeTab === AlertTab.Resolved
				? resolvedAlerts.length
				: allAlerts.length;
	const matchTotal =
		activeTab === AlertTab.Active
			? activeTotal
			: activeTab === AlertTab.Resolved
				? resolvedTotal
				: activeTotal + resolvedTotal;
	const showPartialNotice = matchTotal > loadedCount;

	// Active-tab alerts table, parameterized by the alert list so it can render full-width
	// or inside one of the split-by-assignment panes without duplicating the prop wiring.
	const renderActiveAlertsTable = (list: Alert[]) => (
		<AlertsTable
			alerts={list}
			// Both split panes share one width map; fit measures every active row either way.
			fitSampleAlerts={filteredAlerts}
			onEndReached={loadMoreActive}
			groupSummaryByKey={groupSummaryByKey}
			sortField={alertSort.field}
			sortDirection={alertSort.dir}
			onSortChange={(field, dir) => setAlertSort({ field, dir })}
			onSilenceAlert={confirmSilenceAlert}
			onUnsilenceAlert={handleUnsilenceAlert}
			onDeleteAlert={confirmResolveAlert}
			onSelectAlerts={handleSelectAlerts}
			selectedAlerts={selectedAlerts}
			isLoading={isLoading}
			visibleColumns={visibleColumns}
			columnOrder={columnOrder}
			columnWidths={dashboardState.columnWidths}
			onColumnWidthsChange={handleColumnWidthsChange}
			onAlertClick={handleAlertClick}
			activeAlertId={syncedSelectedAlert?.id ?? null}
			incidentsById={incidentsById}
			dragAndDrop={canDragIntoIncidents}
			removeDropZone={draggingMembers}
			onOpenIncident={handleOpenIncident}
			activeIncidentId={selectedIncidentId}
			onEditIncident={openIncidentDialog}
			onUngroupIncident={handleUngroupIncident}
			onRemoveFromIncident={handleRemoveFromIncident}
			tagKeyColumnLabels={allColumnLabels}
			groupByColumns={dashboardState.groupBy}
			onGroupByChange={(cols) => updateDashboardField('groupBy', cols)}
			onColumnToggle={handleColumnToggle}
			onColumnOrderChange={handleColumnOrderChange}
			tagKeys={tagKeys}
			timeRange={dashboardState.timeRange}
			onTimeRangeChange={(range) => updateDashboardField('timeRange', range)}
			searchTerm={dashboardState.query}
			onSearchTermChange={(term) => updateDashboardField('query', term)}
			renderToolbar={false}
			severityColors={severityColors}
			expandRows={expandRows}
		/>
	);

	const handleNewDashboard = () => {
		if (isDirty) {
			setPendingNavigation(() => resetDashboard);
			setShowUnsavedChangesDialog(true);
		} else {
			resetDashboard();
		}
	};

	const handleDashboardSelect = (dashboard: Dashboard) => {
		const loadDashboard = () => {
			setInitialState({
				id: dashboard.id,
				name: dashboard.name,
				type: dashboard.type,
				description: dashboard.description || '',
				visibleColumns: dashboard.visibleColumns || [],
				filters: dashboard.filters || {},
				columnOrder: dashboard.columnOrder || [],
				columnWidths: dashboard.columnWidths || {},
				splitByAssignment: dashboard.splitByAssignment ?? false,
				// ?? not ||: a dashboard saved with severity colors explicitly OFF must stay
				// off, and only a dashboard with no opinion at all falls back to the legacy
				// per-browser preference.
				severityColors: dashboard.severityColors ?? readLegacySeverityColors(),
				groupBy: dashboard.groupBy || [],
				query: dashboard.query || '',
				expression: dashboard.expression ?? '',
				timeRange: deserializeTimeRange(dashboard.timeRange),
			});
		};

		if (isDirty) {
			setPendingNavigation(() => loadDashboard);
			setShowUnsavedChangesDialog(true);
		} else {
			loadDashboard();
		}
	};

	const handleDeleteDashboard = async () => {
		if (!dashboardState.id) return;

		try {
			await deleteDashboardMutation.mutateAsync(dashboardState.id);
			resetDashboard();
			setShowDashboardSettings(false);
		} catch {
			toast({
				title: 'Error deleting dashboard',
				description: 'Failed to delete dashboard',
				variant: 'destructive',
			});
		}
	};

	const handleOpenIncident = (incidentId: number) => {
		// The two right-side panels are exclusive: opening an incident closes the alert
		// details and vice versa (see handleAlertClick).
		setSelectedAlert(null);
		openIncidentPanel(incidentId);
	};

	// Any selection can open the incident dialog (new incident, existing one, or remove),
	// except when "all N matching" is armed with only a page loaded: grouping would
	// silently take the loaded subset while the bar claims the whole match set is selected.
	// Playground mode has no incidents endpoint (useIncidents is disabled there), so the
	// dialog could neither list incidents nor warn about dissolving one.
	const canOpenIncidentDialog =
		!isPlaygroundMode() &&
		selectedAlerts.length > 0 &&
		!(allMatchingSelected && (bulkMatchCount ?? 0) > selectedAlerts.length);
	// Members are being dragged: the tables show the "out of the incident" drop zone.
	const draggingMembers = alertDrag.dragging?.some((alert) => alert.incidentId != null) ?? false;
	// Unowned alerts are being dragged: the Assigned pane can take them; owned ones: the
	// Unassigned pane can.
	const draggingUnowned = alertDrag.dragging?.some((alert) => alert.ownerId == null) ?? false;
	const draggingOwned = alertDrag.dragging?.some((alert) => alert.ownerId != null) ?? false;
	// Dragging rows into incidents: same guards, minus "something is selected" (a drag
	// selects as it starts), plus a loaded incidents list for the drop targets.
	const canDragIntoIncidents =
		!isPlaygroundMode() &&
		incidentsReady &&
		!(allMatchingSelected && (bulkMatchCount ?? 0) > selectedAlerts.length);

	const handleAlertClick = (alert: Alert) => {
		closeIncidentPanel();
		// Opening an unread (active) alert marks it as read, un-bolding its row. The transient
		// isResolved flag (set on resolved rows in the All view) is the guard here — an id-based
		// check would wrongly skip active alerts that were resolved once and re-fired.
		if (alert.isRead === false && !alert.isResolved) {
			markAlertReadMutation.mutate(alert.id);
		}
		setSelectedAlert((prev) => (prev?.id === alert.id ? null : alert));
	};

	// Per-tab counts for the alert-list picker; the dropdown shows every tab's count so
	// switching isn't needed just to see how many resolved/all alerts there are. The
	// search term is applied too — AlertsTable filters by it after the sidebar/time
	// filters, and the counts must agree with the rows actually shown.
	// Counts come from the SERVER totals, not the loaded page — so a search matching 1,800
	// alerts reads "1,800", not "500". The active query suspends the status filter (it's
	// the superset serving all three tabs), so while a status filter is applied — e.g.
	// silenced hidden — the suspended total counts statuses the table hides; a dedicated
	// count over the FULL record supplies the exact number instead. It shares
	// fullRecordCountQuery with the split panes, so "Active" and "Unassigned + Assigned"
	// are the same question asked of the same window. The All tab keeps the suspended
	// totals on purpose: that view really does show every status.
	const hasStatusFilter =
		(dashboardState.filters.status?.length ?? 0) > 0 || (dashboardState.filters['!status']?.length ?? 0) > 0;
	const statusAwareActiveCount = useAlertMatchCount(fullRecordCountQuery, hasStatusFilter, {
		refetchIntervalMs: activeListPollMs,
	});
	const tabCounts: Record<AlertTab, number> = useMemo(
		() => ({
			[AlertTab.Active]: hasStatusFilter ? (statusAwareActiveCount ?? activeTotal) : activeTotal,
			[AlertTab.Resolved]: resolvedTotal,
			[AlertTab.All]: activeTotal + resolvedTotal,
		}),
		[activeTotal, resolvedTotal, hasStatusFilter, statusAwareActiveCount]
	);
	return (
		<DashboardLayout fullScreen={fullScreen}>
			<DndContext
				sensors={alertDrag.sensors}
				collisionDetection={(args) => preferSpecificTargets(pointerWithin(args))}
				onDragStart={alertDrag.onDragStart}
				onDragEnd={alertDrag.onDragEnd}
				onDragCancel={alertDrag.onDragCancel}
			>
				<div className="flex h-full">
					{/* Filters stay applied in full screen; only the panel goes. */}
					{!fullScreen && (
						<FilterSidebar collapsed={filterPanelCollapsed} onToggle={toggleFilterPanelCollapsed}>
							<AlertsFilterPanel
								alerts={currentAlertData}
								serverFacets={
									activeTab === AlertTab.Active
										? activeFacets.data
										: activeTab === AlertTab.Resolved
											? resolvedFacets.data
											: mergeFacetsResponses(suspendedActiveFacets.data, resolvedFacets.data)
								}
								filters={dashboardState.filters}
								onFilterChange={handleFilterChange}
								collapsed={filterPanelCollapsed}
								tagKeys={tagKeys}
								hideStatusFilter={activeTab !== AlertTab.Active}
								expression={dashboardState.expression}
								onExpressionChange={(expression) => updateDashboardField('expression', expression)}
							/>
						</FilterSidebar>
					)}

					<div className="flex-1 flex min-h-0 overflow-hidden">
						<div
							className={cn(
								'flex flex-col min-h-0 transition-all duration-300',
								'flex-1 min-w-0',
								fullScreen ? 'p-2' : 'p-4'
							)}
						>
							<div className={cn('shrink-0', fullScreen ? 'mb-2' : 'mb-4')}>
								{!fullScreen && (
									<DashboardHeader
										dashboardName={dashboardState.name}
										onDashboardNameChange={(name) => updateDashboardField('name', name)}
										onDashboardNameBlur={() => {
											// Not while Save as is opening: the blur-save writes the WHOLE view
											// over the source dashboard, the one write Save as promises not to
											// make. The typed name reaches the dialog's own Name field instead.
											if (showSaveAs) return;
											if (dashboardState.name && dashboardState.name !== initialState.name) {
												handleSaveDashboard();
											}
										}}
										isDirty={isDirty}
										onSave={handleSaveDashboard}
										onSaveAs={dashboardState.id ? () => setShowSaveAs(true) : undefined}
										onSettingsClick={() => setShowDashboardSettings(true)}
										isRefreshing={isRefreshing}
										onRefresh={handleManualRefresh}
										dashboards={dashboards}
										onDashboardSelect={handleDashboardSelect}
										onNewDashboard={handleNewDashboard}
										isDraft={!dashboardState.id}
									/>
								)}

								{/* One row whenever it fits — flex-wrap only breaks the line when the items'
								    minimum widths exceed the pane (filter sidebar and details panel both
								    narrow it; a long custom time range widens the row). Wrapping then beats
								    clipping the right-hand controls behind the pane's overflow: a wrapped
								    row is reachable, a clipped one is not. */}
								<div className={cn('flex flex-wrap items-center gap-3', !fullScreen && 'mt-3')}>
									<DropdownMenu>
										<DropdownMenuTrigger asChild>
											<Button
												variant="outline"
												size="sm"
												className="gap-1.5 shrink-0"
												// Dynamic name: a static label would override the visible text and
												// hide the current view + count from screen readers.
												aria-label={`Choose which alerts to show — currently ${
													ALERT_TAB_OPTIONS.find((option) => option.value === activeTab)
														?.label ?? 'Active'
												}, ${tabCounts[activeTab]} alerts`}
											>
												{/* All options render stacked in one grid cell (hidden except the
											    current one) so the button keeps the width of the widest option
											    and nothing shifts when switching views. */}
												<span className="grid">
													{ALERT_TAB_OPTIONS.map(({ value, label, Icon }) => (
														<span
															key={value}
															aria-hidden={value !== activeTab}
															className={cn(
																'col-start-1 row-start-1 flex items-center gap-1.5 whitespace-nowrap',
																value !== activeTab && 'invisible'
															)}
														>
															<Icon className="h-4 w-4" />
															<span>{label}</span>
															<span className="text-xs text-muted-foreground tabular-nums">
																{tabCounts[value]}
															</span>
														</span>
													))}
												</span>
												<ChevronDown className="h-3.5 w-3.5 opacity-60" />
											</Button>
										</DropdownMenuTrigger>
										<DropdownMenuContent align="start" className="w-44">
											<DropdownMenuRadioGroup
												value={activeTab}
												onValueChange={(value) => {
													setActiveTab(value as AlertTab);
													setSelectedAlert(null);
													handleSelectAlerts([]);
												}}
											>
												{ALERT_TAB_OPTIONS.map(({ value, label, Icon }) => (
													<DropdownMenuRadioItem
														key={value}
														value={value}
														className="gap-1.5"
													>
														<Icon className="h-4 w-4" />
														<span>{label}</span>
														<span className="ml-auto pl-4 text-xs text-muted-foreground tabular-nums">
															{tabCounts[value]}
														</span>
													</DropdownMenuRadioItem>
												))}
											</DropdownMenuRadioGroup>
										</DropdownMenuContent>
									</DropdownMenu>

									{/* Silenced alerts are usually filtered out (a dashboard's status filter
								    typically pins Firing), and digging into the sidebar to check what's
								    silenced is a lot of clicks for a routine question. It sits with the view
								    selector: both answer "which alerts", the way an issue tracker keeps its
								    state controls together at the left. Active-only: the Resolved and All
								    views suspend the status filter, so the button would be inert there. */}
									{activeTab === AlertTab.Active && (
										<Button
											variant={silencedShown ? 'default' : 'outline'}
											size="sm"
											onClick={() =>
												handleFilterChange(toggleSilencedAlerts(dashboardState.filters))
											}
											className="gap-1.5 shrink-0"
											title={silencedShown ? 'Hide silenced alerts' : 'Show silenced alerts'}
											aria-pressed={silencedShown}
										>
											<BellOff className="h-4 w-4" />
											<span className="hidden lg:inline">Silenced</span>
											{silencedCount > 0 && (
												<span className="text-[10px] font-semibold tabular-nums opacity-80">
													{silencedCount}
												</span>
											)}
										</Button>
									)}

									<div className="min-w-[10rem] flex-1">
										<SearchBar
											searchTerm={dashboardState.query}
											onSearchChange={(term) => updateDashboardField('query', term)}
											onAiFilter={applyAiFilter}
										/>
									</div>

									{/* The row answers two questions. WHAT is shown — view and the silenced
									    toggle (which alerts), then search (what in them), then time (when) —
									    stays out here. HOW it is shown — split, colors, row height — is set
									    once and lives in one Display menu, and the one-shot actions (fit,
									    export, full screen) are icons at the edge. One row whenever it fits:
									    the search takes the slack. */}
									<TimeFilter
										value={dashboardState.timeRange ?? createEmptyTimeRange()}
										onChange={(range) => updateDashboardField('timeRange', range)}
									/>

									<div className="ml-auto flex shrink-0 items-center gap-1.5">
										<AlertsDisplayMenu
											splitByOwner={activeTab === AlertTab.Active ? splitByAssignment : undefined}
											onToggleSplitByOwner={
												activeTab === AlertTab.Active
													? () =>
															updateDashboardField(
																'splitByAssignment',
																!splitByAssignment
															)
													: undefined
											}
											severityColors={severityColors}
											onToggleSeverityColors={() =>
												updateDashboardField('severityColors', !severityColors)
											}
											expandRows={expandRows}
											onToggleExpandRows={toggleExpandRows}
										/>

										{/* One click: every visible column takes the width of its widest loaded
										    value (Summary stays flexible). Measured over the rows the table shows —
										    both panes in the split view — and saved as manual widths, so the Save
										    icon lights up and "Reset column widths" undoes it. A frequent action,
										    so it stays out of the Display menu as its own icon. */}
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													onClick={fitAllColumns}
													className="h-8 w-8 shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
													aria-label="Fit columns to content"
												>
													<FoldHorizontal className="h-4 w-4" />
												</Button>
											</TooltipTrigger>
											<TooltipContent side="bottom">Fit columns to content</TooltipContent>
										</Tooltip>

										{/* The export follows the tab the user is on; the tooltip names both the
										    scope and its limit (loaded rows only, and how many matching alerts
										    that leaves out) rather than letting a truncated file look like
										    the whole match set. */}
										<Tooltip>
											<TooltipTrigger asChild>
												{/* A disabled button fires no pointer events; the span carries the tooltip. */}
												<span className="inline-flex" tabIndex={-1}>
													<Button
														variant="ghost"
														size="icon"
														onClick={handleExportCsv}
														disabled={
															selectedAlerts.length === 0 && shownAlerts.length === 0
														}
														className="h-8 w-8 shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
														aria-label="Export CSV"
														aria-describedby="alerts-export-scope"
													>
														<Download className="h-4 w-4" />
														{/* The tooltip hangs off the wrapper (a disabled button fires no pointer
														    events), so the scope is described here for whoever focuses the button. */}
														<span id="alerts-export-scope" className="sr-only">
															{exportTooltip}
														</span>
													</Button>
												</span>
											</TooltipTrigger>
											<TooltipContent side="bottom" className="max-w-xs">
												{exportTooltip}
											</TooltipContent>
										</Tooltip>

										{/* Full screen for a NOC wallboard: navigation, dashboard header and
										    filter panel go; the toolbar, the table and the details panel stay.
										    A quiet icon at the edge, where a window's own controls sit, with F
										    as the shortcut and Esc as the way back. */}
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													variant="ghost"
													size="icon"
													onClick={toggleFullScreen}
													className={cn(
														'h-8 w-8 shrink-0 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground',
														fullScreen && 'text-foreground'
													)}
													aria-pressed={fullScreen}
													aria-label={fullScreen ? 'Exit full screen' : 'Full screen'}
												>
													{fullScreen ? (
														<Minimize2 className="h-4 w-4" />
													) : (
														<Maximize2 className="h-4 w-4" />
													)}
												</Button>
											</TooltipTrigger>
											<TooltipContent side="bottom" className="flex items-center gap-2">
												{fullScreen ? 'Exit full screen' : 'Full screen'}
												<kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
													{fullScreen ? 'Esc' : 'F'}
												</kbd>
											</TooltipContent>
										</Tooltip>
									</div>
								</div>
							</div>

							{/* ONE strip for every reason this view is narrower than it looks: a
						    free-text search, filters the user changed since the dashboard was
						    saved, or both. Two stacked notices cost twice the vertical space and
						    read as two unrelated warnings about the same view — so they share a
						    row, each keeping its own way out. Filter changes are shown in BOTH
						    directions: removing a filter the dashboard was saved with widens the
						    view just as invisibly as adding one narrows it. */}
							{(hasSearch || hasExpression || filterChanges.length > 0) && (
								<ViewNotice
									icon={
										hasSearch ? (
											<Search className="h-3.5 w-3.5" />
										) : (
											<Filter className="h-3.5 w-3.5" />
										)
									}
									title={
										[
											hasSearch ? `Matching “${dashboardState.query}”` : '',
											hasExpression ? `Advanced filter: ${dashboardState.expression}` : '',
											changeSummary ? `Filters: ${changeSummary}` : '',
										]
											.filter(Boolean)
											.join(' · ') || undefined
									}
									actions={noticeActions}
								>
									{hasSearch && (
										<>
											Showing only alerts matching{' '}
											<span className="font-semibold">“{dashboardState.query}”</span>
											<span className="text-muted-foreground">
												{' '}
												— {matchTotal.toLocaleString()}{' '}
												{pluralize(matchTotal, 'match', 'matches')} in this view
											</span>
										</>
									)}
									{hasSearch && (hasExpression || filterChanges.length > 0) && (
										<span className="text-muted-foreground"> · </span>
									)}
									{hasExpression && (
										<>
											Advanced filter{' '}
											<code
												className="rounded bg-muted px-1 py-0.5 text-[11px]"
												title={dashboardState.expression}
											>
												{describeExpressionText(dashboardState.expression)}
											</code>
										</>
									)}
									{hasExpression && filterChanges.length > 0 && (
										<span className="text-muted-foreground"> · </span>
									)}
									{filterChanges.length > 0 && (
										<>
											Filters changed <span className="font-semibold">{namedChanges}</span>
											{changeOverflow > 0 && (
												<span className="text-muted-foreground"> +{changeOverflow} more</span>
											)}
										</>
									)}
								</ViewNotice>
							)}

							{activeTab === AlertTab.Active ? (
								<>
									{splitByAssignment ? (
										<VerticalSplit
											className="flex-1"
											top={
												<AssignmentPane
													title="Unassigned"
													dropTargetId={
														canDragIntoIncidents ? dropId.unassignedPane : undefined
													}
													dropActive={draggingOwned}
													// Server-counted total over the full matching set — the
													// loaded page's split is a lie past 500 rows. Falls back
													// to the loaded count until the first response.
													count={unassignedTotal ?? unassignedAlerts.length}
													tone="amber"
													isEmpty={unassignedAlerts.length === 0 && !isLoading}
													emptyText="Nothing waiting — all alerts are assigned."
												>
													{renderActiveAlertsTable(unassignedAlerts)}
												</AssignmentPane>
											}
											bottom={
												<AssignmentPane
													title="Assigned"
													dropTargetId={
														canDragIntoIncidents ? dropId.assignedPane : undefined
													}
													dropActive={draggingUnowned}
													count={assignedTotal ?? assignedAlerts.length}
													tone="emerald"
													isEmpty={assignedAlerts.length === 0 && !isLoading}
													emptyText="No alerts assigned yet."
												>
													{renderActiveAlertsTable(assignedAlerts)}
												</AssignmentPane>
											}
										/>
									) : (
										<div
											className={cn(
												'flex-1 min-h-0',
												alerts.length === 0 && !isLoading && 'flex items-center justify-center'
											)}
										>
											{renderActiveAlertsTable(filteredAlerts)}
										</div>
									)}

									<div className="shrink-0">
										<AlertsSelectionBar
											selectedAlerts={selectedAlerts}
											hasUnloadedMatches={showPartialNotice && !allMatchingSelected}
											matchingTotal={bulkMatchCount}
											allMatchingSelected={allMatchingSelected}
											// Offered Gmail-style: every VISIBLE row is selected (membership,
											// not a length compare — a filter change can leave a stale larger
											// selection over a smaller list) and the server counts more
											// matching this exact view.
											onSelectAllMatching={
												!allMatchingSelected &&
												allVisibleSelected &&
												bulkMatchCount !== undefined &&
												bulkMatchCount > selectedAlerts.length
													? () => setAllMatchingSelected(true)
													: undefined
											}
											onClearSelection={() => handleSelectAlerts([])}
											// Hidden when "all N matching" is armed but only a page is
											// loaded: grouping would silently take the loaded subset
											// while the bar claims the whole match set is selected.
											onGroupIntoIncident={
												canOpenIncidentDialog ? () => openIncidentDialog('create') : undefined
											}
											onSilenceAll={confirmSilenceAllSelected}
											onUnsilenceAll={handleUnsilenceAllSelected}
											onAssignOwnerAll={handleAssignOwnerAllSelected}
											onResolveAll={confirmResolveAllSelected}
											onCommentAll={confirmCommentAllSelected}
											actionsDisabled={bulkAction.isPending}
										/>
									</div>
								</>
							) : activeTab === AlertTab.Resolved ? (
								<div
									className={cn(
										'flex-1 min-h-0',
										// Matches the list the table actually renders, so the empty state
										// centers also when filters (not just an empty source) clear it.
										resolvedViewAlerts.length === 0 &&
											!isLoadingResolved &&
											'flex items-center justify-center'
									)}
								>
									<AlertsTable
										alerts={resolvedViewAlerts}
										onEndReached={loadMoreResolved}
										groupSummaryByKey={groupSummaryByKey}
										sortField={alertSort.field}
										sortDirection={alertSort.dir}
										onSortChange={(field, dir) => setAlertSort({ field, dir })}
										onSilenceAlert={undefined}
										onUnsilenceAlert={undefined}
										onDeleteAlert={undefined}
										onUnresolveAlert={handleUnresolveAlert}
										onSelectAlerts={undefined}
										selectedAlerts={[]}
										isLoading={isLoadingResolved}
										isResolved={true}
										visibleColumns={visibleColumns}
										columnOrder={columnOrder}
										columnWidths={dashboardState.columnWidths}
										onColumnWidthsChange={handleColumnWidthsChange}
										onAlertClick={handleAlertClick}
										activeAlertId={syncedSelectedAlert?.id ?? null}
										incidentsById={incidentsById}
										dragAndDrop={canDragIntoIncidents}
										removeDropZone={draggingMembers}
										onOpenIncident={handleOpenIncident}
										activeIncidentId={selectedIncidentId}
										onEditIncident={openIncidentDialog}
										onUngroupIncident={handleUngroupIncident}
										onRemoveFromIncident={handleRemoveFromIncident}
										tagKeyColumnLabels={allColumnLabels}
										groupByColumns={dashboardState.groupBy}
										onGroupByChange={(cols) => updateDashboardField('groupBy', cols)}
										onColumnToggle={handleColumnToggle}
										onColumnOrderChange={handleColumnOrderChange}
										tagKeys={tagKeys}
										timeRange={dashboardState.timeRange}
										onTimeRangeChange={(range) => updateDashboardField('timeRange', range)}
										searchTerm={dashboardState.query}
										onSearchTermChange={(term) => updateDashboardField('query', term)}
										renderToolbar={false}
										severityColors={severityColors}
										expandRows={expandRows}
									/>
								</div>
							) : (
								<div
									className={cn(
										'flex-1 min-h-0',
										filteredAllAlerts.length === 0 &&
											!isLoading &&
											!isLoadingResolved &&
											'flex items-center justify-center'
									)}
								>
									<AlertsTable
										alerts={filteredAllAlerts}
										onEndReached={loadMoreAll}
										groupSummaryByKey={groupSummaryByKey}
										sortField={alertSort.field}
										sortDirection={alertSort.dir}
										onSortChange={(field, dir) => setAlertSort({ field, dir })}
										onSilenceAlert={confirmSilenceAlert}
										onUnsilenceAlert={handleUnsilenceAlert}
										// Resolve for active rows; a resolved row's menu has no delete
										// (#1457), so nothing is wired for it.
										onDeleteAlert={confirmResolveAlert}
										onUnresolveAlert={handleUnresolveAlert}
										onSelectAlerts={undefined}
										selectedAlerts={[]}
										isLoading={isLoading || isLoadingResolved}
										visibleColumns={visibleColumns}
										columnOrder={columnOrder}
										columnWidths={dashboardState.columnWidths}
										onColumnWidthsChange={handleColumnWidthsChange}
										onAlertClick={handleAlertClick}
										activeAlertId={syncedSelectedAlert?.id ?? null}
										incidentsById={incidentsById}
										dragAndDrop={canDragIntoIncidents}
										removeDropZone={draggingMembers}
										onOpenIncident={handleOpenIncident}
										activeIncidentId={selectedIncidentId}
										onEditIncident={openIncidentDialog}
										onUngroupIncident={handleUngroupIncident}
										onRemoveFromIncident={handleRemoveFromIncident}
										tagKeyColumnLabels={allColumnLabels}
										groupByColumns={dashboardState.groupBy}
										onGroupByChange={(cols) => updateDashboardField('groupBy', cols)}
										onColumnToggle={handleColumnToggle}
										onColumnOrderChange={handleColumnOrderChange}
										tagKeys={tagKeys}
										timeRange={dashboardState.timeRange}
										onTimeRangeChange={(range) => updateDashboardField('timeRange', range)}
										searchTerm={dashboardState.query}
										onSearchTermChange={(term) => updateDashboardField('query', term)}
										renderToolbar={false}
										severityColors={severityColors}
										expandRows={expandRows}
									/>
								</div>
							)}
						</div>

						{selectedIncident && (
							<IncidentPanel
								incident={selectedIncident}
								alertsById={loadedAlertsById}
								onClose={closeIncidentPanel}
								onOpenAlert={handleAlertClick}
								onEdit={openIncidentDialog}
								onUngroup={handleUngroupIncident}
							/>
						)}
						{syncedSelectedAlert &&
							(() => {
								// Data-driven (not tab-driven): resolving an alert while its panel is
								// open flips the panel to resolved mode in place, and unresolving
								// flips it back.
								// The active list wins: right after a re-fire the resolved list (slower
								// poll) can still hold the id for a while.
								const selectedIsResolved =
									resolvedIds.has(syncedSelectedAlert.id) &&
									!alerts.some((alert) => alert.id === syncedSelectedAlert.id);
								return (
									<AlertDetailsPanel
										alert={syncedSelectedAlert}
										isActive={!selectedIsResolved}
										timeRange={dashboardState.timeRange}
										onClose={() => setSelectedAlert(null)}
										onSilence={confirmSilenceAlert}
										onUnsilence={handleUnsilenceAlert}
										onDelete={selectedIsResolved ? undefined : confirmResolveAlert}
										onUnresolve={handleUnresolveAlert}
									/>
								);
							})()}
					</div>
				</div>

				<ConfirmAlertActionDialog pending={pendingAction} onClose={() => setPendingAction(null)} />
				<IncidentDialog
					target={incidentDialogTarget}
					onOpenChange={(open) => {
						if (!open) closeIncidentDialog();
					}}
					onSubmit={handleIncidentDialogSubmit}
					isSubmitting={incidentSubmitting}
				/>

				<DashboardSettingsDrawer
					open={showDashboardSettings}
					onOpenChange={setShowDashboardSettings}
					dashboardName={dashboardState.name}
					onDashboardNameChange={(name) => updateDashboardField('name', name)}
					dashboardDescription={dashboardState.description}
					onDashboardDescriptionChange={(desc) => updateDashboardField('description', desc)}
					onDelete={handleDeleteDashboard}
					canDelete={!!dashboardState.id}
				/>

				<SaveDashboardAsDialog
					open={showSaveAs}
					onOpenChange={setShowSaveAs}
					sourceName={dashboardState.name}
					sourceDescription={dashboardState.description}
					existingNames={dashboards.map((d) => d.name)}
					namesStatus={dashboardsPending ? 'loading' : dashboardsFailed ? 'error' : 'ready'}
					onSubmit={handleSaveDashboardAs}
				/>
				{alertDrag.dragging && <IncidentDropTray dragging={alertDrag.dragging} incidents={incidents} />}
				<AlertDragOverlay dragging={alertDrag.dragging} />
			</DndContext>
		</DashboardLayout>
	);
};

export default Alerts;
