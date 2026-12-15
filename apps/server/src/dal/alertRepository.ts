import {
	AlertStatus,
	AlertType,
	normalizeAlertSeverity,
	Alert as SharedAlert,
	DailyResetSettings,
	DailyResetTargetUpdate,
	UpdateDailyResetSettings,
} from '@OpsiMate/shared';
import Database from 'better-sqlite3';
import { runAsync } from './db';
import { MS_PER_MINUTE, toIsoUtc } from '../utils/time';
import { AlertRow, TableInfoRow } from './models';

export type IngestAlert = Omit<SharedAlert, 'createdAt' | 'isSilenced'>;

interface IngestStatements {
	upsert: Database.Statement;
	resolvedCopy: Database.Statement;
	deleteResolved: Database.Statement;
}

// Id lists go in as ONE json parameter, matched through json_each. A `?` per id hits
// SQLite's 32,766-variable limit at ~33k active alerts — which is exactly the moment
// an install is busiest — and blew up the snapshot rebuild ("too many SQL variables")
// under load. json_each has no such limit and keeps NOT IN semantics intact.
const idsParam = (ids: Iterable<string>): string => JSON.stringify(Array.from(ids));

// How long after a resolve-only episode a firing with an earlier start is still taken
// as that episode's late first half rather than a new episode (see upsertAlertRow).
export const LATE_FIRING_WINDOW_MS = 15 * MS_PER_MINUTE;

export interface IngestRowResult {
	changes: number;
	// The alert was resolved and this row made it fire again: a new episode.
	refired: boolean;
}

interface ResolvedCopyRow {
	archived_at: string | null;
	updated_at: string;
	created_at: string | null;
	resolved_without_firing: number | null;
}

// A row and the alert object it was mapped to, kept between listings (see getAllAlerts).
interface MappedRow {
	row: AlertRow;
	alert: SharedAlert;
}

// Column-by-column equality of two raw rows from the same SELECT (so the same
// columns, listed once by the caller). SQLite hands back primitives only, so strict
// equality is exact; any write to the row — ingest, silence, owner, read flag, a
// column added later — shows up here without the code having to know about it.
const sameRow = (a: AlertRow, b: AlertRow, columns: string[]): boolean => {
	const left = a as unknown as Record<string, unknown>;
	const right = b as unknown as Record<string, unknown>;
	for (const column of columns) {
		if (left[column] !== right[column]) return false;
	}
	return true;
};

// A firing record as the incremental feed returns it (see getFiringRowsAfter).
export interface FiringHistoryRow {
	history_id: number;
	alert_id: string;
	archived_at: string;
}

interface MaxIdRow {
	max: number | null;
}

export class AlertRepository {
	private db: Database.Database;

	constructor(db: Database.Database) {
		this.db = db;
	}

	// Prepared once per repository. The ingest hot path runs these thousands of times a
	// second under a burst, and re-preparing them on every call was ~7% of the server's
	// busy CPU in a load profile (PR #1028).
	private ingestStatements: IngestStatements | null = null;

	private getIngestStatements(): IngestStatements {
		if (this.ingestStatements) return this.ingestStatements;
		// starts_at is deliberately NOT in the DO UPDATE clause: "Started At" means when
		// the current firing episode began. Sources that re-send an active alert with a
		// fresh startsAt (some push "now" on every notification) must not drag it forward —
		// the firing-history trigger only fires on INSERT, so a moving starts_at diverges
		// from the recorded firing time. A new episode (resolve, then re-fire) deletes and
		// re-inserts the row, which picks up the new starts_at.
		const upsert = this.db.prepare(`
			INSERT INTO alerts (id, status, type, severity, team, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, links)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
										  status=excluded.status,
										  type=excluded.type,
										  severity=excluded.severity,
										  team=excluded.team,
										  tags=excluded.tags,
										  updated_at=excluded.updated_at,
										  alert_url=excluded.alert_url,
										  alert_name=excluded.alert_name,
										  summary=excluded.summary,
										  runbook_url=excluded.runbook_url,
										  links=excluded.links,
										  -- Every arrival re-surfaces the alert: any push for this id — an update
										  -- OR an identical replay — marks it unread so the row re-bolds. All
										  -- ingestion here is push-based webhooks, so a repeat notification is the
										  -- source deliberately saying "this is still happening"; that deserves
										  -- the same visual weight as a brand-new alert.
										  is_read=0
		`);
		const resolvedCopy = this.db.prepare(
			`SELECT archived_at, updated_at, created_at, resolved_without_firing FROM alerts_resolved WHERE id = ?`
		);
		const deleteResolved = this.db.prepare(`DELETE FROM alerts_resolved WHERE id = ?`);
		this.ingestStatements = { upsert, resolvedCopy, deleteResolved };
		return this.ingestStatements;
	}

	// One row, run INSIDE a transaction the caller owns. An alert id must never live in
	// both tables: if this alert was previously resolved (manually or by a source) and
	// is now firing again, drop the resolved copy — the active row is the truth.
	private upsertAlertRow(alert: IngestAlert): IngestRowResult {
		const { upsert, resolvedCopy, deleteResolved } = this.getIngestStatements();
		// Re-fire after a resolve = a new episode. Sources often replay the ORIGINAL
		// incident startsAt on the re-fire push; trusting that claim would show a
		// freshly re-activated alert as weeks old. If the claimed start predates the
		// resolve that ended the previous episode (a contradiction — it can't have
		// started before it last ended), stamp the observed re-fire moment instead.
		// A claimed start AFTER the resolve is a genuine fresh start and is kept.
		let startsAt = alert.startsAt;
		const resolved = resolvedCopy.get(alert.id) as ResolvedCopyRow | undefined;
		// The late firing of an episode we only heard the resolve of (the resolve arrived
		// first — out-of-order delivery or a retried firing). Its start predates the
		// resolve, so it belongs to the episode that already ended: reopening the alert
		// would leave it firing forever, because the source already sent its resolve.
		// Bounded in time so a genuine re-fire that replays the original start much
		// later is still treated as a new episode below.
		// The window runs from when OpsiMate recorded the resolve (created_at), not from the
		// source's end time: a resolve delivered late carries an old end time, and its
		// retried firing would otherwise reopen the alert.
		if (resolved?.resolved_without_firing) {
			const resolvedMs = new Date(toIsoUtc(resolved.archived_at ?? resolved.updated_at)).getTime();
			const recordedMs = new Date(toIsoUtc(resolved.created_at ?? resolved.updated_at)).getTime();
			const claimedMs = new Date(startsAt).getTime();
			if (
				!isNaN(resolvedMs) &&
				!isNaN(recordedMs) &&
				!isNaN(claimedMs) &&
				claimedMs <= resolvedMs &&
				Date.now() - recordedMs <= LATE_FIRING_WINDOW_MS
			) {
				return { changes: 0, refired: false };
			}
		}
		if (resolved) {
			const resolveMoment = new Date(toIsoUtc(resolved.archived_at ?? resolved.updated_at)).getTime();
			const claimed = new Date(startsAt).getTime();
			if (isNaN(claimed) || (!isNaN(resolveMoment) && claimed <= resolveMoment)) {
				startsAt = new Date().toISOString();
			}
		}
		deleteResolved.run(alert.id);
		const result = upsert.run(
			alert.id,
			alert.status,
			alert.type,
			alert.severity,
			alert.team ?? null,
			JSON.stringify(alert.tags ?? {}),
			startsAt,
			alert.updatedAt,
			alert.alertUrl,
			alert.alertName,
			alert.summary || null,
			alert.runbookUrl || null,
			alert.links?.length ? JSON.stringify(alert.links) : null
		);
		return { changes: result.changes, refired: resolved !== undefined };
	}

	async insertOrUpdateAlert(alert: IngestAlert): Promise<IngestRowResult> {
		const [result] = await this.insertOrUpdateAlerts([alert]);
		return result;
	}

	// The batch form the ingest queue uses: one transaction (one fsync) for the whole
	// batch instead of one per webhook. Results are positional. If any row fails the
	// whole batch rolls back and throws — the queue retries the rows one at a time so
	// a single bad row can't sink its neighbours.
	private upsertBatchTx: ((rows: IngestAlert[]) => IngestRowResult[]) | null = null;

	async insertOrUpdateAlerts(alerts: IngestAlert[]): Promise<IngestRowResult[]> {
		if (alerts.length === 0) return [];
		return runAsync(() => {
			// The transaction wrapper is built once: creating it per flush showed up as
			// 15% of busy CPU in the post-batching profile.
			this.upsertBatchTx ??= this.db.transaction((rows: IngestAlert[]) =>
				rows.map((row) => this.upsertAlertRow(row))
			);
			return this.upsertBatchTx(alerts);
		});
	}

	// Puts a previously-resolved alert back in the active table, keeping its identity
	// (owner, silence state, created_at) and marking it unread so it surfaces as new.
	async restoreAlert(alert: SharedAlert): Promise<void> {
		return runAsync(() => {
			const restore = this.db.transaction(() => {
				// The alerts insert trigger records a "firing" status entry for every insert.
				// The alert's original firing was already recorded, and unresolve logs its own
				// UNRESOLVED event — so whatever the trigger writes for this re-insert is
				// noise. Snapshot the history high-water mark and delete past it afterwards
				// (timestamp matching won't do: legacy trigger versions stamp CURRENT_TIMESTAMP
				// while newer ones stamp starts_at).
				const { maxRowId } = this.db
					.prepare(`SELECT COALESCE(MAX(rowid), 0) AS maxRowId FROM alerts_history WHERE alert_id = ?`)
					.get(alert.id) as { maxRowId: number };

				this.db
					.prepare(
						`
						INSERT INTO alerts (id, status, type, severity, team, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, links, is_dismissed, is_read, created_at, owner_id)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
						ON CONFLICT(id) DO UPDATE SET
													  status=excluded.status,
													  updated_at=excluded.updated_at
					`
					)
					.run(
						alert.id,
						alert.status,
						alert.type,
						alert.severity,
						alert.team ?? null,
						JSON.stringify(alert.tags ?? {}),
						alert.startsAt,
						alert.updatedAt,
						alert.alertUrl,
						alert.alertName,
						alert.summary || null,
						alert.runbookUrl || null,
						alert.links?.length ? JSON.stringify(alert.links) : null,
						alert.isSilenced ? 1 : 0,
						alert.createdAt,
						alert.ownerId != null ? Number(alert.ownerId) : null
					);

				this.db.prepare(`DELETE FROM alerts_history WHERE alert_id = ? AND rowid > ?`).run(alert.id, maxRowId);
			});
			restore();
		});
	}

	async initAlertsTable(): Promise<void> {
		return runAsync(() => {
			this.db.exec(`
				CREATE TABLE IF NOT EXISTS alerts (
					id TEXT PRIMARY KEY,
					status TEXT,
					severity TEXT,
					tags TEXT,
					type TEXT,
					starts_at TEXT,
					updated_at TEXT,
					alert_url TEXT,
					alert_name TEXT,
					is_dismissed BOOLEAN DEFAULT 0,
					summary TEXT,
					runbook_url TEXT,
					links TEXT,
					created_at DATETIME DEFAULT CURRENT_TIMESTAMP
				);
	
				-- The org-wide daily reset. Named for its first target (silences); the comments
				-- target was added later with its own enabled flag and marker, sharing the hour.
				CREATE TABLE IF NOT EXISTS silence_reset_config (
					id INTEGER PRIMARY KEY CHECK (id = 1),
					enabled INTEGER NOT NULL DEFAULT 0,
					hour INTEGER NOT NULL DEFAULT 0,
					last_cleared_at TEXT,
					comments_enabled INTEGER NOT NULL DEFAULT 0,
					comments_last_cleared_at TEXT,
					updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
				);

				CREATE TRIGGER IF NOT EXISTS archive_alert_on_insert
					AFTER INSERT ON alerts
					FOR EACH ROW
				BEGIN
					INSERT INTO alerts_history (alert_id, status, archived_at)
					VALUES (NEW.id, NEW.status, NEW.starts_at);
				END;
        	`);

			// The trigger's definition changed over time (older versions stamped the insert
			// moment instead of starts_at), and CREATE TRIGGER IF NOT EXISTS never upgrades
			// an existing DB — so installs drifted apart. Recreate it whenever the stored
			// definition doesn't stamp starts_at, so every install runs the current version.
			const triggerSql = (
				this.db
					.prepare(
						`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'archive_alert_on_insert'`
					)
					.get() as { sql: string } | undefined
			)?.sql;
			if (triggerSql && !triggerSql.includes('NEW.starts_at')) {
				this.db.exec(`
					DROP TRIGGER archive_alert_on_insert;
					CREATE TRIGGER archive_alert_on_insert
						AFTER INSERT ON alerts
						FOR EACH ROW
					BEGIN
						INSERT INTO alerts_history (alert_id, status, archived_at)
						VALUES (NEW.id, NEW.status, NEW.starts_at);
					END;
				`);
			}

			// Backward compatibility: ensure tags column exists
			const columns = this.db.prepare(`PRAGMA table_info(alerts)`).all() as TableInfoRow[];
			if (!columns.some((col: TableInfoRow) => col.name === 'is_read')) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN is_read BOOLEAN DEFAULT 0`).run();
			}
			const hasTags = columns.some((col: TableInfoRow) => col.name === 'tags');

			if (!hasTags) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN tags TEXT`).run();
			}

			// Backward compatibility: ensure owner_id column exists
			const hasOwnerId = columns.some((col: TableInfoRow) => col.name === 'owner_id');
			if (!hasOwnerId) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN owner_id INTEGER REFERENCES users(id)`).run();
			}

			// Backward compatibility: ensure severity column exists
			const hasSeverity = columns.some((col: TableInfoRow) => col.name === 'severity');
			if (!hasSeverity) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN severity TEXT`).run();
			}

			// Backward compatibility: ensure links column exists (JSON array of AlertLink)
			const hasLinks = columns.some((col: TableInfoRow) => col.name === 'links');
			if (!hasLinks) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN links TEXT`).run();
			}

			// Backward compatibility: ensure team column exists
			const hasTeam = columns.some((col: TableInfoRow) => col.name === 'team');
			if (!hasTeam) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN team TEXT`).run();
			}

			// Backward compatibility: ensure silenced_until column exists (ISO expiry of a
			// timed silence; NULL while silenced means silenced forever)
			const hasSilencedUntil = columns.some((col: TableInfoRow) => col.name === 'silenced_until');
			if (!hasSilencedUntil) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN silenced_until TEXT`).run();
			}

			// When the silence was established (ISO). The daily reset clears only silences
			// created on or before the day's reset occurrence, so it needs this timestamp;
			// NULL (pre-migration silences) is treated as old and swept.
			const hasSilencedAt = columns.some((col: TableInfoRow) => col.name === 'silenced_at');
			if (!hasSilencedAt) {
				this.db.prepare(`ALTER TABLE alerts ADD COLUMN silenced_at TEXT`).run();
			}

			// Daily reset: the comments target arrived after the table (CREATE IF NOT EXISTS never
			// upgrades an existing one). Both targets share the hour; each has its own flag and
			// "last applied" marker.
			const resetColumns = this.db.prepare(`PRAGMA table_info(silence_reset_config)`).all() as TableInfoRow[];
			if (!resetColumns.some((col) => col.name === 'comments_enabled')) {
				this.db
					.prepare(`ALTER TABLE silence_reset_config ADD COLUMN comments_enabled INTEGER NOT NULL DEFAULT 0`)
					.run();
			}
			if (!resetColumns.some((col) => col.name === 'comments_last_cleared_at')) {
				this.db.prepare(`ALTER TABLE silence_reset_config ADD COLUMN comments_last_cleared_at TEXT`).run();
			}

			// Every active-list rebuild first sweeps expired timed silences
			// (clearExpiredSilences: is_dismissed = 1 AND silenced_until <= now), which was
			// a full scan of the active table on every rebuild. (Retention's purge compares
			// datetime(updated_at), which no index on the raw column can serve, so it
			// deliberately has none.)
			this.db.exec(`
				CREATE INDEX IF NOT EXISTS idx_alerts_silence_expiry ON alerts (is_dismissed, silenced_until);
				DROP INDEX IF EXISTS idx_alerts_updated_at;
			`);

			// Repair: an alert id must never exist as both active and resolved. Ingestion used
			// to re-insert a previously-resolved alert into the active table without dropping
			// its resolved copy, so it showed up twice in the UI. The active row wins — the
			// alert is firing again. Runs after initResolvedAlertsTable (see app.ts), so
			// alerts_resolved is guaranteed to exist. The users guard is for brand-new
			// databases: initUsersTable runs after this, and until the users table exists the
			// dangling owner_id FK on alerts_resolved makes any write to it fail to compile
			// ("no such table: main.users"). A fresh database has nothing to repair anyway.
			const usersTableExists = !!this.db
				.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
				.get();
			if (usersTableExists) {
				this.db.prepare(`DELETE FROM alerts_resolved WHERE id IN (SELECT id FROM alerts)`).run();
			}
		});
	}

	private toSharedAlert = (row: AlertRow): SharedAlert => {
		const status = row.status === 'firing' ? AlertStatus.FIRING : AlertStatus.RESOLVED;
		const tags = row.tags ? (JSON.parse(row.tags) as Record<string, string>) : {};

		return {
			id: row.id,
			status,
			type: row.type,
			// Legacy rows (pre-severity column) fall back to their severity tag, then the default.
			severity: normalizeAlertSeverity(row.severity ?? tags['severity']),
			// Legacy rows (pre-team column) fall back to their team tag.
			team: row.team ?? tags['team'] ?? null,
			tags,
			// Normalized so the client never receives SQLite's marker-less UTC format
			// (which browsers would parse as local time and display shifted).
			startsAt: toIsoUtc(row.starts_at),
			updatedAt: toIsoUtc(row.updated_at),
			alertUrl: row.alert_url,
			alertName: row.alert_name,
			summary: row.summary,
			runbookUrl: row.runbook_url,
			links: row.links ? (JSON.parse(row.links) as SharedAlert['links']) : undefined,
			createdAt: row.created_at,
			isSilenced: row.is_dismissed ? true : false,
			silencedUntil: row.is_dismissed ? (row.silenced_until ?? null) : null,
			isRead: row.is_read ? true : false,
			ownerId: row.owner_id != null ? String(row.owner_id) : null,
		};
	};

	// Rows that have not changed since the last listing map to the SAME alert object.
	// The listing feeds the alerts snapshot, which is rebuilt whenever anything changed;
	// under a webhook storm that is once a second, and mapping 50k rows (a JSON.parse
	// and two date normalizations each) cost more than reading them. Comparing the raw
	// row to the one cached for that id is a handful of strict equalities per row, and
	// exact. Object identity is the contract: AlertBL keys its own per-alert work on it,
	// so nothing downstream may mutate an alert it gets from here.
	private mappedRows = new Map<string, MappedRow>();

	async getAllAlerts(): Promise<SharedAlert[]> {
		return runAsync(() => {
			const rows = this.db.prepare('SELECT * FROM alerts').all() as AlertRow[];
			// A cached row from an older listing may predate a schema migration and lack a
			// column; comparing on this listing's columns then reads undefined !== value
			// and remaps, which is the right outcome.
			const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
			const next = new Map<string, MappedRow>();
			const alerts = rows.map((row) => {
				const cached = this.mappedRows.get(row.id);
				const alert = cached && sameRow(cached.row, row, columns) ? cached.alert : this.toSharedAlert(row);
				next.set(row.id, { row, alert });
				return alert;
			});
			// Ids no longer in the table drop out with the old map.
			this.mappedRows = next;
			return alerts;
		});
	}

	// silencedUntil is written unconditionally — re-silencing an already-silenced alert
	// restarts the timer with the newly chosen duration (null = forever).
	async silenceAlert(id: string, silencedUntil: string | null): Promise<SharedAlert | null> {
		return runAsync(() => {
			this.db
				.prepare('UPDATE alerts SET is_dismissed = 1, silenced_until = ?, silenced_at = ? WHERE id = ?')
				.run(silencedUntil, new Date().toISOString(), id);
			const row = this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as AlertRow | undefined;
			return row ? this.toSharedAlert(row) : null;
		});
	}

	// Un-silences every alert whose timed silence has passed and returns their ids so the
	// caller can record history events. ISO-8601 strings compare lexicographically, so plain
	// string comparison against "now" is correct.
	async clearExpiredSilences(nowIso: string): Promise<string[]> {
		return runAsync(() => {
			const sweep = this.db.transaction(() => {
				const rows = this.db
					.prepare(
						`SELECT id FROM alerts WHERE is_dismissed = 1 AND silenced_until IS NOT NULL AND silenced_until <= ?`
					)
					.all(nowIso) as { id: string }[];
				if (rows.length > 0) {
					this.db
						.prepare(
							`UPDATE alerts SET is_dismissed = 0, silenced_until = NULL, silenced_at = NULL
							 WHERE is_dismissed = 1 AND silenced_until IS NOT NULL AND silenced_until <= ?`
						)
						.run(nowIso);
				}
				return rows.map((r) => r.id);
			});
			return sweep();
		});
	}

	// Daily reset sweep: unsilence every silence established on or before the reset
	// occurrence, whatever its remaining window (including no-expiry quick-silences).
	// Silences created after the occurrence survive until the next day's reset — even
	// when the sweep runs late because nothing listed the alerts for a while. NULL
	// silenced_at (silences from before the column existed) counts as old and is swept.
	// Returns the affected ids for history entries.
	async clearSilencesEstablishedBy(cutoffIso: string): Promise<string[]> {
		return runAsync(() => {
			const sweep = this.db.transaction(() => {
				const rows = this.db
					.prepare(
						`SELECT id FROM alerts WHERE is_dismissed = 1 AND (silenced_at IS NULL OR silenced_at <= ?)`
					)
					.all(cutoffIso) as { id: string }[];
				if (rows.length > 0) {
					this.db
						.prepare(
							`UPDATE alerts SET is_dismissed = 0, silenced_until = NULL, silenced_at = NULL
							 WHERE is_dismissed = 1 AND (silenced_at IS NULL OR silenced_at <= ?)`
						)
						.run(cutoffIso);
				}
				return rows.map((r) => r.id);
			});
			return sweep();
		});
	}

	async getDailyResetSettings(): Promise<DailyResetSettings> {
		return runAsync(() => {
			const row = this.db
				.prepare(
					`SELECT enabled, hour, last_cleared_at, comments_enabled, comments_last_cleared_at
					 FROM silence_reset_config WHERE id = 1`
				)
				.get() as
				| {
						enabled: number;
						hour: number;
						last_cleared_at: string | null;
						comments_enabled: number;
						comments_last_cleared_at: string | null;
				  }
				| undefined;
			return {
				hour: row?.hour ?? 0,
				silences: { enabled: row ? !!row.enabled : false, lastClearedAt: row?.last_cleared_at ?? null },
				comments: {
					enabled: row ? !!row.comments_enabled : false,
					lastClearedAt: row?.comments_last_cleared_at ?? null,
				},
			};
		});
	}

	// `armCommentsAt(hour)` is the comments marker for the hour in force after the update:
	// the latest occurrence of that hour. It is written when this update turns comment
	// deletion on (off -> on), and when it moves the hour while deletion is on — in both
	// cases the target is armed for the NEXT occurrence of the hour in force instead of
	// sweeping on the very next listing (an hour moved to one that already passed today
	// would otherwise delete everything older than it on the spot). The marker only ever
	// moves forward: moving the hour later in the day keeps today's earlier run on record
	// and lets the new hour's occurrence run today as asked. Read, upsert and arming run in
	// one transaction, so a partial write cannot leave the target enabled but unarmed.
	// Re-saving an enabled target without changing the hour does not touch the marker.
	async updateDailyResetSettings(
		updates: UpdateDailyResetSettings,
		armCommentsAt?: (hour: number) => string
	): Promise<DailyResetSettings> {
		const flag = (target?: DailyResetTargetUpdate) => (target === undefined ? null : target.enabled ? 1 : 0);
		await runAsync(() =>
			this.db.transaction(() => {
				const before = this.db
					.prepare(
						`SELECT hour, comments_enabled, comments_last_cleared_at FROM silence_reset_config WHERE id = 1`
					)
					.get() as
					{ hour: number; comments_enabled: number; comments_last_cleared_at: string | null } | undefined;
				this.db
					.prepare(
						`INSERT INTO silence_reset_config (id, enabled, hour, comments_enabled)
						 VALUES (1, COALESCE(?, 0), COALESCE(?, 0), COALESCE(?, 0))
						 ON CONFLICT (id) DO UPDATE SET
							enabled = COALESCE(?, enabled),
							hour = COALESCE(?, hour),
							comments_enabled = COALESCE(?, comments_enabled),
							updated_at = CURRENT_TIMESTAMP`
					)
					.run(
						flag(updates.silences),
						updates.hour ?? null,
						flag(updates.comments),
						flag(updates.silences),
						updates.hour ?? null,
						flag(updates.comments)
					);
				const enabledAfter = updates.comments?.enabled ?? !!before?.comments_enabled;
				const turnedOn = updates.comments?.enabled === true && !before?.comments_enabled;
				const hourMoved = updates.hour !== undefined && updates.hour !== (before?.hour ?? 0);
				if (armCommentsAt && enabledAfter && (turnedOn || hourMoved)) {
					const armed = armCommentsAt(updates.hour ?? before?.hour ?? 0);
					const current = before?.comments_last_cleared_at ?? null;
					const marker = current && current > armed ? current : armed;
					this.db
						.prepare(`UPDATE silence_reset_config SET comments_last_cleared_at = ? WHERE id = 1`)
						.run(marker);
				}
			})()
		);
		return this.getDailyResetSettings();
	}

	// Records which daily occurrence was applied to a target, so the sweep runs once per day
	// per target even when listings keep arriving.
	async markDailyResetCleared(target: 'silences' | 'comments', occurrenceIso: string): Promise<void> {
		const column = target === 'silences' ? 'last_cleared_at' : 'comments_last_cleared_at';
		return runAsync(() => {
			this.db
				.prepare(
					`INSERT INTO silence_reset_config (id, enabled, hour, ${column})
					 VALUES (1, 0, 0, ?)
					 ON CONFLICT (id) DO UPDATE SET ${column} = ?`
				)
				.run(occurrenceIso, occurrenceIso);
		});
	}

	// Firing-transition timestamps for the given alerts, from the status-history trigger
	// records (first fire, webhook re-fires, unresolve re-inserts). Raw values — the BL
	// merges them with unresolve events and normalizes to ISO. Scoped to the listed ids
	// so the work doesn't grow with total history retention.
	// The incremental feed behind FiringTimesIndex: firing records appended after a
	// high-water mark, in insertion order so the caller can advance the mark from the
	// last row. history_id is AUTOINCREMENT, so ids are monotonic and never reused.
	async getFiringRowsAfter(historyId: number): Promise<FiringHistoryRow[]> {
		return runAsync(
			() =>
				this.db
					.prepare(
						`SELECT history_id, alert_id, archived_at FROM alerts_history
						 WHERE status = 'firing' AND history_id > ? ORDER BY history_id`
					)
					.all(historyId) as FiringHistoryRow[]
		);
	}

	async getMaxHistoryId(): Promise<number> {
		return runAsync(() => {
			const row = this.db.prepare(`SELECT MAX(history_id) AS max FROM alerts_history`).get() as MaxIdRow;
			return row.max ?? 0;
		});
	}

	async getFiringTimesByAlert(alertIds: string[]): Promise<Record<string, string[]>> {
		if (alertIds.length === 0) return {};
		return runAsync(() => {
			const rows = this.db
				.prepare(
					`SELECT alert_id, archived_at FROM alerts_history
					 WHERE status = 'firing' AND alert_id IN (SELECT value FROM json_each(?))`
				)
				.all(idsParam(alertIds)) as { alert_id: string; archived_at: string }[];
			const result: Record<string, string[]> = {};
			for (const row of rows) {
				(result[row.alert_id] ??= []).push(row.archived_at);
			}
			return result;
		});
	}

	async markAlertRead(id: string): Promise<SharedAlert | null> {
		return runAsync(() => {
			this.db.prepare('UPDATE alerts SET is_read = 1 WHERE id = ?').run(id);
			const row = this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as AlertRow | undefined;
			return row ? this.toSharedAlert(row) : null;
		});
	}

	async unsilenceAlert(id: string): Promise<SharedAlert | null> {
		return runAsync(() => {
			this.db
				.prepare('UPDATE alerts SET is_dismissed = 0, silenced_until = NULL, silenced_at = NULL WHERE id = ?')
				.run(id);
			const row = this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as AlertRow | undefined;
			return row ? this.toSharedAlert(row) : null;
		});
	}

	async getAlertsNotInIds(activeAlertIds: Set<string>, alertType: AlertType): Promise<SharedAlert[]> {
		return runAsync(() => {
			if (activeAlertIds.size === 0) {
				// No active alerts → get all alerts of this type
				const stmt = this.db.prepare(`
				SELECT * FROM alerts
				WHERE type = ?
			`);
				const dbAlerts = stmt.all(alertType) as AlertRow[];
				return dbAlerts.map(this.toSharedAlert);
			}

			const stmt = this.db.prepare(`
			SELECT * FROM alerts
			WHERE type = ?
			AND id NOT IN (SELECT value FROM json_each(?))
		`);

			const dbAlerts = stmt.all(alertType, idsParam(activeAlertIds)) as AlertRow[];
			return dbAlerts.map(this.toSharedAlert);
		});
	}

	async deleteAlertsNotInIds(activeAlertIds: Set<string>, alertType: AlertType) {
		return runAsync(() => {
			if (activeAlertIds.size === 0) {
				// No active alerts → delete all alerts of this type
				const stmt = this.db.prepare(`
				DELETE FROM alerts
				WHERE type = ?
			`);
				stmt.run(alertType);
				return;
			}

			const stmt = this.db.prepare(`
			DELETE FROM alerts
			WHERE type = ?
			AND id NOT IN (SELECT value FROM json_each(?))
		`);

			stmt.run(alertType, idsParam(activeAlertIds));
		});
	}

	async deleteAlert(alertId: string) {
		return runAsync(() => {
			this.db.prepare(`DELETE FROM alerts WHERE id = ?`).run(alertId);
		});
	}

	async getAlert(alertId: string) {
		return runAsync(() => {
			const row = this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertId) as AlertRow | undefined;
			return row ? this.toSharedAlert(row) : null;
		});
	}

	async updateAlertOwner(alertId: string, ownerId: number | null): Promise<SharedAlert | null> {
		return runAsync(() => {
			this.db.prepare('UPDATE alerts SET owner_id = ? WHERE id = ?').run(ownerId, alertId);
			const row = this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertId) as AlertRow | undefined;
			return row ? this.toSharedAlert(row) : null;
		});
	}
}
