import { WebhookOwnerResolver } from './webhookOwnerResolver';
import { AlertRepository, IngestAlert, IngestRowResult } from '../../dal/alertRepository';
import { IncidentRepository } from '../../dal/incidentRepository';
import { IngestQueue } from './ingestQueue';
import { HistoryStatusRow, ResolvedAlertRepository } from '../../dal/resolvedAlertRepository';
import {
	Alert,
	AlertCallbackActor,
	AlertCallbackDetails,
	AlertCallbackEvent,
	AlertComment,
	AlertHistory,
	AlertHistoryPage,
	decodeAlertHistoryCursor,
	encodeAlertHistoryCursor,
	AlertHistoryData,
	AlertHistoryEventType,
	AlertStatus,
	AlertType,
	AUTO_FIX_RESOLVE_REFUSED,
	isAutoFixed,
	Logger,
	normalizeAlertSeverity,
	DailyResetSettings,
	DailyResetTarget,
	UpdateDailyResetSettings,
	AlertAnalytics,
} from '@OpsiMate/shared';
import { AlertCommentsRepository } from '../../dal/alertCommentsRepository.ts';
import { AlertHistoryRepository, EventTimeRow } from '../../dal/alertHistoryRepository';
import {
	alertsIngestedTotal,
	alertsResolvedTotal,
	alertsSilencedTotal,
	alertsUnsilencedTotal,
	alertCommentsClearedTotal,
	bulkActionsTotal,
	bulkAlertsAffectedTotal,
	snapshotComputeDuration,
	ingestBatchSize,
} from '../../metrics';
import { UserRepository } from '../../dal/userRepository';
import { CallbackDispatcher } from '../callbacks/callbackDispatcher';
import { toIsoUtc } from '../../utils/time';
import { getAlertsConfig } from '../../config/config';
import { computeAlertAnalytics } from '../analytics/computeAlertAnalytics';
import { EnrichmentBL } from '../enrichments/enrichment.bl';
import { MutePolicyBL } from '../mute-policies/mutePolicy.bl';
import { Snapshot, SnapshotCache } from './snapshotCache';
import { ActiveListBuild, ActiveListBuilder, alertListFingerprint, noMembership, noRules } from './activeListBuilder';
import { resolveWorkerScript, SnapshotWorkerClient } from './snapshotWorkerClient';
import { QueryResultCache, stableQueryKey } from './queryResultCache';
import {
	AlertBulkActionRequest,
	AlertBulkActionResult,
	AlertFacetsResult,
	AlertGroupSummaryNode,
	AlertListPage,
	AlertListQuery,
	AlertOwnerInfo,
	applyAlertListQuery,
	AlertFacetsWindow,
	computeAlertFacets,
	computeAlertGroupSummaries,
	alertMatchesFilters,
	compileAlertExpressionText,
	searchAlerts,
} from '@OpsiMate/shared';

const logger = new Logger('bl/alerts/alert.bl');

// Also the staleness bound for writes made by the worker process, which this cache
// never hears about. Kept well under the client's 5s poll. Tests set 0 to disable —
// which is why this is read per instance rather than at module level: the test setup
// assigns the env var after imports are evaluated but before the app is constructed.
const snapshotTtlMs = () => Number(process.env.ALERTS_SNAPSHOT_TTL_MS ?? 2500);

// Ingest batching (see IngestQueue). Next-tick flushing (0) batches everything the
// event loop parsed while busy — ~10 rows per transaction at 4.7k webhooks/s in the
// load test — without adding latency for a sender that posts one at a time.
// Both env knobs fall back to their defaults on anything that isn't a sane number —
// an empty or misspelled value must never turn into a 0/NaN that hangs the queue.
const positiveIntFromEnv = (raw: string | undefined, fallback: number): number => {
	const parsed = Number(raw);
	return raw !== undefined && Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
};
const nonNegativeFromEnv = (raw: string | undefined, fallback: number): number => {
	const parsed = Number(raw);
	return raw !== undefined && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};
const ingestFlushMs = () => nonNegativeFromEnv(process.env.ALERTS_INGEST_FLUSH_MS, 0);
const ingestMaxBatch = () => positiveIntFromEnv(process.env.ALERTS_INGEST_MAX_BATCH, 500);

// How long a snapshot keeps being served after webhooks have changed the data under
// it, before a poll triggers a background rebuild (SnapshotCache.markStale). Bounds
// the rebuild rate under an ingest storm to one per second no matter how many tabs
// poll; a webhook is visible within this plus one rebuild. User actions bypass it.
const snapshotRefreshMs = () => nonNegativeFromEnv(process.env.ALERTS_SNAPSHOT_REFRESH_MS, 1000);

// The resolved list (and the analytics input scans behind it) changes only through
// writes that call invalidateSnapshots() in this process — resolution, unresolve,
// rule edits — so its TTL is purely the staleness bound for OTHER processes' writes,
// which today means the worker's retention deletes. Those are rare and a 30s lag on
// them is invisible next to the client's own 30s resolved poll; meanwhile the 2.5s
// TTL was re-reading ~10k resolved+history rows dozens of times a minute, which a
// production-shaped CPU profile put at roughly a third of the server's busy time.
// Explicitly setting ALERTS_SNAPSHOT_TTL_MS still governs both (tests set 0).
const resolvedSnapshotTtlMs = () =>
	Number(process.env.ALERTS_RESOLVED_SNAPSHOT_TTL_MS ?? process.env.ALERTS_SNAPSHOT_TTL_MS ?? 30_000);

// Analytics responses are pure functions of the four input snapshots plus the request
// params, so they cache by input etags + params. The TTL exists only because `to`
// defaults to "now": with unchanged inputs the episode content is identical, but the
// dense time axis can grow a new empty trailing bucket as now advances — the TTL
// bounds how long that bucket can lag. Tests inherit 0 and bypass the cache.
// Days of resolved alerts the hot resolved list holds (0 = all). Config/env, see
// getAlertsConfig; read per rebuild so a test can change it without a restart.
const resolvedWindowDays = () => getAlertsConfig().resolvedWindowDays;

// The daily reset's most recent occurrence: today at `hour` (server-local), or yesterday's
// if today's is still ahead. Yesterday is built from the calendar date and the configured
// hour, not by stepping today's occurrence back a day: on a DST day a missing hour (02:00
// on the spring-forward day) normalizes to 03:00, and stepping that back would move
// yesterday's boundary to 03:00 as well.
const latestOccurrence = (hour: number): Date => {
	const now = new Date();
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, 0, 0, 0);
	if (today.getTime() <= now.getTime()) return today;
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, hour, 0, 0, 0);
};
const DAY_MS = 24 * 60 * 60 * 1000;
// A manual resolve's RESOLVED event and the trigger's status row for the same resolve
// land within this of each other; the timeline shows one entry for the pair.
const MANUAL_RESOLVE_WINDOW_MS = 10_000;

interface HistoryPageCut {
	data: AlertHistoryData[];
	nextCursor: string | null;
}

// One page of a newest-first timeline. The cursor names the oldest instant the previous
// page returned and how many entries AT that instant earlier pages already returned, so
// the next page continues inside a run of same-millisecond entries instead of skipping
// the rest of the run (see AlertHistoryCursor). A malformed cursor was rejected at the
// API; an unknown one here (null) reads from the top.
const cutHistoryPage = (data: AlertHistoryData[], limit: number, cursorText: string | undefined): HistoryPageCut => {
	const cursor = cursorText ? decodeAlertHistoryCursor(cursorText) : null;
	let start = 0;
	if (cursor) {
		const beforeMs = new Date(cursor.before).getTime();
		// Past everything newer than the cursor instant, then past the entries at the
		// instant that earlier pages already returned.
		while (start < data.length && new Date(data[start].date).getTime() > beforeMs) start++;
		let atInstant = 0;
		while (start < data.length && atInstant < cursor.skip && new Date(data[start].date).getTime() === beforeMs) {
			start++;
			atInstant++;
		}
	}
	const items = data.slice(start, start + limit);
	if (items.length === 0 || start + items.length >= data.length) return { data: items, nextCursor: null };
	const last = items[items.length - 1];
	const lastMs = new Date(last.date).getTime();
	// Entries at the last instant returned so far: this page's, plus the previous
	// pages' when the page started inside the same instant.
	let skip = 0;
	for (let i = items.length - 1; i >= 0 && new Date(items[i].date).getTime() === lastMs; i--) skip++;
	if (cursor && new Date(cursor.before).getTime() === lastMs) skip += cursor.skip;
	return { data: items, nextCursor: encodeAlertHistoryCursor({ before: last.date, skip }) };
};

const analyticsCacheTtlMs = () =>
	Number(process.env.ALERTS_ANALYTICS_CACHE_TTL_MS ?? process.env.ALERTS_SNAPSHOT_TTL_MS ?? 15_000);

// The analytics request after validation: the window, the requester's timezone,
// an optional dashboard scope (filters + search) and an optional tag key to research.
// One cached analytics response with its compute time, for the TTL check.
interface AnalyticsCacheEntry {
	value: AlertAnalytics;
	computedAt: number;
}

export interface AlertAnalyticsQuery {
	from: string | null;
	// null = "now", stamped per call below. Kept null in the cache key so default-window
	// requests share entries (bounded by the TTL); an EXPLICIT to keys its own entry.
	to: string | null;
	timeZone?: string;
	filters?: Record<string, string[]>;
	// Advanced expression (alertExpression grammar), ANDed with filters and search.
	expression?: string;
	search?: string;
	tagKey?: string;
}

// The list fingerprint a build reported, keyed by the array it belongs to, so the
// SnapshotCache's fingerprint hook finds it without recomputing (or, for a list from
// the worker thread, without owning the per-alert digests at all).
const listFingerprints = new WeakMap<Alert[], string>();
const activeListFingerprint = (alerts: Alert[]): string => listFingerprints.get(alerts) ?? alertListFingerprint(alerts);

// An alert as a webhook hands it in: severity still free-form (see normalizeIncoming).
export type IncomingAlert = Omit<Alert, 'createdAt' | 'isSilenced' | 'severity'> & {
	severity?: string;
	// Who the source says owns this alert: an email, or a bare name the default login
	// domain completes. The generic webhook's top-level `owner`; every source also reads
	// an `owner` tag. A name fills an empty owner only; sent empty ("" or null) it removes
	// the owner; absent, the owner is left alone (see applyWebhookOwner / applyWebhookUnassign).
	owner?: string | null;
};

// What became of a webhook's `owner`, reported back to the sender.
export type WebhookOwnerOutcome = 'assigned' | 'kept' | 'not_found' | 'unassigned';

// What a webhook knows about an alert it reports as resolved (see resolveFromSource).
export interface SourceResolvedEpisode {
	alert: IncomingAlert;
	// When the source says the alert ended; now when absent.
	endsAt?: string;
}

// How an active alert is being resolved (see AlertBL.resolveActive).
interface ResolveActiveOptions {
	// A user's manual resolve: recorded in the history, and the user takes ownership.
	manualActor?: ManualResolveActor;
	comment?: string;
	// The alert as the source described it in its resolve (see applySourceMetadata).
	sourceAlert?: IncomingAlert;
	// False keeps a manual resolve from firing the `resolved` callback (see ManualResolveOptions).
	fireCallback?: boolean;
}

export interface ManualResolveOptions {
	// False for a resolve that is really a source reporting recovery through the manual
	// route (a webhook sender calling DELETE /alerts/:id with the API token): it is
	// recorded as before, but fires no callback, like any source-reported recovery.
	fireCallback?: boolean;
}

interface ManualResolveActor {
	id: string | null;
	name: string | null;
}

// A person tried to resolve an alert (or a set holding one) that its source fixes on its
// own. Only the source's recovery resolves such an alert; the request is refused whole.
export class AutoFixResolveError extends Error {
	constructor(public readonly alertIds: string[]) {
		super(AUTO_FIX_RESOLVE_REFUSED);
		this.name = 'AutoFixResolveError';
	}
}

export interface SourceResolveResult {
	// An alert that was firing here is now resolved.
	resolved: boolean;
	// No alert was firing: the episode the source described was recorded as resolved.
	created: boolean;
}

export interface AlertLookup {
	alert: Alert;
	// Which list it came from: false for a firing alert, true for one in resolved history.
	resolved: boolean;
}

export class AlertBL {
	private mutePolicyBL: MutePolicyBL | null = null;
	private enrichmentBL: EnrichmentBL | null = null;
	private incidentRepo: IncidentRepository | null = null;
	// Notified when an alert is deleted for good (resolve is NOT deletion — an alert's
	// root cause and incident membership must survive it). Wired in app.ts by every
	// subsystem that keeps per-alert satellite rows; each listener is best-effort.
	private permanentDeletionListeners: Array<(alertId: string) => Promise<void>> = [];

	onAlertPermanentlyDeleted(listener: (alertId: string) => Promise<void>): void {
		this.permanentDeletionListeners.push(listener);
	}

	// Notified after an alert's owner is removed (single or bulk path, either table).
	// Incidents drop the alert from its group on this — see IncidentBL.handleAlertUnassigned.
	private unassignListeners: Array<(alertId: string, actor: AlertCallbackActor) => Promise<void>> = [];

	onAlertUnassigned(listener: (alertId: string, actor: AlertCallbackActor) => Promise<void>): void {
		this.unassignListeners.push(listener);
	}

	// Called with the ids of resolved alerts an ingest batch made fire again (new episodes).
	private onAlertsRefired: ((alertIds: string[]) => Promise<void>) | null = null;

	setOnAlertsRefired(callback: (alertIds: string[]) => Promise<void>): void {
		this.onAlertsRefired = callback;
	}

	// Outbound callbacks for user-made changes (see CallbackDispatcher). Every emit below
	// sits AFTER the change and its history entry are committed, and emit itself only
	// queues: the request that made the change never waits for a receiver.
	private callbackDispatcher: CallbackDispatcher | null = null;

	setCallbackDispatcher(dispatcher: CallbackDispatcher): void {
		this.callbackDispatcher = dispatcher;
	}

	// `alert` may be a loader, for the paths that don't already hold the alert (a comment
	// only knows its id): it is called only when some enabled callback wants the event.
	private async emitCallback(
		event: AlertCallbackEvent,
		alert: Alert | null | (() => Promise<Alert | null>),
		actor: AlertCallbackActor,
		details?: AlertCallbackDetails
	): Promise<void> {
		const dispatcher = this.callbackDispatcher;
		if (!dispatcher?.wants(event)) return;
		try {
			const resolved = typeof alert === 'function' ? await alert() : alert;
			if (resolved) dispatcher.emit({ event, alert: resolved, actor, details });
		} catch (error) {
			logger.error(`Failed to emit ${event} callback`, error);
		}
	}

	// One compute per TTL window serves every poller in it; every write path below calls
	// invalidateSnapshots() so a mutation is visible to the immediate refetch that
	// follows it. See SnapshotCache for the generation/race handling.
	private readonly activeSnapshot = new SnapshotCache<Alert[]>(
		() => this.computeAllAlerts(),
		snapshotTtlMs(),
		snapshotRefreshMs(),
		{ fingerprint: activeListFingerprint }
	);
	// The hot resolved list: the last resolvedWindowDays of resolved alerts, which is what
	// the Resolved tab's windows, its counts and every click-driven rebuild read. Bounded
	// by age so the cost of a rebuild stops growing with the installation's history.
	private readonly resolvedSnapshot = new SnapshotCache<Alert[]>(
		() => this.computeResolvedAlerts(this.resolvedCutoff()),
		resolvedSnapshotTtlMs(),
		snapshotRefreshMs()
	);
	// Every resolved alert, for reads whose window reaches past the hot cutoff ("All
	// time" on the Resolved tab, the parameterless snapshot, analytics, facets without a
	// window). Dropped only by a write that moves an alert into or out of the resolved
	// set (invalidateResolved); every other write marks it stale, so it rebuilds in the
	// background at most once per refresh window and no click waits on it. Unused while
	// the window is 0 — resolvedArchive() then hands out the hot list, which already
	// holds everything.
	private readonly resolvedArchiveSnapshot = new SnapshotCache<Alert[]>(
		() => this.computeResolvedAlerts(null),
		resolvedSnapshotTtlMs(),
		snapshotRefreshMs()
	);
	// Analytics inputs: two full-table scans (history rows, event times) that must not
	// run per request. Same invalidation as the alert snapshots — every write path that
	// changes them already calls invalidateSnapshots() — and the longer resolved TTL,
	// for the same reason (see resolvedSnapshotTtlMs).
	private readonly historyRowsSnapshot = new SnapshotCache<HistoryStatusRow[]>(
		() => this.resolvedAlertRepo.getAllHistoryRows(),
		resolvedSnapshotTtlMs(),
		snapshotRefreshMs()
	);
	private readonly eventTimesSnapshot = new SnapshotCache<EventTimeRow[]>(
		() => this.alertHistoryRepo.getAllEventTimes(),
		resolvedSnapshotTtlMs(),
		snapshotRefreshMs()
	);
	// Owners feed sort keys, filter matching and facet labels on every list read; the
	// users table changes rarely. Cached with the base TTL, and every name-affecting
	// user write invalidates it via UserBL.setOnUsersChanged (wired in app.ts) — so a
	// rename is visible on the immediate next refetch, and the TTL only bounds writes
	// from OTHER processes, exactly like the alert snapshots.
	private readonly ownersSnapshot = new SnapshotCache<AlertOwnerInfo[]>(() => this.getOwnerInfos(), snapshotTtlMs());

	private readonly ingestQueue = new IngestQueue<IngestAlert, { changes: number }>(
		(batch) => this.flushIngestBatch(batch),
		{ flushMs: ingestFlushMs(), maxBatch: ingestMaxBatch() }
	);
	// Per-query results (pages / facets / group summaries) computed over a snapshot.
	// Content-addressed on the source snapshots' etags — see QueryResultCache. Pages
	// hold references into snapshot arrays, so capacity is pointer-cheap.
	private readonly listQueryCache = new QueryResultCache<AlertListPage>(128);
	private readonly facetsCache = new QueryResultCache<AlertFacetsResult>(64);
	private readonly groupsCache = new QueryResultCache<AlertGroupSummaryNode[]>(64);
	private readonly analyticsCache = new QueryResultCache<AnalyticsCacheEntry>(32);

	// Builds the active list (see ActiveListBuilder). Inline on this thread by default;
	// useSnapshotWorker moves it to a worker thread and this one only patches deltas.
	private readonly inlineBuilder: ActiveListBuilder;
	private snapshotWorker: SnapshotWorkerClient | null = null;

	private webhookOwnerResolver: WebhookOwnerResolver | null = null;

	constructor(
		private alertRepo: AlertRepository,
		private resolvedAlertRepo: ResolvedAlertRepository,
		private alertCommentsRepo: AlertCommentsRepository,
		private alertHistoryRepo: AlertHistoryRepository,
		private userRepo: UserRepository
	) {
		this.inlineBuilder = new ActiveListBuilder(
			alertRepo,
			alertCommentsRepo,
			alertHistoryRepo,
			() => (this.enrichmentBL ? this.enrichmentBL.prepareEnricher() : noRules()),
			() => (this.mutePolicyBL ? this.mutePolicyBL.prepareMuter() : noRules()),
			() => (this.incidentRepo ? this.incidentRepo.getMembershipMap() : noMembership())
		);
	}

	// Build the active list on a worker thread over its own connection to dbPath. Only
	// for a database file (a worker cannot see an in-memory database); the inline
	// builder stays as the fallback for a worker that fails. Returns whether it is on.
	useSnapshotWorker(dbPath: string): boolean {
		const script = resolveWorkerScript();
		if (!script) {
			logger.warn('snapshot worker script not found next to the entry point; building the alerts list inline');
			return false;
		}
		this.snapshotWorker = new SnapshotWorkerClient(dbPath, script);
		return true;
	}

	async closeSnapshotWorker(): Promise<void> {
		await this.snapshotWorker?.close();
		this.snapshotWorker = null;
	}

	// Resolving moves an alert between the two lists, and enrichment/mute-rule changes
	// affect both, so both drop together — a second compute per edit is far cheaper than
	// reasoning about which list a given write touched.
	// Wired to UserBL's users-changed callback in app.ts: a rename/create/delete of a
	// user must reach owner columns, sort, facets and the query caches (which key on
	// this snapshot's etag) on the very next request, not after a TTL window.
	invalidateOwners(): void {
		this.ownersSnapshot.invalidate();
	}

	// Every user write below calls the narrowest of these, so a click only pays for the
	// list it changed: silencing an active alert must not rebuild the resolved list, the
	// expensive one. The analytics inputs are marked stale rather than dropped — Insights
	// tolerates a refresh-window lag, and dropping them made every click re-read the whole
	// history. invalidateSnapshots is the everything-at-once form.
	invalidateActive(): void {
		this.activeSnapshot.invalidate();
		this.markHistoryStale();
	}

	// A write that moves an alert into or out of the resolved set (resolve, unresolve,
	// delete): both resolved lists drop, so an "All time" Resolved tab sees the move on
	// its immediate refetch exactly like a windowed one does.
	invalidateResolved(): void {
		this.resolvedSnapshot.invalidate();
		this.resolvedArchiveSnapshot.invalidate();
		this.markHistoryStale();
	}

	// A write that changed a field on a resolved alert that is already there (owner,
	// comment): the hot list drops, the archive is only marked stale. It rebuilds in the
	// background within the refresh window, and no click waits on the whole history.
	invalidateResolvedRow(): void {
		this.resolvedSnapshot.invalidate();
		this.resolvedArchiveSnapshot.markStale();
		this.markHistoryStale();
	}

	// For a write that touched one alert wherever it lives: the list holding it is
	// dropped, the other one is left alone.
	private async invalidateListHolding(alertId: string): Promise<void> {
		if (await this.alertRepo.getAlert(alertId)) this.invalidateActive();
		else this.invalidateResolvedRow();
	}

	// Incident membership is stamped on both lists. Members are nearly always active, so
	// the active list is dropped and the resolved ones are only marked stale: a resolved
	// member's folder shows up on the Resolved tab within the refresh window. Membership
	// changes also write history events (Insights reads those), hence the stale mark.
	invalidateMemberships(): void {
		this.activeSnapshot.invalidate();
		this.resolvedSnapshot.markStale();
		this.resolvedArchiveSnapshot.markStale();
		this.markHistoryStale();
	}

	private markHistoryStale(): void {
		this.historyRowsSnapshot.markStale();
		this.eventTimesSnapshot.markStale();
	}

	// Everything at once: rule edits (what every alert looks like) and the ingest drain.
	invalidateSnapshots(): void {
		this.ingestedSinceInvalidate = false;
		this.activeSnapshot.invalidate();
		this.resolvedSnapshot.invalidate();
		this.resolvedArchiveSnapshot.markStale();
		this.historyRowsSnapshot.invalidate();
		this.eventTimesSnapshot.invalidate();
	}

	// True while webhook writes have only marked the snapshots stale (see below) and no
	// hard invalidate has happened since. A user action that selects its targets from
	// the snapshot (bulk-by-query) must not act on that stale view — see drainIngest.
	private ingestedSinceInvalidate = false;

	// The webhook path. Ingest touches every list (an upsert can pull a resolved copy
	// back, and the insert trigger writes history), but nobody refetches on a webhook —
	// the UI polls — so these are marked stale and rebuilt at most once per refresh
	// window instead of on every batch. Everything a user does goes through
	// invalidateSnapshots() and is visible on the immediate refetch.
	markSnapshotsStale(): void {
		this.ingestedSinceInvalidate = true;
		this.activeSnapshot.markStale();
		this.resolvedSnapshot.markStale();
		this.resolvedArchiveSnapshot.markStale();
		this.historyRowsSnapshot.markStale();
		this.eventTimesSnapshot.markStale();
	}

	async getAlertsSnapshot(): Promise<Snapshot<Alert[]>> {
		return this.activeSnapshot.get();
	}

	async getResolvedAlertsSnapshot(): Promise<Snapshot<Alert[]>> {
		return this.resolvedArchive().get();
	}

	// Start of the hot resolved window; null when the window is 0 (everything is hot).
	private resolvedCutoff(): Date | null {
		const days = resolvedWindowDays();
		return days > 0 ? new Date(Date.now() - days * DAY_MS) : null;
	}

	private resolvedArchive(): SnapshotCache<Alert[]> {
		return this.resolvedCutoff() === null ? this.resolvedSnapshot : this.resolvedArchiveSnapshot;
	}

	// Which resolved list answers a query: the hot one when the window starts inside it,
	// the archive when it starts earlier or has no start. A resolved alert's archived_at
	// is never earlier than the updatedAt the window test reads, so the hot list holds
	// every match of a window that starts after the cutoff.
	private resolvedSnapshotFor(query: Pick<AlertListQuery, 'from'>): SnapshotCache<Alert[]> {
		const cutoff = this.resolvedCutoff();
		if (cutoff === null) return this.resolvedSnapshot;
		const from = query.from ? Date.parse(query.from) : Number.NaN;
		return Number.isFinite(from) && from >= cutoff.getTime() ? this.resolvedSnapshot : this.resolvedArchiveSnapshot;
	}

	// One alert by id, read off the same cached lists the list endpoints serve — so it
	// carries the fetch-time fields (isMuted, lastComment, appliedEnrichments) the row
	// repositories know nothing about. The active list is checked first: an id present
	// in both is an alert that fired again, and the live copy is the one that matters.
	async findAlertById(alertId: string): Promise<AlertLookup | null> {
		const active = (await this.activeSnapshot.get()).value.find((alert) => alert.id === alertId);
		if (active) return { alert: active, resolved: false };
		const recent = (await this.resolvedSnapshot.get()).value.find((alert) => alert.id === alertId);
		if (recent) return { alert: recent, resolved: true };
		if (this.resolvedCutoff() === null) return null;
		const archived = (await this.resolvedArchiveSnapshot.get()).value.find((alert) => alert.id === alertId);
		return archived ? { alert: archived, resolved: true } : null;
	}

	// Owner ids are numeric in the DB but string-typed on alerts; the engine compares
	// strings, so the mapping happens once here.
	private async getOwnerInfos(): Promise<AlertOwnerInfo[]> {
		const users = await this.userRepo.getAllUsers();
		return users.map((u) => ({ id: String(u.id), fullName: u.fullName }));
	}

	// The cached owner list the query engine resolves owner ids against.
	async getOwners(): Promise<AlertOwnerInfo[]> {
		return (await this.ownersSnapshot.get()).value;
	}

	// Server-side execution of the client's own query engine over the cached snapshot:
	// filter/search/sort/page semantics are the shared implementation, so a pushed-down
	// query returns exactly what the client would have computed from the full list.
	async queryAlerts(query: AlertListQuery): Promise<AlertListPage> {
		const [snapshot, owners] = await Promise.all([this.activeSnapshot.get(), this.ownersSnapshot.get()]);
		const key = `${snapshot.etag}|${owners.etag}|${stableQueryKey(query)}`;
		const cached = this.listQueryCache.get(key);
		if (cached) return cached;
		const page = applyAlertListQuery(snapshot.value, owners.value, query);
		this.listQueryCache.set(key, page);
		return page;
	}

	async queryResolvedAlerts(query: AlertListQuery): Promise<AlertListPage> {
		const [snapshot, owners] = await Promise.all([
			this.resolvedSnapshotFor(query).get(),
			this.ownersSnapshot.get(),
		]);
		const key = `${snapshot.etag}|${owners.etag}|${stableQueryKey(query)}`;
		const cached = this.listQueryCache.get(key);
		if (cached) return cached;
		const page = applyAlertListQuery(snapshot.value, owners.value, query);
		this.listQueryCache.set(key, page);
		return page;
	}

	// Facets for the filter sidebar, computed over the RAW list (the sidebar describes
	// what filters WOULD show — see computeAlertFacets).
	async getAlertFacets(
		filters: Record<string, string[]>,
		fields?: string[],
		window?: AlertFacetsWindow,
		expression?: string
	): Promise<AlertFacetsResult> {
		const [snapshot, owners] = await Promise.all([this.activeSnapshot.get(), this.ownersSnapshot.get()]);
		const key = `${snapshot.etag}|${owners.etag}|${stableQueryKey({ filters, fields, window, expression })}`;
		const cached = this.facetsCache.get(key);
		if (cached) return cached;
		const result = computeAlertFacets(snapshot.value, filters, fields, owners.value, window, expression);
		this.facetsCache.set(key, result);
		return result;
	}

	// Resolved facets follow the request's window like the list does: a window inside the
	// hot cutoff (or none) is counted over the hot list, an older one over the archive.
	async getResolvedAlertFacets(
		filters: Record<string, string[]>,
		fields?: string[],
		window?: AlertFacetsWindow,
		expression?: string
	): Promise<AlertFacetsResult> {
		const [snapshot, owners] = await Promise.all([
			this.resolvedSnapshotFor({ from: window?.from ?? undefined }).get(),
			this.ownersSnapshot.get(),
		]);
		const key = `${snapshot.etag}|${owners.etag}|${stableQueryKey({ filters, fields, window, expression })}`;
		const cached = this.facetsCache.get(key);
		if (cached) return cached;
		const result = computeAlertFacets(snapshot.value, filters, fields, owners.value, window, expression);
		this.facetsCache.set(key, result);
		return result;
	}

	// Group counts + rollup status over the FULL matching set, no alerts in the payload.
	// The list query (filters/search/time window) runs first with the same shared engine
	// the paged rows use, then the same grouping code the client renders with — so a
	// header count can never disagree with the rows beneath it.
	async getAlertGroupSummaries(
		query: AlertListQuery,
		groupBy: string[],
		timeZone?: string
	): Promise<AlertGroupSummaryNode[]> {
		const [snapshot, owners] = await Promise.all([this.activeSnapshot.get(), this.ownersSnapshot.get()]);
		const key = `${snapshot.etag}|${owners.etag}|${stableQueryKey({ query, groupBy, timeZone })}`;
		const cached = this.groupsCache.get(key);
		if (cached) return cached;
		const { items } = applyAlertListQuery(snapshot.value, owners.value, {
			...query,
			limit: undefined,
			cursor: undefined,
		});
		const summaries = computeAlertGroupSummaries(items, groupBy, owners.value, timeZone);
		this.groupsCache.set(key, summaries);
		return summaries;
	}

	async getResolvedAlertGroupSummaries(
		query: AlertListQuery,
		groupBy: string[],
		timeZone?: string
	): Promise<AlertGroupSummaryNode[]> {
		const [snapshot, owners] = await Promise.all([
			this.resolvedSnapshotFor(query).get(),
			this.ownersSnapshot.get(),
		]);
		const key = `${snapshot.etag}|${owners.etag}|${stableQueryKey({ query, groupBy, timeZone })}`;
		const cached = this.groupsCache.get(key);
		if (cached) return cached;
		const { items } = applyAlertListQuery(snapshot.value, owners.value, {
			...query,
			limit: undefined,
			cursor: undefined,
		});
		const summaries = computeAlertGroupSummaries(items, groupBy, owners.value, timeZone);
		this.groupsCache.set(key, summaries);
		return summaries;
	}

	// One call mutates every matching active alert. The scope is either an explicit id
	// list (the client's loaded selection — one request instead of N) or a list query
	// resolved server-side with the same shared engine the list endpoints use, so "act
	// on all N matching" agrees exactly with what the view showed. Each target runs
	// through the corresponding single-alert method — history events, ownership takeover
	// and comment side-effects stay identical to acting one-by-one; a failure on one
	// alert is counted and skipped, never aborting the rest of the batch.
	async bulkAlertAction(
		input: AlertBulkActionRequest,
		actor: { id: string | null; name: string | null }
	): Promise<AlertBulkActionResult> {
		await this.drainIngest();
		let targetIds: string[];
		if (input.ids) {
			targetIds = [...new Set(input.ids)];
		} else {
			const [snapshot, owners] = await Promise.all([this.activeSnapshot.get(), this.ownersSnapshot.get()]);
			const { items } = applyAlertListQuery(snapshot.value, owners.value, {
				...(input.query ?? {}),
				limit: undefined,
				cursor: undefined,
			});
			targetIds = items.map((alert) => alert.id);
		}
		// A person resolving: an auto-fixed alert among the targets refuses the whole
		// action — not a partial resolve that quietly skips some (see AutoFixResolveError).
		if (input.action === 'resolve' && actor.id != null) {
			const targets = new Set(targetIds);
			const snapshot = await this.activeSnapshot.get();
			const autoFixed = snapshot.value.filter((alert) => targets.has(alert.id) && isAutoFixed(alert));
			if (autoFixed.length > 0) throw new AutoFixResolveError(autoFixed.map((alert) => alert.id));
		}

		let succeeded = 0;
		let failed = 0;
		// Inside `batched`, the per-alert callbacks the loop emits are collapsed into one
		// request per event (300 silences = one "silenced" callback, not 300).
		const applyAll = async (): Promise<void> => {
			for (const id of targetIds) {
				try {
					// The single-alert methods signal "no such alert" by returning null/false
					// rather than throwing — count that as failed too: succeeded must mean the
					// action actually took effect.
					let applied = true;
					switch (input.action) {
						case 'silence':
							applied =
								(await this.silenceAlert(id, actor, input.silencedUntil ?? null, input.comment)) !=
								null;
							break;
						case 'unsilence':
							applied = (await this.unsilenceAlert(id, actor.name, actor.id)) != null;
							break;
						case 'resolve':
							applied = await this.resolveAlert(id, actor, input.comment);
							break;
						case 'assignOwner':
							applied =
								(await this.setAlertOwner(id, input.ownerId ?? null, false, actor.name, actor.id)) !=
								null;
							break;
						case 'comment':
							// Schema and controller guarantee a body and an acting user here. The
							// comments table deliberately has no FK on alert_id (comments outlive
							// resolve), so existence is checked explicitly — an unknown id must
							// count as failed, not insert an orphan row.
							applied = (await this.alertRepo.getAlert(id)) != null;
							if (applied) {
								await this.createComment(
									{ alertId: id, userId: actor.id as string, comment: input.comment as string },
									actor.name
								);
							}
							break;
					}
					if (applied) succeeded++;
					else failed++;
				} catch (error) {
					logger.error(`Bulk ${input.action} failed for alert ${id}`, error);
					failed++;
				}
			}
		};
		if (this.callbackDispatcher) await this.callbackDispatcher.batched(applyAll);
		else await applyAll();
		logger.info(`Bulk ${input.action}: ${succeeded}/${targetIds.length} succeeded`);
		bulkActionsTotal.inc({ action: input.action });
		if (succeeded > 0) bulkAlertsAffectedTotal.inc({ action: input.action }, succeeded);
		return { matched: targetIds.length, succeeded, failed };
	}

	// Best-effort history logging: never let a failed history write break the underlying
	// mutation (the event is informational, not transactional).
	private async recordHistoryEvent(
		alertId: string,
		eventType: AlertHistoryEventType,
		description: string,
		actorName?: string | null
	): Promise<void> {
		try {
			await this.alertHistoryRepo.recordEvent({ alertId, eventType, actorName, description });
			// Only the events table changed; the analytics MTTA/responder numbers read it
			// through this snapshot, so it is marked stale here too, for the writes that
			// record an event without touching either alert table (e.g. an action run).
			// Stale, not dropped: Insights tolerates a refresh-window lag, and a hard drop
			// made every click re-read the whole events table (see invalidateActive).
			this.eventTimesSnapshot.markStale();
		} catch (error) {
			logger.error(`Failed to record alert history event (${eventType}) for ${alertId}`, error);
		}
	}

	setMutePolicyBL(mutePolicyBL: MutePolicyBL): void {
		this.mutePolicyBL = mutePolicyBL;
	}

	setEnrichmentBL(enrichmentBL: EnrichmentBL): void {
		this.enrichmentBL = enrichmentBL;
	}

	setIncidentRepo(incidentRepo: IncidentRepository): void {
		this.incidentRepo = incidentRepo;
	}

	// Stamps each resolved alert with the incident it belongs to, in one pass over the
	// membership table: membership follows the alert id, so a resolved member still folds
	// under its incident in the Resolved/All views. (The active list gets the same stamp
	// inside ActiveListBuilder, where it is part of the per-alert change detection.)
	private async attachIncidentIds(alerts: Alert[]): Promise<Alert[]> {
		if (!this.incidentRepo) return alerts;
		const membership = await this.incidentRepo.getMembershipMap();
		if (membership.size === 0) return alerts;
		return alerts.map((alert) => {
			const incidentId = membership.get(alert.id);
			return incidentId !== undefined ? { ...alert, incidentId } : alert;
		});
	}

	// region active
	// Severity is resolved here — the single funnel for every ingestion endpoint: an explicit
	// severity field wins, then a `severity` tag (Zabbix/Grafana/Datadog labels), then the
	// default. Free-form values are normalized onto the fixed critical/warning/info scale,
	// and the severity tag is rewritten to the normalized value so label matchers (mute policies,
	// enrichments) always see the same three values the severity field uses. The tag is
	// hidden from the UI — users only interact with the first-class severity.
	// The one funnel for what a source sends: severity normalized onto the fixed scale,
	// team resolved, the severity tag mirroring the first-class field.
	private normalizeIncoming(alert: IncomingAlert): IngestAlert {
		// || (not ??) so a blank explicit severity falls through to the tag.
		const severity = normalizeAlertSeverity(alert.severity?.trim() || alert.tags?.['severity']);
		// Same funnel for the owning team: explicit field wins, then a `team` tag,
		// otherwise none. Unlike severity there is no fixed scale — any name is kept.
		const team = alert.team?.trim() || alert.tags?.['team'] || null;
		const tags = { ...(alert.tags ?? {}), severity };
		// `owner` is a request handled after the row is committed, not a column.
		const { owner: _owner, ...row } = alert;
		return { ...row, tags, severity, team };
	}

	async insertOrUpdateAlert(alert: IncomingAlert): Promise<{ changes: number; owner?: WebhookOwnerOutcome }> {
		try {
			// debug, not info: at thousands of webhooks a second a per-alert info line is
			// itself a measurable cost (synchronous console writes) and floods the log; the
			// ingested counter and batch-size histogram carry the operational signal.
			logger.debug(`Inserting alert: ${alert.id}`);
			// Queued, not written here: the queue commits it with whatever else arrives in
			// the same flush window, and this resolves once that commit is in (so a GET
			// right after the POST still sees the alert). The repository atomically drops
			// any resolved copy of this id — a re-firing alert must never show as both
			// firing and resolved.
			const result = await this.ingestQueue.enqueue(this.normalizeIncoming(alert));
			// The field beats the tag; either one PRESENT is an instruction, absent is silence.
			const sent = alert.owner !== undefined ? alert.owner : alert.tags?.['owner'];
			if (sent === undefined) return result;
			const requested = sent?.trim() ?? '';
			const decide =
				requested === ''
					? () => this.applyWebhookUnassign(alert)
					: () => this.applyWebhookOwner(alert, requested);
			return { ...result, owner: await this.serializeOwnerDecision(alert.id, decide) };
		} catch (error) {
			logger.error('Error inserting alert', error);
			throw error;
		}
	}

	// Webhook owner decisions for one alert run in arrival order. The resolver can take a
	// while (a directory lookup), and a later "owner removed" must not be overtaken by an
	// earlier assignment that finishes after it — the last message wins, as the sender
	// expects. Keyed by alert id; an entry is dropped once its chain has drained.
	private ownerDecisions = new Map<string, Promise<unknown>>();

	private serializeOwnerDecision<T>(alertId: string, decide: () => Promise<T>): Promise<T> {
		const previous = this.ownerDecisions.get(alertId) ?? Promise.resolve();
		const next = previous.then(decide, decide);
		this.ownerDecisions.set(alertId, next);
		const drop = () => {
			if (this.ownerDecisions.get(alertId) === next) this.ownerDecisions.delete(alertId);
		};
		void next.then(drop, drop);
		return next;
	}

	// The owner a webhook named, applied once the row is committed. A default, not an
	// authority: it fills an empty owner and never replaces one — a person's manual
	// assignment survives every re-fire, and a changed value unassigns nobody (an EMPTY
	// value does: applyWebhookUnassign). Writes the history line the UI shows; fires no
	// owner_assigned callback (that is for a person's decision — and the receiver is often
	// the monitor that sent this).
	private async applyWebhookOwner(alert: IncomingAlert, requested: string): Promise<WebhookOwnerOutcome> {
		if (!this.webhookOwnerResolver) return 'not_found';
		try {
			const current = await this.alertRepo.getAlert(alert.id);
			if (current?.ownerId) return 'kept';
			const { user, failure } = await this.webhookOwnerResolver.lookup(requested);
			if (!user) {
				// Left unassigned either way; the log says whether that is a verdict or not.
				const why = failure
					? `could not be resolved (${failure}); the next webhook retries`
					: 'matches no user';
				logger.warn(`Alert ${alert.id}: owner "${requested}" from the ${alert.type} webhook ${why}`);
				return 'not_found';
			}
			await this.alertRepo.updateAlertOwner(alert.id, Number(user.id));
			this.markSnapshotsStale();
			await this.recordHistoryEvent(
				alert.id,
				AlertHistoryEventType.OWNER_ASSIGNED,
				`Assigned to ${user.fullName} from the ${alert.type} webhook`,
				`${alert.type} webhook`
			);
			return 'assigned';
		} catch (error) {
			logger.error(`Alert ${alert.id}: applying the webhook owner failed`, error);
			return 'not_found';
		}
	}

	// The webhook sent `owner` empty ("" or null): the source says nobody owns this now.
	// Goes through setAlertOwner like a person's unassign, so the alert leaves its incident,
	// the history says who did it, and owner_unassigned fires — an incident left without an
	// owner is something downstream wants to hear about. Idempotent on an unowned alert.
	private async applyWebhookUnassign(alert: IncomingAlert): Promise<WebhookOwnerOutcome> {
		try {
			const current = await this.alertRepo.getAlert(alert.id);
			if (!current?.ownerId) return 'unassigned';
			await this.setAlertOwner(alert.id, null, false, `${alert.type} webhook`, null);
			return 'unassigned';
		} catch (error) {
			logger.error(`Alert ${alert.id}: removing the owner for the webhook failed`, error);
			return 'kept';
		}
	}

	setWebhookOwnerResolver(resolver: WebhookOwnerResolver): void {
		this.webhookOwnerResolver = resolver;
	}

	// One transaction and ONE snapshot invalidation per batch — the two per-webhook
	// costs that pinned the single core under a burst.
	private async flushIngestBatch(batch: IngestAlert[]): Promise<IngestRowResult[]> {
		const results = await this.alertRepo.insertOrUpdateAlerts(batch);
		this.markSnapshotsStale();
		const refiredIds = batch.filter((_, i) => results[i]?.refired).map((alert) => alert.id);
		// Best-effort, like the deletion cleanup: the alerts are committed either way.
		if (refiredIds.length > 0) {
			try {
				await this.onAlertsRefired?.(refiredIds);
			} catch (refireError) {
				logger.error(`Satellite update failed for ${refiredIds.length} re-fired alert(s)`, refireError);
			}
		}
		ingestBatchSize.observe(batch.length);
		// In-memory increment; this is the single funnel every webhook source flows
		// through, so one counter covers all of them.
		for (const alert of batch) {
			alertsIngestedTotal.inc({ type: alert.type ?? 'unknown', severity: alert.severity });
		}
		return results;
	}

	// Write paths that must see every ingest that arrived before them wait for the
	// queue first; otherwise an alert POSTed a millisecond before its resolve would be
	// committed after it and reappear as firing.
	// Draining commits the queue but only marks the snapshots stale; a caller that then
	// resolves a query against the snapshot (bulk-by-query) would act on a view up to
	// one refresh window behind the database — resolving an alert a webhook just
	// downgraded, skipping one it just raised. User actions read fresh, so any pending
	// webhook staleness is turned into a hard invalidate here, at the cost of the one
	// rebuild per user action that every write path already pays.
	private async drainIngest(): Promise<void> {
		await this.ingestQueue.drain();
		if (this.ingestedSinceInvalidate) this.invalidateSnapshots();
	}

	// Timed silences expire lazily: every listing first sweeps alerts whose silence window
	// has passed back to unsilenced, with a history entry so the timeline explains the flip.
	private async expireSilences(): Promise<void> {
		const expiredIds = await this.alertRepo.clearExpiredSilences(new Date().toISOString());
		if (expiredIds.length > 0) this.invalidateActive();
		if (expiredIds.length > 0) alertsUnsilencedTotal.inc(expiredIds.length);
		await Promise.all(
			expiredIds.map((id) =>
				this.recordHistoryEvent(id, AlertHistoryEventType.UNSILENCED, 'Silence expired', null)
			)
		);
		await this.runDailyReset();
	}

	// Org-wide daily reset (opt-in per target): once the configured hour passes, each enabled
	// target is reset — every silence clears whatever its remaining window, and/or every
	// comment made up to that hour is deleted — so the whole board starts the day clean.
	// Piggybacks on the same lazy sweep as timed expiry, so it needs no scheduler; a marker
	// per target records which daily occurrence was already applied, letting silences and
	// comments created after the hour survive until the next day's occurrence.
	private async runDailyReset(): Promise<void> {
		const settings = await this.alertRepo.getDailyResetSettings();
		if (!settings.silences.enabled && !settings.comments.enabled) return;

		const occurrence = latestOccurrence(settings.hour);
		const due = (target: DailyResetTarget) =>
			target.enabled &&
			!(target.lastClearedAt && new Date(target.lastClearedAt).getTime() >= occurrence.getTime());

		if (due(settings.silences)) await this.resetSilences(occurrence);
		if (due(settings.comments)) await this.resetComments(occurrence);
	}

	// Mark first: if history writes fail the reset is not retried in a loop, and the sweep
	// itself is transactional either way. The occurrence is also the clearing cutoff, so a
	// late sweep (nothing listed alerts for a while) leaves silences created after the
	// hour alone — they belong to the next day's reset.
	private async resetSilences(occurrence: Date): Promise<void> {
		await this.alertRepo.markDailyResetCleared('silences', occurrence.toISOString());
		const clearedIds = await this.alertRepo.clearSilencesEstablishedBy(occurrence.toISOString());
		if (clearedIds.length > 0) this.invalidateActive();
		if (clearedIds.length > 0) alertsUnsilencedTotal.inc(clearedIds.length);
		if (clearedIds.length > 0) {
			logger.info(`Daily reset cleared ${clearedIds.length} silence(s)`);
		}
		await Promise.all(
			clearedIds.map((id) =>
				this.recordHistoryEvent(id, AlertHistoryEventType.UNSILENCED, 'Silence cleared by daily reset', null)
			)
		);
	}

	// Same shape for comments: every comment made before the occurrence goes, on active
	// and resolved alerts alike. The comments themselves are not recoverable, so each
	// affected alert gets one COMMENTS_CLEARED entry in its timeline (the original
	// COMMENT_ADDED entries stay — the timeline still shows that a discussion happened).
	// lastComment rides both alert lists: the active and hot resolved lists drop, the
	// resolved archive is only marked stale (a field changed on rows already there — the
	// same rule as a single comment, see invalidateResolvedRow). Marker first here too:
	// should the delete fail, the comments survive until the next occurrence — the
	// harmless failure mode — instead of every listing retrying (and failing) the sweep.
	private async resetComments(occurrence: Date): Promise<void> {
		await this.alertRepo.markDailyResetCleared('comments', occurrence.toISOString());
		const { alertIds, deleted } = await this.alertCommentsRepo.deleteCommentsCreatedBefore(
			occurrence.toISOString()
		);
		if (deleted === 0) return;
		this.invalidateActive();
		this.invalidateResolvedRow();
		alertCommentsClearedTotal.inc(deleted);
		logger.info(`Daily reset deleted ${deleted} comment(s) on ${alertIds.length} alert(s)`);
		await Promise.all(
			alertIds.map((id) =>
				this.recordHistoryEvent(
					id,
					AlertHistoryEventType.COMMENTS_CLEARED,
					'Comments cleared by daily reset',
					null
				)
			)
		);
	}

	async getDailyResetSettings(): Promise<DailyResetSettings> {
		return this.alertRepo.getDailyResetSettings();
	}

	async updateDailyResetSettings(updates: UpdateDailyResetSettings): Promise<DailyResetSettings> {
		// Turning comment deletion on, or moving its hour, arms it for the NEXT occurrence of
		// the hour in force (the repository writes the marker in the same transaction as the
		// settings). Without this, an hour that has already passed today would make the very
		// next listing delete every comment older than that hour — the whole history, with no
		// way back — while the setting reads "every day at HH:00". Silences keep their
		// immediate first run: a cleared silence is recoverable, and the clean-board-now
		// effect is the point.
		const settings = await this.alertRepo.updateDailyResetSettings(updates, (hour) =>
			latestOccurrence(hour).toISOString()
		);
		// The next compute may run the daily reset under the new settings (e.g. a reset
		// hour that has already passed today) — don't leave that behind a fresh snapshot.
		this.invalidateActive();
		return settings;
	}

	// Attaches each alert's newest comment text (the optional "Last Comment" table column).
	// Best-effort: a failed lookup must never break the listing itself.
	private async attachLastComments(alerts: Alert[]): Promise<Alert[]> {
		if (alerts.length === 0) return alerts;
		try {
			const latest = await this.alertCommentsRepo.getLatestCommentsByAlertIds(alerts.map((a) => a.id));
			return alerts.map((alert) => ({ ...alert, lastComment: latest[alert.id] ?? null }));
		} catch (error) {
			logger.error('Failed to attach last comments to alerts', error);
			return alerts;
		}
	}

	// Attaches each alert's firing/unresolve transition timestamps (normalized ISO,
	// sorted, deduped): status-history "firing" records plus UNRESOLVED events — the
	// latter carry the actual unresolve moment, which the status trigger doesn't.
	// Best-effort: a failed lookup must never break the listing.
	private async attachFiringTimes(alerts: Alert[]): Promise<Alert[]> {
		if (alerts.length === 0) return alerts;
		try {
			const alertIds = alerts.map((alert) => alert.id);
			const [firingRows, unresolveEvents] = await Promise.all([
				this.alertRepo.getFiringTimesByAlert(alertIds),
				this.alertHistoryRepo.getEventTimesByType(AlertHistoryEventType.UNRESOLVED, alertIds),
			]);
			return alerts.map((alert) => {
				const merged = [...(firingRows[alert.id] ?? []), ...(unresolveEvents[alert.id] ?? [])].map(toIsoUtc);
				if (merged.length === 0) return alert;
				return { ...alert, firingTimes: [...new Set(merged)].sort() };
			});
		} catch (error) {
			logger.error('Failed to attach firing times to alerts', error);
			return alerts;
		}
	}

	async getAllAlerts(): Promise<Alert[]> {
		return (await this.activeSnapshot.get()).value;
	}

	// Silences expire first (a write, on this thread), then the list is built — by the
	// worker thread when one is on, else inline. See ActiveListBuilder for what a build
	// does and why it is cheap when little changed.
	private async computeAllAlerts(): Promise<Alert[]> {
		const endTimer = snapshotComputeDuration.startTimer({ list: 'active' });
		try {
			logger.info('Fetching all alerts');
			await this.expireSilences();
			const { alerts, fingerprint } = await this.buildActiveList();
			listFingerprints.set(alerts, fingerprint);
			return alerts;
		} catch (error) {
			logger.error('Error fetching alerts', error);
			throw error;
		} finally {
			endTimer();
		}
	}

	private async buildActiveList(): Promise<ActiveListBuild> {
		if (!this.snapshotWorker) return this.inlineBuilder.build();
		try {
			return await this.snapshotWorker.build();
		} catch (error) {
			// The worker is replaced on the next build; this one must still answer.
			logger.warn('snapshot worker build failed, building the alerts list inline', { extraArgs: { err: error } });
			return this.inlineBuilder.build();
		}
	}

	// silencedUntil (ISO) bounds the silence; null means until manually unsilenced. An
	// optional note is stored as a regular comment by the acting user, and — mirroring
	// resolve — whoever silences the alert takes ownership of it.
	async silenceAlert(
		id: string,
		actor: { id: string | null; name: string | null },
		silencedUntil: string | null,
		comment?: string
	): Promise<Alert | null> {
		try {
			logger.info(`Silencing alert with id: ${id}`);
			// Normalize to UTC before persisting: expiry uses lexicographic string comparison,
			// which is only correct when every stored value shares the same ISO-UTC format.
			const normalizedSilencedUntil = silencedUntil ? toIsoUtc(silencedUntil) : null;
			let alert = await this.alertRepo.silenceAlert(id, normalizedSilencedUntil);
			this.invalidateActive();
			if (alert) {
				alertsSilencedTotal.inc();
				const description = normalizedSilencedUntil
					? `Alert silenced until ${normalizedSilencedUntil}`
					: 'Alert silenced';
				await this.recordHistoryEvent(id, AlertHistoryEventType.SILENCED, description, actor.name);
				await this.emitCallback('silenced', alert, actor, { silencedUntil: normalizedSilencedUntil, comment });
				if (actor.id != null && Number.isFinite(Number(actor.id))) {
					// setAlertOwner also records the "Assigned to …" history event.
					alert = (await this.setAlertOwner(id, actor.id, false, actor.name, actor.id)) ?? alert;
				}
				if (comment && actor.id != null) {
					await this.createComment({ alertId: id, userId: actor.id, comment }, actor.name);
				}
			}
			return alert;
		} catch (error) {
			logger.error('Error silencing alert', error);
			throw error;
		}
	}

	async markAlertRead(id: string): Promise<Alert | null> {
		try {
			logger.info(`Marking alert as read: ${id}`);
			const updated = await this.alertRepo.markAlertRead(id);
			this.invalidateActive();
			return updated;
		} catch (error) {
			logger.error('Error marking alert as read', error);
			throw error;
		}
	}

	async unsilenceAlert(id: string, actorName?: string | null, actorId?: string | null): Promise<Alert | null> {
		try {
			logger.info(`Unsilencing alert with id: ${id}`);
			const alert = await this.alertRepo.unsilenceAlert(id);
			this.invalidateActive();
			if (alert) {
				alertsUnsilencedTotal.inc();
				await this.recordHistoryEvent(id, AlertHistoryEventType.UNSILENCED, 'Alert unsilenced', actorName);
				await this.emitCallback('unsilenced', alert, { id: actorId ?? null, name: actorName ?? null });
			}
			return alert;
		} catch (error) {
			logger.error('Error unsilencing alert', error);
			throw error;
		}
	}
	// endregion

	// region resolved
	async getAllResolvedAlerts(): Promise<Alert[]> {
		return (await this.resolvedArchive().get()).value;
	}

	// `cutoff` null builds the archive (every resolved alert), a date the hot list.
	private async computeResolvedAlerts(cutoff: Date | null): Promise<Alert[]> {
		const endTimer = snapshotComputeDuration.startTimer({ list: cutoff ? 'resolved' : 'resolved_archive' });
		try {
			logger.info(
				cutoff ? `Fetching resolved alerts since ${cutoff.toISOString()}` : 'Fetching all resolved alerts'
			);
			let alerts = cutoff
				? await this.resolvedAlertRepo.getResolvedAlertsSince(cutoff)
				: await this.resolvedAlertRepo.getAllResolvedAlerts();
			// Resolved alerts are enriched exactly like active ones. The added tags, links,
			// summary and severity are how an alert is DESCRIBED, and that description
			// shouldn't change the instant it resolves: the Resolved view would show raw
			// values, and any action whose filter matches an enrichment-added tag would
			// stop offering itself (and would template its payload from unenriched values).
			//
			// Mute policies are deliberately not applied here: muting suppresses a firing
			// alert, so "Muted" carries no meaning once the alert is resolved.
			if (this.enrichmentBL) {
				alerts = await this.enrichmentBL.applyEnrichments(alerts);
			}
			return await this.attachIncidentIds(await this.attachLastComments(await this.attachFiringTimes(alerts)));
		} catch (error) {
			logger.error('Error fetching resolved alerts', error);
			throw error;
		} finally {
			endTimer();
		}
	}

	// manualActor differentiates the two resolve flows: pass it (even with null fields) when
	// a user resolved the alert from the UI — a RESOLVED history event is recorded with their
	// name, they become the alert's owner, and an optional resolve note is stored as a
	// regular comment. Leave it undefined for API-driven resolution (a source reporting the
	// alert as recovered), which only gets the automatic status-transition entry.
	// A source reported that an alert is resolved (custom or Grafana webhook). If it is
	// firing here, resolve it as usual. If it is not, and the source sent the whole alert
	// (name, tags, ...), record the episode it describes — fired at its startsAt (or at
	// the resolve moment when it sent none), resolved at its endsAt (or now) — so the
	// incident is not silently lost. An id-only resolve, or one for an alert already
	// resolved, changes nothing: retries must stay harmless.
	// A firing alert resolved by a full payload takes that payload's metadata with it
	// (see applySourceMetadata), so the resolved record shows what the source last said.
	async resolveFromSource(alertId: string, episode?: SourceResolvedEpisode): Promise<SourceResolveResult> {
		await this.drainIngest();
		if (await this.alertRepo.getAlert(alertId)) {
			return { resolved: await this.resolveActive(alertId, { sourceAlert: episode?.alert }), created: false };
		}
		if (!episode || (await this.resolvedAlertRepo.getResolvedAlert(alertId))) {
			logger.warn(`Resolve for ${alertId} with no firing alert; nothing recorded`);
			return { resolved: false, created: false };
		}
		const nowMs = Date.now();
		const endMs = episode.endsAt ? new Date(episode.endsAt).getTime() : NaN;
		// A missing, unparseable or future end is "now": the source says it is over.
		const resolvedMs = !isNaN(endMs) && endMs <= nowMs ? endMs : nowMs;
		const startMs = episode.alert.startsAt ? new Date(episode.alert.startsAt).getTime() : NaN;
		// No start (or one after the end) collapses the episode onto the resolve moment;
		// the history then ends on 'resolved' — see insertResolvedOnlyEpisode.
		const resolvedAt = new Date(resolvedMs).toISOString();
		const startsAt = !isNaN(startMs) && startMs <= resolvedMs ? new Date(startMs).toISOString() : resolvedAt;
		const outcome = this.resolvedAlertRepo.insertResolvedOnlyEpisode(
			{
				...this.normalizeIncoming(episode.alert),
				startsAt,
				updatedAt: resolvedAt,
				createdAt: resolvedAt,
				isSilenced: false,
			},
			startsAt,
			resolvedAt
		);
		// A firing committed between the check above and the insert: resolve it normally.
		if (outcome === 'active') {
			return { resolved: await this.resolveActive(alertId, { sourceAlert: episode.alert }), created: false };
		}
		if (outcome === 'exists') return { resolved: false, created: false };
		this.invalidateResolved();
		alertsResolvedTotal.inc({ mode: 'resolve_only' });
		logger.info(`Recorded resolve-only episode for ${alertId} (${startsAt} → ${resolvedAt})`);
		return { resolved: false, created: true };
	}

	async resolveAlert(
		activeAlertId: string,
		manualActor?: ManualResolveActor,
		comment?: string,
		options: ManualResolveOptions = {}
	): Promise<boolean> {
		return this.resolveActive(activeAlertId, { manualActor, comment, fireCallback: options.fireCallback });
	}

	// What a source sent along with its resolve, applied over the firing alert: the same
	// fields a firing update rewrites (never startsAt, owner or the silence/dismiss
	// state). Fields the payload left out keep their stored value, so a lean resolve
	// can't blank a summary or reset severity to the default. Tags are replaced, as on
	// a firing update; a full payload always carries them. The tags that carry a field
	// (fix, team) follow the field: kept unless the resolve sent one.
	private applySourceMetadata(stored: Alert, incoming: IncomingAlert): Alert {
		const sent = this.normalizeIncoming(incoming);
		const severitySent = Boolean(incoming.severity?.trim() || incoming.tags?.['severity']);
		const teamSent = Boolean(incoming.team?.trim() || incoming.tags?.['team']);
		const severity = severitySent ? sent.severity : stored.severity;
		const tags: Record<string, string> = { ...sent.tags, severity };
		if (!('fix' in tags) && stored.tags.fix !== undefined) tags.fix = stored.tags.fix;
		if (!teamSent && stored.tags.team !== undefined) tags.team = stored.tags.team;
		return {
			...stored,
			severity,
			team: teamSent ? sent.team : stored.team,
			tags,
			alertName: sent.alertName || stored.alertName,
			alertUrl: sent.alertUrl || stored.alertUrl,
			summary: sent.summary || stored.summary,
			runbookUrl: sent.runbookUrl || stored.runbookUrl,
			links: sent.links?.length ? sent.links : stored.links,
		};
	}

	private async resolveActive(activeAlertId: string, options: ResolveActiveOptions): Promise<boolean> {
		const { manualActor, comment, sourceAlert, fireCallback = true } = options;
		await this.drainIngest();
		try {
			logger.info(`Resolving alert with id: ${activeAlertId}`);

			// Get the active alert
			const alert = await this.alertRepo.getAlert(activeAlertId);
			if (!alert) {
				logger.warn(`Alert with id ${activeAlertId} not found, nothing to resolve`);
				return false;
			}
			// A signed-in person (an actor with an id) cannot resolve an auto-fixed alert; a
			// source reporting recovery — webhooks, the API token — has no user and can. The
			// fix tag is read as the user sees it: enrichment rules may add or replace it,
			// and the snapshot, the UI and the bulk preflight all judge the enriched value.
			if (manualActor?.id != null) {
				const effective = this.enrichmentBL ? (await this.enrichmentBL.applyEnrichments([alert]))[0] : alert;
				if (isAutoFixed(effective)) throw new AutoFixResolveError([alert.id]);
			}

			// Insert into resolved table
			await this.resolvedAlertRepo.insertResolvedAlert(
				sourceAlert ? this.applySourceMetadata(alert, sourceAlert) : alert
			);

			// Remove from active table
			await this.alertRepo.deleteAlert(activeAlertId);
			this.invalidateActive();
			this.invalidateResolved();
			alertsResolvedTotal.inc({ mode: manualActor !== undefined ? 'manual' : 'auto' });

			if (manualActor !== undefined) {
				await this.recordHistoryEvent(
					activeAlertId,
					AlertHistoryEventType.RESOLVED,
					'Alert resolved manually',
					manualActor.name
				);

				// Whoever resolved the alert takes ownership of it.
				const takesOwnership = manualActor.id != null && Number.isFinite(Number(manualActor.id));
				if (takesOwnership) {
					await this.resolvedAlertRepo.updateResolvedAlertOwner(activeAlertId, Number(manualActor.id));
					this.invalidateResolvedRow();
				}

				// The alert as it now sits in the resolved table.
				if (fireCallback) {
					await this.emitCallback(
						'resolved',
						{
							...alert,
							status: AlertStatus.RESOLVED,
							isSilenced: false,
							isResolved: true,
							ownerId: takesOwnership ? manualActor.id : alert.ownerId,
						},
						manualActor,
						{ comment: comment ?? null }
					);
				}

				if (comment && manualActor.id != null) {
					await this.createComment(
						{ alertId: activeAlertId, userId: manualActor.id, comment },
						manualActor.name
					);
				}
			}

			logger.info(`Resolved alert ${activeAlertId}`);
			return true;
		} catch (error) {
			logger.error(`Error resolving alert ${activeAlertId}`, error);
			throw error;
		}
	}

	async resolveNonActiveAlerts(activeAlertIds: Set<string>, alertType: AlertType) {
		// The selection below must see every webhook that arrived before this call —
		// a queued-but-uncommitted alert would be skipped here and then land as firing.
		await this.drainIngest();
		try {
			logger.info(`Resolving alerts not in ids for type: ${alertType}`);
			// Get alerts that need to be resolved
			const alertsToResolve = await this.alertRepo.getAlertsNotInIds(activeAlertIds, alertType);

			// Resolve each alert
			for (const alert of alertsToResolve) {
				await this.resolvedAlertRepo.insertResolvedAlert(alert);
			}

			// Delete alerts from active table
			await this.alertRepo.deleteAlertsNotInIds(activeAlertIds, alertType);
			this.invalidateActive();
			this.invalidateResolved();
			if (alertsToResolve.length > 0) alertsResolvedTotal.inc({ mode: 'auto' }, alertsToResolve.length);

			logger.info(`Resolved ${alertsToResolve.length} alerts`);
		} catch (error) {
			logger.error('Error resolving alerts', error);
			throw error;
		}
	}

	// Moves a resolved alert back to the active table as firing — the reverse of resolveAlert.
	async unresolveAlert(alertId: string, actorName?: string | null, actorId?: string | null): Promise<Alert | null> {
		await this.drainIngest();
		try {
			logger.info(`Unresolving alert with id: ${alertId}`);

			const resolved = await this.resolvedAlertRepo.getResolvedAlert(alertId);
			if (!resolved) {
				logger.warn(`Resolved alert with id ${alertId} not found, nothing to unresolve`);
				return null;
			}

			const now = new Date().toISOString();
			const alert: Alert = {
				...resolved,
				status: AlertStatus.FIRING,
				// Resolving cleared any silence, so the alert always comes back audible.
				isSilenced: false,
				// Restored as unread (matches the is_read = 0 the repository writes) so the
				// returned alert renders with the unread treatment without waiting for a refetch.
				isRead: false,
				// Unresolving starts a NEW firing episode: "Started At" means the last
				// transition into firing, so it stamps the unresolve moment — not the original
				// start, which would make a re-activated alert look ancient. The original
				// start stays visible in the history timeline, and filtered/unfiltered views
				// now agree (the UNRESOLVED event and starts_at carry the same moment).
				startsAt: now,
				updatedAt: now,
			};

			await this.alertRepo.restoreAlert(alert);
			await this.resolvedAlertRepo.deleteResolvedAlert(alertId);
			this.invalidateActive();
			this.invalidateResolved();
			await this.recordHistoryEvent(
				alertId,
				AlertHistoryEventType.UNRESOLVED,
				'Alert moved back to firing',
				actorName
			);
			await this.emitCallback('unresolved', alert, { id: actorId ?? null, name: actorName ?? null });

			logger.info(`Unresolved alert ${alertId}`);
			return alert;
		} catch (error) {
			logger.error(`Error unresolving alert ${alertId}`, error);
			throw error;
		}
	}

	/**
	 * Permanently deletes a resolved alert. Returns whether a row actually left
	 * the resolved table — an id naming an unknown or still-active alert deletes
	 * nothing, so callers can answer 404 instead of a 200 that changed nothing.
	 */
	async deleteResolvedAlert(alertId: string, actor?: AlertCallbackActor): Promise<boolean> {
		await this.drainIngest();
		try {
			logger.info(`Permanently deleting resolved alert with id: ${alertId}`);
			// The row is gone after the delete, so the callback's snapshot is read first —
			// only when a callback actually listens.
			const snapshot = this.callbackDispatcher?.wants('deleted')
				? await this.resolvedAlertRepo.getResolvedAlert(alertId)
				: null;
			const deleted = await this.resolvedAlertRepo.deleteResolvedAlert(alertId);
			// Only a row that actually left the resolved table counts as permanent
			// deletion — an id naming a still-active alert must not shed its satellites.
			// Satellite cleanup is BEST-EFFORT: the alert row is already gone, so a
			// cleanup failure must not fail the request or — worse — skip the snapshot
			// invalidation below and keep serving the deleted alert from cache. A row
			// orphaned by a failed cleanup is bounded by the retention policy. One
			// listener failing must not starve the others.
			if (deleted > 0) {
				for (const listener of this.permanentDeletionListeners) {
					try {
						await listener(alertId);
					} catch (cleanupError) {
						logger.error(`Satellite cleanup failed for deleted alert ${alertId}`, cleanupError);
					}
				}
				await this.emitCallback('deleted', snapshot, actor ?? { id: null, name: null });
			}
			this.invalidateResolved();
			return deleted > 0;
		} catch (error) {
			logger.error('Error deleting resolved alert', error);
			throw error;
		}
	}
	// endregion

	// Aggregates for the Insights page, computed over the FULL history and reduced
	// server-side — the client never receives per-alert rows, so page cost does not
	// grow with installation size. The pure computation lives in
	// bl/analytics/computeAlertAnalytics for direct testing.
	//
	// Deliberately NOT range-limited at the SQL layer: episodes must include
	// pre-window rows (MTBF gaps and re-fire checks cross the boundary) and every
	// window needs its previous-period twin for deltas, so a naive WHERE clause
	// would change results. The full scans are amortized by the snapshot caches
	// below; revisit with incremental episode materialization if history tables
	// reach the millions of rows where reconstruction itself becomes the cost.
	async getAlertAnalytics(query: AlertAnalyticsQuery): Promise<AlertAnalytics> {
		const { from, timeZone, filters, expression, search, tagKey } = query;
		const to = query.to ?? new Date().toISOString();
		const [activeSnapshot, resolvedSnapshot, historySnapshot, eventsSnapshot, ownersSnapshot] = await Promise.all([
			this.activeSnapshot.get(),
			this.resolvedArchive().get(),
			this.historyRowsSnapshot.get(),
			this.eventTimesSnapshot.get(),
			this.ownersSnapshot.get(),
		]);
		const owners = ownersSnapshot.value;

		// Content-keyed on every input snapshot plus the params. `to` enters the key AS
		// REQUESTED: an explicit end time keys its own entry, while the default (null =
		// now, stamped just above) shares one — with unchanged inputs the episode content
		// under a moving now is identical, and the TTL bounds the only real drift (a new
		// empty trailing bucket on the dense axis). ttl <= 0 bypasses.
		const cacheTtl = analyticsCacheTtlMs();
		const cacheKey = [
			activeSnapshot.etag,
			resolvedSnapshot.etag,
			historySnapshot.etag,
			eventsSnapshot.etag,
			// Owners participate: dashboard scopes can filter by owner display name.
			ownersSnapshot.etag,
			stableQueryKey({ from, to: query.to, timeZone, filters, search, expression, tagKey }),
		].join('|');
		if (cacheTtl > 0) {
			const cached = this.analyticsCache.get(cacheKey);
			if (cached && Date.now() - cached.computedAt < cacheTtl) return cached.value;
		}
		const historyRows = historySnapshot.value;
		const eventRows = eventsSnapshot.value;

		// Dashboard scoping: the SAME filter/search semantics the alerts list uses, so
		// the Insights numbers agree with what that dashboard shows. Alerts deleted from
		// both tables cannot match a filter and drop out with it.
		let allowedAlertIds: Set<string> | undefined;
		const hasFilters = filters && Object.keys(filters).length > 0;
		const hasSearch = !!search?.trim();
		const expressionPredicate = compileAlertExpressionText(expression);
		if (hasFilters || hasSearch || expressionPredicate) {
			let candidates = [...activeSnapshot.value, ...resolvedSnapshot.value];
			if (hasFilters) {
				candidates = candidates.filter((alert) => alertMatchesFilters(alert, filters, owners));
			}
			if (expressionPredicate) {
				candidates = candidates.filter((alert) => expressionPredicate(alert, owners));
			}
			if (hasSearch) {
				candidates = searchAlerts(candidates, search as string);
			}
			allowedAlertIds = new Set(candidates.map((alert) => alert.id));
		}

		const analytics = computeAlertAnalytics({
			episodes: historyRows.map((row) => ({
				alertId: row.alert_id,
				status: row.status,
				at: toIsoUtc(row.archived_at),
			})),
			events: eventRows.map((row) => ({
				alertId: row.alert_id,
				at: toIsoUtc(row.created_at),
				actorName: row.actor_name,
			})),
			activeAlerts: activeSnapshot.value,
			resolvedAlerts: resolvedSnapshot.value,
			from,
			to,
			timeZone,
			allowedAlertIds,
			tagKey,
		});
		if (cacheTtl > 0) {
			this.analyticsCache.set(cacheKey, { value: analytics, computedAt: Date.now() });
		}
		return analytics;
	}

	// region history
	// The full merged timeline, or one page of it (`page`): the merge still reads every
	// row of this one alert (two indexed lookups, cheap even for thousands), then cuts the
	// page, so a page is always a slice of the same ordering a full read would give.
	async getAlertHistory(alertId: string, page?: AlertHistoryPage): Promise<AlertHistory> {
		// Merge two sources: automatic status transitions (trigger-populated) and user-driven
		// events (ownership, silencings, actions, comments), newest first.
		const [statusHistory, events] = await Promise.all([
			this.resolvedAlertRepo.getAlertHistory(alertId),
			this.alertHistoryRepo.getEvents(alertId),
		]);

		const eventEntries: AlertHistoryData[] = events.map((row) => ({
			date: toIsoUtc(row.created_at),
			eventType: row.event_type as AlertHistoryEventType,
			actorName: row.actor_name ?? undefined,
			description: row.description ?? undefined,
		}));

		// A manual resolve records a RESOLVED event (with the acting user) AND fires the
		// automatic status trigger. Suppress the trigger's entry when a manual-resolve event
		// sits right next to it, so the timeline shows one entry per resolve — with the actor
		// for manual resolves, without one for API/source-driven resolution. (Unresolve needs
		// no counterpart: restoreAlert deletes the trigger's re-insert row, leaving the
		// UNRESOLVED event as the transition's single record.)
		// Manual-resolve instants bucketed by MANUAL_RESOLVE_WINDOW_MS, so each status row
		// checks three buckets instead of every manual resolve (a flapping alert has
		// thousands of each; the pairwise form was quadratic).
		const manualResolveBuckets = new Map<number, number[]>();
		for (const e of eventEntries) {
			if (e.eventType !== AlertHistoryEventType.RESOLVED) continue;
			const t = new Date(e.date).getTime();
			const bucket = Math.floor(t / MANUAL_RESOLVE_WINDOW_MS);
			(manualResolveBuckets.get(bucket) ?? manualResolveBuckets.set(bucket, []).get(bucket))?.push(t);
		}
		const coveredByManualResolve = (entry: { date: string; status?: AlertStatus }): boolean => {
			if (entry.status === AlertStatus.FIRING || manualResolveBuckets.size === 0) return false;
			const t = new Date(toIsoUtc(entry.date)).getTime();
			const bucket = Math.floor(t / MANUAL_RESOLVE_WINDOW_MS);
			for (const b of [bucket - 1, bucket, bucket + 1]) {
				const times = manualResolveBuckets.get(b);
				if (times && times.some((m) => Math.abs(m - t) < MANUAL_RESOLVE_WINDOW_MS)) return true;
			}
			return false;
		};

		// Exact-duplicate transitions collapse to one entry: unresolve re-inserts used to
		// stamp the trigger row with the ORIGINAL starts_at, so older alerts carry several
		// identical "firing" rows at the same instant.
		const seenTransitions = new Set<string>();
		const statusEntries: AlertHistoryData[] = statusHistory.data
			.filter((entry) => !coveredByManualResolve(entry))
			.filter((entry) => {
				const key = `${entry.status}@${toIsoUtc(entry.date)}`;
				if (seenTransitions.has(key)) return false;
				seenTransitions.add(key);
				return true;
			})
			.map((entry) => ({
				...entry,
				date: toIsoUtc(entry.date),
				eventType: AlertHistoryEventType.STATUS_CHANGED,
				description: entry.status === AlertStatus.FIRING ? 'Alert started firing' : 'Alert resolved',
			}));

		const data = [...statusEntries, ...eventEntries];

		// Synthesize a "last update received" entry from the alert row's updated_at (not
		// persisted — updates are upserts and write no history). Without it, an alert
		// whose only real entries predate an active time window shows an empty history
		// log even though its recent update is what keeps it in the list (e.g. fired
		// 23:00 yesterday, updated 00:01, window "Today"). Skipped when an entry already
		// sits at that moment (a fresh alert whose updated_at still equals starts_at).
		const alertRow =
			(await this.alertRepo.getAlert(alertId)) ?? (await this.resolvedAlertRepo.getResolvedAlert(alertId));
		if (alertRow?.updatedAt) {
			const updatedIso = toIsoUtc(alertRow.updatedAt);
			const updatedMs = new Date(updatedIso).getTime();
			const covered = data.some((entry) => Math.abs(new Date(entry.date).getTime() - updatedMs) < 1_000);
			if (!isNaN(updatedMs) && !covered) {
				data.push({
					date: updatedIso,
					eventType: AlertHistoryEventType.UPDATED,
					description: 'Last update received from the source',
				});
			}
		}

		// Newest first. Exact ties keep the order the entries arrive in: status rows come
		// from the repository newest-written first (history_id DESC), so two transitions in
		// the same millisecond stay in the order they happened, whichever way round — and a
		// resolve-only episode without a start time ends on 'resolved' (written second).
		// Array.prototype.sort is stable.
		data.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

		if (!page?.limit) return { alertId, data, total: data.length, nextCursor: null };
		return { alertId, ...cutHistoryPage(data, page.limit, page.cursor), total: data.length };
	}
	// endregion

	// region owner
	// Assign `actor` to each listed alert that has no owner yet, in whichever table it
	// lives; owned alerts are left alone. Grouping into an incident uses this to make
	// the creator responsible for the members nobody had picked up. A tokenless actor
	// (API token) has no user to assign, so nothing happens.
	async claimUnownedAlerts(alertIds: string[], actor: { id: number | null; name: string | null }): Promise<string[]> {
		if (actor.id === null) return [];
		const ownerId = String(actor.id);
		const claimed: string[] = [];
		for (const alertId of alertIds) {
			const active = await this.alertRepo.getAlert(alertId);
			const alert = active ?? (await this.resolvedAlertRepo.getResolvedAlert(alertId));
			if (!alert || alert.ownerId) continue;
			await this.setAlertOwner(alertId, ownerId, active === null, actor.name, ownerId);
			claimed.push(alertId);
		}
		return claimed;
	}

	async unclaimAlertsIfOwnedBy(
		alertIds: string[],
		expectedOwnerId: number,
		actor: { id: number | null; name: string | null }
	): Promise<void> {
		const expected = String(expectedOwnerId);
		const actorId = actor.id !== null ? String(actor.id) : null;
		for (const alertId of alertIds) {
			const active = await this.alertRepo.getAlert(alertId);
			const alert = active ?? (await this.resolvedAlertRepo.getResolvedAlert(alertId));
			if (!alert || alert.ownerId !== expected) continue;
			await this.setAlertOwner(alertId, null, active === null, actor.name, actorId);
		}
	}

	async setAlertOwner(
		alertId: string,
		ownerId: string | null,
		isResolved: boolean,
		actorName?: string | null,
		actorId?: string | null
	): Promise<Alert | null> {
		try {
			logger.info(`Setting owner ${ownerId} for alert: ${alertId} is Resolved ${isResolved}`);
			// Convert string to number for database storage
			const numericOwnerId = ownerId !== null ? parseInt(ownerId, 10) : null;
			const updated = isResolved
				? await this.resolvedAlertRepo.updateResolvedAlertOwner(alertId, numericOwnerId)
				: await this.alertRepo.updateAlertOwner(alertId, numericOwnerId);
			if (isResolved) this.invalidateResolvedRow();
			else this.invalidateActive();

			if (updated) {
				if (numericOwnerId !== null) {
					const owner = await this.userRepo.getUserById(numericOwnerId).catch(() => null);
					const ownerName = owner?.fullName ?? `user #${numericOwnerId}`;
					await this.recordHistoryEvent(
						alertId,
						AlertHistoryEventType.OWNER_ASSIGNED,
						`Assigned to ${ownerName}`,
						actorName
					);
					await this.emitCallback(
						'owner_assigned',
						updated,
						{ id: actorId ?? null, name: actorName ?? null },
						{ ownerId: String(numericOwnerId), ownerName }
					);
				} else {
					await this.recordHistoryEvent(
						alertId,
						AlertHistoryEventType.OWNER_UNASSIGNED,
						'Owner removed',
						actorName
					);
					await this.emitCallback(
						'owner_unassigned',
						updated,
						{ id: actorId ?? null, name: actorName ?? null },
						{
							ownerId: null,
							ownerName: null,
						}
					);
					for (const listener of this.unassignListeners) {
						try {
							await listener(alertId, { id: actorId ?? null, name: actorName ?? null });
						} catch (listenerError) {
							logger.error(`Unassign listener failed for alert ${alertId}`, listenerError);
						}
					}
				}
			}
			return updated;
		} catch (error) {
			logger.error('Error setting alert owner', error);
			throw error;
		}
	}
	// endregion

	// region comments
	// Every created comment is mirrored into the alert history timeline as a COMMENT_ADDED
	// event (actorName identifies who commented); the comment body itself lives only in the
	// Comments tab, so the timeline stays a compact activity log.
	async createComment(
		comment: Omit<AlertComment, 'createdAt' | 'updatedAt' | 'id'>,
		actorName?: string | null
	): Promise<AlertComment> {
		const created = await this.alertCommentsRepo.createComment(comment);
		await this.invalidateListHolding(comment.alertId);
		await this.recordHistoryEvent(
			comment.alertId,
			AlertHistoryEventType.COMMENT_ADDED,
			'Comment added',
			actorName ?? null
		);
		await this.emitCallback(
			'comment_added',
			async () =>
				(await this.alertRepo.getAlert(comment.alertId)) ??
				(await this.resolvedAlertRepo.getResolvedAlert(comment.alertId)),
			{ id: comment.userId, name: actorName ?? null },
			{ comment: comment.comment }
		);
		return created;
	}

	async updateComment(id: string, userId: string, comment: string): Promise<AlertComment | null> {
		const updated = await this.alertCommentsRepo.updateComment(id, userId, comment);
		if (updated) await this.invalidateListHolding(updated.alertId);
		return updated;
	}

	async deleteComment(id: string, userId: string): Promise<void> {
		await this.alertCommentsRepo.deleteComment(id, userId);
		// The comment is gone, so the alert it belonged to is unknown here: both lists.
		this.invalidateActive();
		this.invalidateResolvedRow();
	}

	async getCommentsByAlertId(alertId: string): Promise<AlertComment[]> {
		return await this.alertCommentsRepo.getCommentsByAlertId(alertId);
	}
	// endregion
}
