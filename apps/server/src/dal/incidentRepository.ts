import { AlertSeverity, Incident, IncidentSummary } from '@OpsiMate/shared';
import Database from 'better-sqlite3';
import { runAsync } from './db';
import { toIsoUtc } from '../utils/time';

interface IncidentRow {
	id: number;
	name: string;
	description: string | null;
	created_by: number | null;
	owner_id: number | null;
	created_at: string;
	updated_at: string;
}

// One roll-up row per incident, aggregated in SQL over BOTH alert tables (an incident
// whose members all resolved must still report its true state, not vanish).
interface IncidentSummaryRow extends IncidentRow {
	owner_name: string | null;
	alert_count: number;
	firing_count: number;
	silenced_count: number;
	resolved_count: number;
	earliest_starts_at: string | null;
	latest_updated_at: string | null;
	// GROUP_CONCAT of distinct member severities, e.g. "critical,warning".
	severities: string | null;
	// json_group_array of member alert ids ("[null]" for an incident with no members).
	alert_ids: string;
}

export interface CreateIncidentInput {
	// null: named "Incident #<id>" once the id is known.
	name: string | null;
	description: string | null;
	createdBy: number | null;
}

export interface UpdateIncidentInput {
	name?: string;
	description?: string | null;
}

// Per-alert outcome of an addAlerts call: where the alert WAS before the move (null =
// ungrouped; equal to the target incident = no-op re-add).
export interface MembershipTransition {
	alertId: string;
	previousIncidentId: number | null;
}

interface IncidentColumnInfo {
	name: string;
}

interface IncidentOwnerUserRow {
	full_name: string;
}

interface TransferredAlertRow {
	id: string;
}

interface IncidentOwnerUpdated {
	status: 'updated';
	incidentName: string;
	ownerName: string | null;
	changedAlertIds: string[];
}

interface IncidentOwnerNotFound {
	status: 'incident_not_found' | 'user_not_found';
}

export type IncidentOwnerUpdateResult = IncidentOwnerUpdated | IncidentOwnerNotFound;

// Worst-first; members carry free-text severity in theory, so anything unrecognized
// ranks below the known three and never masks a real critical.
const SEVERITY_RANK: Record<string, number> = {
	[AlertSeverity.CRITICAL]: 0,
	[AlertSeverity.WARNING]: 1,
	[AlertSeverity.INFO]: 2,
};

const worstSeverity = (severities: string | null): AlertSeverity | null => {
	if (!severities) return null;
	const known = severities
		.split(',')
		.filter((sev) => sev in SEVERITY_RANK)
		.sort((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b]);
	return (known[0] as AlertSeverity) ?? null;
};

// Members live in `alerts` while active and `alerts_resolved` after resolution, under
// the SAME id — membership refers to the id, so the roll-up UNIONs the two tables.
// An id present in both (transiently, mid-move) counts once, preferring the active copy.
const MEMBER_STATE_CTE = `
	WITH member_state AS (
		SELECT ia.incident_id,
		       ia.alert_id,
		       COALESCE(a.severity, r.severity)                        AS severity,
		       COALESCE(a.starts_at, r.starts_at)                      AS starts_at,
		       COALESCE(a.updated_at, r.updated_at)                    AS updated_at,
		       CASE WHEN a.id IS NOT NULL THEN 1 ELSE 0 END            AS is_active,
		       COALESCE(a.is_dismissed, 0)                             AS is_silenced
		FROM incident_alerts ia
		LEFT JOIN alerts a          ON a.id = ia.alert_id
		LEFT JOIN alerts_resolved r ON r.id = ia.alert_id
	)
`;

// One summary row per incident: the incident columns plus the roll-ups over member_state.
// Callers append their WHERE / GROUP BY / ORDER BY (the GROUP BY is mandatory).
const SUMMARY_SELECT = `
	${MEMBER_STATE_CTE}
	SELECT i.*,
	       u.full_name                                          AS owner_name,
	       COUNT(ms.alert_id)                                   AS alert_count,
	       COALESCE(SUM(ms.is_active AND NOT ms.is_silenced), 0) AS firing_count,
	       COALESCE(SUM(ms.is_active AND ms.is_silenced), 0)    AS silenced_count,
	       COUNT(ms.alert_id) - COALESCE(SUM(ms.is_active), 0)  AS resolved_count,
	       MIN(ms.starts_at)                                    AS earliest_starts_at,
	       MAX(ms.updated_at)                                   AS latest_updated_at,
	       GROUP_CONCAT(DISTINCT ms.severity)                   AS severities,
	       json_group_array(ms.alert_id)                        AS alert_ids
	FROM incidents i
	LEFT JOIN users u ON u.id = i.owner_id
	LEFT JOIN member_state ms ON ms.incident_id = i.id
`;

// What pruneDanglingMemberships removes: memberships whose alert exists in neither
// table, and incidents with no members that are past the create-grace window. Shared by
// the read-only check and the sweep so the two can never disagree.
const DANGLING_MEMBERSHIP_WHERE = `
	alert_id NOT IN (SELECT id FROM alerts)
	AND alert_id NOT IN (SELECT id FROM alerts_resolved)
`;
const EMPTY_INCIDENT_WHERE = `
	id NOT IN (SELECT DISTINCT incident_id FROM incident_alerts)
	AND datetime(created_at) < datetime('now', '-1 minute')
`;

export class IncidentRepository {
	constructor(private db: Database.Database) {}

	private toIncident = (row: IncidentRow): Incident => ({
		id: row.id,
		name: row.name,
		description: row.description,
		createdBy: row.created_by,
		ownerId: row.owner_id,
		// SQLite's CURRENT_TIMESTAMP carries no zone marker; the client would read it as local time.
		createdAt: toIsoUtc(row.created_at),
		updatedAt: toIsoUtc(row.updated_at),
	});

	private toSummary = (row: IncidentSummaryRow): IncidentSummary => ({
		...this.toIncident(row),
		ownerName: row.owner_name,
		alertCount: row.alert_count,
		firingCount: row.firing_count,
		silencedCount: row.silenced_count,
		resolvedCount: row.resolved_count,
		worstSeverity: worstSeverity(row.severities),
		earliestStartsAt: row.earliest_starts_at ? toIsoUtc(row.earliest_starts_at) : null,
		latestUpdatedAt: row.latest_updated_at ? toIsoUtc(row.latest_updated_at) : null,
		// JSON, not GROUP_CONCAT: an alert id may itself contain a comma.
		alertIds: (JSON.parse(row.alert_ids) as (string | null)[]).filter((id): id is string => id !== null),
	});

	async initIncidentsTables(): Promise<void> {
		return runAsync(() => {
			this.db.exec(`
				CREATE TABLE IF NOT EXISTS incidents (
					id          INTEGER PRIMARY KEY AUTOINCREMENT,
					name        TEXT NOT NULL,
					description TEXT,
					created_by  INTEGER,
					owner_id INTEGER NULL,
					created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
					updated_at  DATETIME DEFAULT CURRENT_TIMESTAMP
				);

				CREATE TABLE IF NOT EXISTS incident_alerts (
					incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
					-- UNIQUE: an alert belongs to AT MOST ONE incident. Adding it elsewhere
					-- re-homes it (the bl deletes the old membership first).
					alert_id    TEXT NOT NULL UNIQUE,
					added_at    DATETIME DEFAULT CURRENT_TIMESTAMP
				);

				CREATE INDEX IF NOT EXISTS idx_incident_alerts_incident
					ON incident_alerts (incident_id);
			`);
			this.db.transaction(() => {
				const columns = this.db.prepare('PRAGMA table_info(incidents)').all() as IncidentColumnInfo[];

				const hasOwnerId = columns.some((column) => column.name === 'owner_id');

				if (!hasOwnerId) {
					this.db.exec(`
            ALTER TABLE incidents
            ADD COLUMN owner_id INTEGER NULL;

            UPDATE incidents
            SET owner_id = created_by;
        `);
				}
			})();
		});
	}

	// Inside a transaction: insert (or move) each alert's membership and report where it
	// was before — null for ungrouped, the target incident itself for a no-op re-add.
	private insertMemberships(incidentId: number, alertIds: string[]): MembershipTransition[] {
		const placeholders = alertIds.map(() => '?').join(', ');
		const previousRows = this.db
			.prepare(`SELECT alert_id, incident_id FROM incident_alerts WHERE alert_id IN (${placeholders})`)
			.all(...alertIds) as { alert_id: string; incident_id: number }[];
		const previousByAlert = new Map(previousRows.map((r) => [r.alert_id, r.incident_id]));
		const insert = this.db.prepare(`INSERT OR REPLACE INTO incident_alerts (incident_id, alert_id) VALUES (?, ?)`);
		for (const alertId of alertIds) insert.run(incidentId, alertId);
		return alertIds.map((alertId) => ({ alertId, previousIncidentId: previousByAlert.get(alertId) ?? null }));
	}

	// Add alerts to an existing incident (re-homing any that belong to another one).
	async addAlerts(incidentId: number, alertIds: string[]): Promise<{ transitions: MembershipTransition[] }> {
		return runAsync(() =>
			this.db.transaction(() => {
				const transitions = this.insertMemberships(incidentId, alertIds);
				this.db.prepare(`UPDATE incidents SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(incidentId);
				return { transitions };
			})()
		);
	}

	// The incident row, its default name (which needs the id) and its memberships commit
	// in ONE transaction: never an incident without members, nor members pointing at an
	// incident that does not exist. Returns what happened to each alert, so history
	// reflects TRANSITIONS rather than requests: a re-homed alert owes a "removed" event
	// to the incident it left.
	async createIncidentWithAlerts(
		data: CreateIncidentInput,
		alertIds: string[]
	): Promise<{ lastID: number; transitions: MembershipTransition[] }> {
		return runAsync(() =>
			this.db.transaction(() => {
				const result = this.db
					.prepare(
						`
        INSERT INTO incidents
            (name, description, created_by, owner_id)
        VALUES (?, ?, ?, ?)
    `
					)
					.run(data.name ?? 'pending', data.description, data.createdBy, data.createdBy);
				const lastID = result.lastInsertRowid as number;
				if (data.name === null) {
					this.db.prepare(`UPDATE incidents SET name = ? WHERE id = ?`).run(`Incident #${lastID}`, lastID);
				}
				return { lastID, transitions: this.insertMemberships(lastID, alertIds) };
			})()
		);
	}

	async updateIncidentOwner(incidentId: number, ownerId: number | null): Promise<IncidentOwnerUpdateResult> {
		return runAsync(() =>
			this.db
				.transaction((): IncidentOwnerUpdateResult => {
					const incident = this.db.prepare('SELECT * FROM incidents WHERE id = ?').get(incidentId) as
						IncidentRow | undefined;

					if (!incident) {
						return { status: 'incident_not_found' };
					}

					let ownerName: string | null = null;

					if (ownerId !== null) {
						const user = this.db.prepare('SELECT full_name FROM users WHERE id = ?').get(ownerId) as
							IncidentOwnerUserRow | undefined;

						if (!user) {
							return { status: 'user_not_found' };
						}

						ownerName = user.full_name;
					}

					const changedAlertIds: string[] = [];

					if (incident.owner_id !== ownerId) {
						this.db
							.prepare(
								`
                    UPDATE incidents
                    SET owner_id = ?,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                `
							)
							.run(ownerId, incidentId);

						// Clearing incident ownership preserves member owners.
						if (ownerId !== null) {
							const active = this.db
								.prepare(
									`
                        UPDATE alerts
                        SET owner_id = ?
                        WHERE owner_id IS ?
                        AND id IN (
                            SELECT alert_id
                            FROM incident_alerts
                            WHERE incident_id = ?
                        )
                        RETURNING id
                    `
								)
								.all(ownerId, incident.owner_id, incidentId) as TransferredAlertRow[];

							const resolved = this.db
								.prepare(
									`
                        UPDATE alerts_resolved
                        SET owner_id = ?
                        WHERE owner_id IS ?
                        AND id IN (
                            SELECT alert_id
                            FROM incident_alerts
                            WHERE incident_id = ?
                        )
                        AND id NOT IN (SELECT id FROM alerts)
                        RETURNING id
                    `
								)
								.all(ownerId, incident.owner_id, incidentId) as TransferredAlertRow[];

							changedAlertIds.push(
								...active.map((alert) => alert.id),
								...resolved.map((alert) => alert.id)
							);
						}
					}

					return {
						status: 'updated',
						incidentName: incident.name,
						ownerName,
						changedAlertIds,
					};
				})
				.immediate()
		);
	}

	async updateIncident(id: number, data: UpdateIncidentInput): Promise<void> {
		return runAsync(() => {
			const updates: string[] = [];
			const values: unknown[] = [];
			if (data.name !== undefined) {
				updates.push('name = ?');
				values.push(data.name);
			}
			if (data.description !== undefined) {
				updates.push('description = ?');
				values.push(data.description);
			}
			if (updates.length === 0) return;
			updates.push('updated_at = CURRENT_TIMESTAMP');
			values.push(id);
			this.db.prepare(`UPDATE incidents SET ${updates.join(', ')} WHERE id = ?`).run(...values);
		});
	}

	async getIncidentById(id: number): Promise<Incident | undefined> {
		return runAsync(() => {
			const row = this.db.prepare(`SELECT * FROM incidents WHERE id = ?`).get(id) as IncidentRow | undefined;
			return row ? this.toIncident(row) : undefined;
		});
	}

	async getIncidentSummaries(): Promise<IncidentSummary[]> {
		return runAsync(() => {
			const rows = this.db
				.prepare(`${SUMMARY_SELECT} GROUP BY i.id, u.full_name ORDER BY i.created_at DESC`)
				.all() as IncidentSummaryRow[];
			return rows.map(this.toSummary);
		});
	}

	async getIncidentSummaryById(id: number): Promise<IncidentSummary | undefined> {
		return runAsync(() => {
			const row = this.db.prepare(`${SUMMARY_SELECT} WHERE i.id = ? GROUP BY i.id, u.full_name`).get(id) as
				IncidentSummaryRow | undefined;
			return row ? this.toSummary(row) : undefined;
		});
	}

	// Returns the alerts whose membership row this call actually deleted — removing a
	// non-member is a no-op, not a "removed" event.
	async removeAlerts(incidentId: number, alertIds: string[]): Promise<{ removedAlertIds: string[] }> {
		return runAsync(() => {
			const placeholders = alertIds.map(() => '?').join(', ');
			const members = this.db
				.prepare(`SELECT alert_id FROM incident_alerts WHERE incident_id = ? AND alert_id IN (${placeholders})`)
				.all(incidentId, ...alertIds) as { alert_id: string }[];
			this.db.transaction(() => {
				this.db
					.prepare(`DELETE FROM incident_alerts WHERE incident_id = ? AND alert_id IN (${placeholders})`)
					.run(incidentId, ...alertIds);
				this.db.prepare(`UPDATE incidents SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(incidentId);
			})();
			return { removedAlertIds: members.map((m) => m.alert_id) };
		});
	}

	// Which of the given ids name a real alert (active or resolved). Grouping a
	// nonexistent id would mint a phantom membership that inflates counts until the
	// prune sweep; rejecting up front keeps the API honest.
	async filterExistingAlertIds(alertIds: string[]): Promise<Set<string>> {
		if (alertIds.length === 0) return new Set();
		return runAsync(() => {
			const placeholders = alertIds.map(() => '?').join(', ');
			const rows = this.db
				.prepare(
					`SELECT id FROM alerts WHERE id IN (${placeholders})
					 UNION SELECT id FROM alerts_resolved WHERE id IN (${placeholders})`
				)
				.all(...alertIds, ...alertIds) as { id: string }[];
			return new Set(rows.map((r) => r.id));
		});
	}

	async getMemberCount(incidentId: number): Promise<number> {
		return runAsync(() => {
			const row = this.db
				.prepare(`SELECT COUNT(*) AS n FROM incident_alerts WHERE incident_id = ?`)
				.get(incidentId) as { n: number };
			return row.n;
		});
	}

	// Ungroup: the incident dies, member alerts survive untouched. Returns the member
	// ids so the caller can write per-alert history.
	async deleteIncident(id: number): Promise<{ memberAlertIds: string[] }> {
		return runAsync(() => {
			const members = this.db.prepare(`SELECT alert_id FROM incident_alerts WHERE incident_id = ?`).all(id) as {
				alert_id: string;
			}[];
			this.db.transaction(() => {
				this.db.prepare(`DELETE FROM incident_alerts WHERE incident_id = ?`).run(id);
				this.db.prepare(`DELETE FROM incidents WHERE id = ?`).run(id);
			})();
			return { memberAlertIds: members.map((m) => m.alert_id) };
		});
	}

	async getIncidentIdForAlert(alertId: string): Promise<number | null> {
		return runAsync(() => {
			const row = this.db.prepare(`SELECT incident_id FROM incident_alerts WHERE alert_id = ?`).get(alertId) as
				{ incident_id: number } | undefined;
			return row?.incident_id ?? null;
		});
	}

	// alertId -> incidentId for the whole mapping table: the alert snapshots attach
	// incidentId to every alert in one pass with this.
	async getMembershipMap(): Promise<Map<string, number>> {
		return runAsync(() => {
			const rows = this.db.prepare(`SELECT alert_id, incident_id FROM incident_alerts`).all() as {
				alert_id: string;
				incident_id: number;
			}[];
			return new Map(rows.map((r) => [r.alert_id, r.incident_id]));
		});
	}

	// Self-healing sweep for HARD deletions that bypass the incident endpoints —
	// retention purges resolved alerts with raw SQL, and nothing stops direct DB
	// surgery either. Memberships whose alert exists in neither table are dropped, and
	// incidents left empty dissolve — but only after a minute's grace: create() inserts
	// the incident before its first members, and a concurrent sweep in that gap would
	// eat the newborn.
	//
	// Runs on every list/get, and every open client polls the list every few seconds, so
	// the common case (nothing dangling) must stay a READ: a write transaction per poll
	// per viewer would contend with ingest for the write lock for nothing. The sweep only
	// opens one when the check found something to remove.
	async pruneDanglingMemberships(): Promise<void> {
		return runAsync(() => {
			const dirty = this.db
				.prepare(
					`SELECT EXISTS (SELECT 1 FROM incident_alerts WHERE ${DANGLING_MEMBERSHIP_WHERE})
					     OR EXISTS (SELECT 1 FROM incidents WHERE ${EMPTY_INCIDENT_WHERE})`
				)
				.pluck()
				.get() as number;
			if (!dirty) return;
			this.db.transaction(() => {
				this.db.prepare(`DELETE FROM incident_alerts WHERE ${DANGLING_MEMBERSHIP_WHERE}`).run();
				this.db.prepare(`DELETE FROM incidents WHERE ${EMPTY_INCIDENT_WHERE}`).run();
			})();
		});
	}

	// Delete-forever of a resolved alert must not leave a dangling membership. Returns
	// the incidents affected so the caller can dissolve any that became empty.
	async removeMembershipForAlerts(alertIds: string[]): Promise<{ affectedIncidentIds: number[] }> {
		if (alertIds.length === 0) return { affectedIncidentIds: [] };
		return runAsync(() => {
			const placeholders = alertIds.map(() => '?').join(', ');
			const affected = this.db
				.prepare(`SELECT DISTINCT incident_id FROM incident_alerts WHERE alert_id IN (${placeholders})`)
				.all(...alertIds) as { incident_id: number }[];
			this.db.prepare(`DELETE FROM incident_alerts WHERE alert_id IN (${placeholders})`).run(...alertIds);
			return { affectedIncidentIds: affected.map((a) => a.incident_id) };
		});
	}
}
