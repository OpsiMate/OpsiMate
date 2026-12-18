import { IncidentSummary } from '@OpsiMate/shared';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { AlertHistoryRepository } from '../src/dal/alertHistoryRepository';
import { IncidentRepository } from '../src/dal/incidentRepository';
import { AuditLogRepository } from '../src/dal/auditLogRepository';
import { AuditBL } from '../src/bl/audit/audit.bl';
import { IncidentAlertsPort, IncidentBL } from '../src/bl/incidents/incident.bl';
import { IncidentUndoStore, UndoConflictError } from '../src/bl/incidents/incidentUndo';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';

interface AlertDbRow {
	id: string;
	owner_id: number | null;
}

interface IncidentCountRow {
	n: number;
}

interface UserIdRow {
	id: number;
}

let db: Database.Database;
let incidentRepo: IncidentRepository;
let alertHistoryRepo: AlertHistoryRepository;
let auditBL: AuditBL;
let testUserId: number;
let secondUserId: number;

const createAlertsPort = (dbInstance: Database.Database): IncidentAlertsPort => ({
	invalidateSnapshots: () => {},
	claimUnowned: (alertIds, actor) => {
		if (actor.id === null) return Promise.resolve([]);
		const claimed: string[] = [];
		for (const id of alertIds) {
			const row = dbInstance.prepare('SELECT owner_id FROM alerts WHERE id = ?').get(id) as
				{ owner_id: number | null } | undefined;
			if (row && row.owner_id === null) {
				dbInstance.prepare('UPDATE alerts SET owner_id = ? WHERE id = ?').run(actor.id, id);
				claimed.push(id);
			}
		}
		return Promise.resolve(claimed);
	},
	unclaimIfOwnedBy: async () => {},
});

const insertAlert = (id: string, ownerId: number | null = null) => {
	db.prepare(
		`INSERT INTO alerts (id, status, severity, tags, starts_at, updated_at, alert_url, alert_name, summary, is_dismissed, owner_id)
		 VALUES (?, 'firing', 'warning', '{}', '2026-08-10T10:00:00.000Z', '2026-08-10T10:00:00.000Z', ?, ?, 'Summary', 0, ?)`
	).run(id, `https://example.com/${id}`, `Alert ${id}`, ownerId);
};

beforeAll(async () => {
	db = await setupDB();
	const app = await setupExpressApp(db);
	await setupUserWithToken(app);
	const user = db.prepare('SELECT id FROM users WHERE email = ?').get('provideruser@example.com') as
		UserIdRow | undefined;
	if (!user) throw new Error('Expected test user to exist');
	testUserId = user.id;
	const inserted = db
		.prepare(
			`INSERT INTO users (username, email, password_hash, full_name, role) VALUES ('seconduser', 'second@example.com', 'hash', 'Second User', 'editor')`
		)
		.run();
	secondUserId = inserted.lastInsertRowid as number;
	incidentRepo = new IncidentRepository(db);
	alertHistoryRepo = new AlertHistoryRepository(db);
	auditBL = new AuditBL(new AuditLogRepository(db));
});

beforeEach(() => {
	db.exec('DELETE FROM incident_alerts');
	db.exec('DELETE FROM incidents');
	db.exec('DELETE FROM audit_logs');
	db.exec('DELETE FROM alerts');
	insertAlert('s-1', null);
	insertAlert('s-2', null);
	insertAlert('s-3', testUserId);
});

afterAll(() => {
	db.close();
});

describe('incident undo atomicity and edge-case safety', () => {
	test('rolls back all DB changes when audit logging fails inside undo transaction', async () => {
		const failingAuditBL = {
			logActionInTransaction: () => {
				throw new Error('Audit write failure');
			},
		} as unknown as AuditBL;
		const store = new IncidentUndoStore();
		const bl = new IncidentBL(incidentRepo, alertHistoryRepo, createAlertsPort(db), failingAuditBL, store);
		const actor = { id: testUserId, name: 'Test User' };

		const { summary, undoToken } = await bl.create({ name: 'Atomic Test', alertIds: ['s-1', 's-2'] }, actor);
		expect(undoToken).toBeDefined();

		await expect(bl.undo(undoToken!, actor)).rejects.toThrow('Audit write failure');

		const incidentAfter = await incidentRepo.getIncidentSummaryById(summary.id);
		expect(incidentAfter?.alertIds.sort()).toEqual(['s-1', 's-2']);
		const ownerAfter = db.prepare('SELECT owner_id FROM alerts WHERE id = ?').get('s-1') as AlertDbRow;
		expect(ownerAfter.owner_id).toBe(1);
		// Claim was released because transaction rolled back, so token is not marked completed.
		expect(store.has(undoToken!)).toBe(true);
	});

	test('dissolves created incident on partial stale state when remaining members drop to zero', async () => {
		const store = new IncidentUndoStore();
		const bl = new IncidentBL(incidentRepo, alertHistoryRepo, createAlertsPort(db), auditBL, store);
		const actor = { id: testUserId, name: 'Test User' };

		const { summary, undoToken } = await bl.create({ name: 'Partial Create', alertIds: ['s-1', 's-2'] }, actor);
		await bl.create({ name: 'Other', alertIds: ['s-1'] }, actor);

		const result = await bl.undo(undoToken!, actor);
		expect(result.dissolved).toBe(true);
		expect(result.restoredAlertIds).toEqual(['s-2']);
		expect(await incidentRepo.getIncidentById(summary.id)).toBeUndefined();
	});

	test('dissolves target incident on add-undo when remaining members drop to zero', async () => {
		const store = new IncidentUndoStore();
		const bl = new IncidentBL(incidentRepo, alertHistoryRepo, createAlertsPort(db), auditBL, store);
		const actor = { id: testUserId, name: 'Test User' };

		const { summary: target } = await bl.create({ name: 'Target', alertIds: ['s-3'] }, actor);
		const added = await bl.addAlerts(target.id, ['s-1'], actor);
		await bl.removeAlerts(target.id, ['s-3'], actor);

		const result = await bl.undo(added!.undoToken!, actor);
		expect(result.dissolved).toBe(true);
		expect(result.restoredAlertIds).toEqual(['s-1']);
		const count = db.prepare('SELECT COUNT(*) AS n FROM incidents WHERE id = ?').get(target.id) as IncidentCountRow;
		expect(count.n).toBe(0);
	});

	test('preserves reassigned alert ownership when undoing incident action', async () => {
		const store = new IncidentUndoStore();
		const bl = new IncidentBL(incidentRepo, alertHistoryRepo, createAlertsPort(db), auditBL, store);
		const actor = { id: testUserId, name: 'Test User' };

		const { undoToken } = await bl.create({ name: 'Ownership Guard', alertIds: ['s-1'] }, actor);
		// Simulate another user taking ownership of s-1 before undo.
		db.prepare('UPDATE alerts SET owner_id = ? WHERE id = ?').run(secondUserId, 's-1');

		await bl.undo(undoToken!, actor);

		const row = db.prepare('SELECT owner_id FROM alerts WHERE id = ?').get('s-1') as AlertDbRow;
		expect(row.owner_id).toBe(secondUserId);
	});

	test('handles concurrent undo calls safely with only one succeeding', async () => {
		const store = new IncidentUndoStore();
		const bl = new IncidentBL(incidentRepo, alertHistoryRepo, createAlertsPort(db), auditBL, store);
		const actor = { id: testUserId, name: 'Test User' };

		const { undoToken } = await bl.create({ name: 'Race', alertIds: ['s-1'] }, actor);
		const outcomes = await Promise.allSettled([bl.undo(undoToken!, actor), bl.undo(undoToken!, actor)]);

		const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
		const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
		expect(fulfilled.length).toBe(1);
		expect(rejected.length).toBe(1);
		expect(rejected[0].reason).toBeInstanceOf(UndoConflictError);
	});

	test('prunes completed tokens after retention grace period using injectable clock', () => {
		let currentTime = 1_000;
		const store = new IncidentUndoStore(10_000, () => currentTime, 5_000);
		const summary = { id: 1, name: 'Test', description: null } as IncidentSummary;

		const token1 = store.register({
			kind: 'create',
			targetIncident: summary,
			alerts: [{ alertId: 's-1', previousIncidentId: null, claimedOwnerId: 1 }],
			dissolvedIncidents: new Map(),
			createdByUserId: 1,
		});
		store.claimForExecution(token1, 1);
		store.markCompleted(token1);

		// Within retention grace period: repeated request still gets UndoConflictError.
		currentTime = 4_000;
		expect(() => store.claimForExecution(token1, 1)).toThrow(UndoConflictError);
		expect(store.has(token1)).toBe(true);

		// After retention grace period: registering next token prunes completed token1.
		currentTime = 7_000;
		store.register({
			kind: 'create',
			targetIncident: summary,
			alerts: [{ alertId: 's-2', previousIncidentId: null, claimedOwnerId: 1 }],
			dissolvedIncidents: new Map(),
			createdByUserId: 1,
		});
		expect(store.has(token1)).toBe(false);
	});
});
