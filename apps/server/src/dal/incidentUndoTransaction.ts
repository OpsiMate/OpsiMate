import Database from 'better-sqlite3';
import {
	DissolvedIncidentSnapshot,
	PendingIncidentUndo,
	UndoAlertOrigin,
	UndoConflictError,
} from '../bl/incidents/incidentUndo';

interface IncidentTargetRow {
	id: number;
	name: string;
	description: string | null;
}

interface OwnerRow {
	owner_id: number | null;
}

export interface UndoAuditTransactionInfo {
	targetIncidentName: string;
	dissolved: boolean;
	restoredAlertIds: string[];
}

export interface ExecuteUndoTransactionInput {
	record: PendingIncidentUndo;
	onAuditInTransaction: (info: UndoAuditTransactionInfo) => void;
}

export interface RestoredIncidentHistory {
	previousIncidentName: string;
	alertIds: string[];
}

export interface ExecuteUndoTransactionResult {
	targetIncidentId: number;
	targetIncidentName: string;
	dissolved: boolean;
	restoredAlertIds: string[];
	ungroupedAlertIds: string[];
	restoredToPrevious: RestoredIncidentHistory[];
	unclaimedAlertIds: string[];
}

const restoreIncidentRow = (db: Database.Database, snapshot: DissolvedIncidentSnapshot): number => {
	const existing = db.prepare(`SELECT id FROM incidents WHERE id = ?`).get(snapshot.id) as { id: number } | undefined;
	if (!existing) {
		db.prepare(`INSERT INTO incidents (id, name, description, created_by) VALUES (?, ?, ?, ?)`).run(
			snapshot.id,
			snapshot.name,
			snapshot.description,
			snapshot.createdBy
		);
		return snapshot.id;
	}
	const result = db
		.prepare(`INSERT INTO incidents (name, description, created_by) VALUES (?, ?, ?)`)
		.run(snapshot.name, snapshot.description, snapshot.createdBy);
	return result.lastInsertRowid as number;
};

const evaluateTargetInTx = (
	db: Database.Database,
	record: PendingIncidentUndo
): {
	targetRow: IncidentTargetRow;
	alertsToRestore: UndoAlertOrigin[];
	shouldDissolve: boolean;
	metadataChanged: boolean;
} => {
	const targetRow = db
		.prepare(`SELECT id, name, description FROM incidents WHERE id = ?`)
		.get(record.targetIncidentId) as IncidentTargetRow | undefined;
	if (!targetRow) {
		throw new UndoConflictError('Incident no longer exists');
	}
	const memberRows = db
		.prepare(`SELECT alert_id FROM incident_alerts WHERE incident_id = ?`)
		.all(record.targetIncidentId) as { alert_id: string }[];
	const currentMembers = new Set(memberRows.map((r) => r.alert_id));
	const alertsToRestore = record.alerts.filter((a) => currentMembers.has(a.alertId));
	if (alertsToRestore.length === 0) {
		throw new UndoConflictError('Alerts have already been moved or removed');
	}
	const metadataChanged =
		record.kind === 'create' &&
		(targetRow.name !== record.targetIncidentName || targetRow.description !== record.targetIncidentDescription);
	const allMembersBelongToUndo = currentMembers.size === alertsToRestore.length;
	if (metadataChanged && allMembersBelongToUndo) {
		throw new UndoConflictError('Incident was modified after creation');
	}
	const isExactAlertSet = allMembersBelongToUndo && alertsToRestore.length === record.alerts.length;
	const shouldDissolve = record.kind === 'create' && isExactAlertSet && !metadataChanged;
	return { targetRow, alertsToRestore, shouldDissolve, metadataChanged };
};

const restorePreviousMembershipsInTx = (
	db: Database.Database,
	record: PendingIncidentUndo,
	alertsToRestore: UndoAlertOrigin[]
): { ungroupedAlertIds: string[]; restoredToPrevious: RestoredIncidentHistory[] } => {
	const ungroupedAlertIds: string[] = [];
	const byPrevious = new Map<number, string[]>();
	for (const origin of alertsToRestore) {
		if (origin.previousIncidentId === null) {
			ungroupedAlertIds.push(origin.alertId);
		} else {
			const list = byPrevious.get(origin.previousIncidentId);
			if (list) list.push(origin.alertId);
			else byPrevious.set(origin.previousIncidentId, [origin.alertId]);
		}
	}
	const restoredToPrevious: RestoredIncidentHistory[] = [];
	const upsertMember = db.prepare(`INSERT OR REPLACE INTO incident_alerts (incident_id, alert_id) VALUES (?, ?)`);
	for (const [prevId, prevAlertIds] of byPrevious) {
		let prevRow = db.prepare(`SELECT id, name FROM incidents WHERE id = ?`).get(prevId) as
			{ id: number; name: string } | undefined;
		if (!prevRow) {
			const snapshot = record.dissolvedIncidents.get(prevId);
			if (snapshot) {
				const restoredId = restoreIncidentRow(db, snapshot);
				prevRow = db.prepare(`SELECT id, name FROM incidents WHERE id = ?`).get(restoredId) as
					{ id: number; name: string } | undefined;
			}
		}
		if (prevRow) {
			for (const alertId of prevAlertIds) upsertMember.run(prevRow.id, alertId);
			db.prepare(`UPDATE incidents SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(prevRow.id);
			restoredToPrevious.push({ previousIncidentName: prevRow.name, alertIds: prevAlertIds });
		} else {
			ungroupedAlertIds.push(...prevAlertIds);
		}
	}
	return { ungroupedAlertIds, restoredToPrevious };
};

const restoreClaimedOwnersInTx = (db: Database.Database, alertsToRestore: UndoAlertOrigin[]): string[] => {
	const unclaimedAlertIds: string[] = [];
	for (const origin of alertsToRestore) {
		if (origin.claimedOwnerId === null) continue;
		const activeRow = db.prepare(`SELECT owner_id FROM alerts WHERE id = ?`).get(origin.alertId) as
			OwnerRow | undefined;
		if (activeRow && activeRow.owner_id === origin.claimedOwnerId) {
			db.prepare(`UPDATE alerts SET owner_id = NULL WHERE id = ?`).run(origin.alertId);
			unclaimedAlertIds.push(origin.alertId);
			continue;
		}
		const resolvedRow = db.prepare(`SELECT owner_id FROM alerts_resolved WHERE id = ?`).get(origin.alertId) as
			OwnerRow | undefined;
		if (resolvedRow && resolvedRow.owner_id === origin.claimedOwnerId) {
			db.prepare(`UPDATE alerts_resolved SET owner_id = NULL WHERE id = ?`).run(origin.alertId);
			unclaimedAlertIds.push(origin.alertId);
		}
	}
	return unclaimedAlertIds;
};

export const executeIncidentUndoTransaction = (
	db: Database.Database,
	{ record, onAuditInTransaction }: ExecuteUndoTransactionInput
): ExecuteUndoTransactionResult =>
	db.transaction(() => {
		const { targetRow, alertsToRestore, shouldDissolve, metadataChanged } = evaluateTargetInTx(db, record);
		const { ungroupedAlertIds, restoredToPrevious } = restorePreviousMembershipsInTx(db, record, alertsToRestore);
		let dissolved = shouldDissolve;
		if (dissolved) {
			db.prepare(`DELETE FROM incidents WHERE id = ?`).run(record.targetIncidentId);
		} else {
			if (ungroupedAlertIds.length > 0) {
				const placeholders = ungroupedAlertIds.map(() => '?').join(', ');
				db.prepare(`DELETE FROM incident_alerts WHERE incident_id = ? AND alert_id IN (${placeholders})`).run(
					record.targetIncidentId,
					...ungroupedAlertIds
				);
				db.prepare(`UPDATE incidents SET updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(
					record.targetIncidentId
				);
			}
			const remaining = db
				.prepare(`SELECT COUNT(*) AS n FROM incident_alerts WHERE incident_id = ?`)
				.get(record.targetIncidentId) as { n: number };
			if (remaining.n === 0) {
				if (metadataChanged) {
					throw new UndoConflictError('Incident was modified after creation');
				}
				db.prepare(`DELETE FROM incidents WHERE id = ?`).run(record.targetIncidentId);
				dissolved = true;
			}
		}
		const unclaimedAlertIds = restoreClaimedOwnersInTx(db, alertsToRestore);
		const restoredAlertIds = alertsToRestore.map((a) => a.alertId);
		onAuditInTransaction({ targetIncidentName: targetRow.name, dissolved, restoredAlertIds });
		return {
			targetIncidentId: record.targetIncidentId,
			targetIncidentName: targetRow.name,
			dissolved,
			restoredAlertIds,
			ungroupedAlertIds,
			restoredToPrevious,
			unclaimedAlertIds,
		};
	})();
