import { AuditActionType, AuditLog, AuditResourceType, IncidentSummary } from '@OpsiMate/shared';
import Database from 'better-sqlite3';
import { SuperTest, Test } from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
	IncidentUndoStore,
	UndoConflictError,
	UndoExpiredError,
	UndoForbiddenError,
	UndoNotFoundError,
} from '../src/bl/incidents/incidentUndo';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';

interface AlertListRow {
	id: string;
	incidentId?: number | null;
	ownerId?: string | null;
}

interface UserRow {
	id: number;
}

let app: SuperTest<Test>;
let db: Database.Database;
let jwtToken: string;
let testUserId: number;

const insertAlert = (id: string, name: string, ownerId: number | null = null) => {
	db.prepare(
		`INSERT INTO alerts (id, status, severity, tags, starts_at, updated_at, alert_url, alert_name, summary, is_dismissed, owner_id)
		 VALUES (?, 'firing', 'warning', '{}', ?, ?, ?, ?, 'Summary', 0, ?)`
	).run(id, '2026-08-10T10:00:00.000Z', '2026-08-10T10:00:00.000Z', `https://example.com/${id}`, name, ownerId);
};

const get = (url: string) => app.get(url).set('Authorization', `Bearer ${jwtToken}`);
const post = (url: string, body: object) => app.post(url).set('Authorization', `Bearer ${jwtToken}`).send(body);
const patch = (url: string, body: object) => app.patch(url).set('Authorization', `Bearer ${jwtToken}`).send(body);
const del = (url: string) => app.delete(url).set('Authorization', `Bearer ${jwtToken}`);

const alertById = async (id: string): Promise<AlertListRow | undefined> => {
	const res = await get('/api/v1/alerts');
	const alerts = res.body.data.alerts as AlertListRow[];
	return alerts.find((a) => a.id === id);
};

beforeAll(async () => {
	db = await setupDB();
	app = await setupExpressApp(db);
	jwtToken = await setupUserWithToken(app);
	const user = db.prepare('SELECT id FROM users WHERE email = ?').get('provideruser@example.com') as
		UserRow | undefined;
	if (!user) throw new Error('Expected test user to exist');
	testUserId = user.id;
});

beforeEach(() => {
	db.exec('DELETE FROM incident_alerts');
	db.exec('DELETE FROM incidents');
	db.exec('DELETE FROM audit_logs');
	db.exec('DELETE FROM alerts');
	insertAlert('u-unowned-1', 'Unowned Alert 1', null);
	insertAlert('u-unowned-2', 'Unowned Alert 2', null);
	insertAlert('u-owned-1', 'Owned Alert 1', testUserId);
	insertAlert('u-other-1', 'Other Alert 1', null);
});

afterAll(() => {
	db.close();
});

describe('incident undo API', () => {
	test('undoes adding an unowned alert to an incident and restores unassigned state', async () => {
		const created = await post('/api/v1/incidents', { name: 'Target', alertIds: ['u-owned-1'] });
		expect(created.status).toBe(201);
		const targetId = created.body.data.id as number;

		const added = await post(`/api/v1/incidents/${targetId}/alerts`, { alertIds: ['u-unowned-1'] });
		expect(added.status).toBe(200);
		expect(typeof added.body.undoToken).toBe('string');

		const afterAdd = await alertById('u-unowned-1');
		expect(afterAdd?.incidentId).toBe(targetId);
		expect(afterAdd?.ownerId).toBe(String(testUserId));

		const undone = await post('/api/v1/incidents/undo', { undoToken: added.body.undoToken });
		expect(undone.status).toBe(200);
		expect(undone.body.data.dissolved).toBe(false);
		expect(undone.body.data.restoredAlertIds).toEqual(['u-unowned-1']);

		const afterUndo = await alertById('u-unowned-1');
		expect(afterUndo?.incidentId ?? null).toBeNull();
		expect(afterUndo?.ownerId ?? null).toBeNull();

		const targetRes = await get(`/api/v1/incidents/${targetId}`);
		expect(targetRes.status).toBe(200);
		expect((targetRes.body.data as IncidentSummary).alertIds).toEqual(['u-owned-1']);
	});

	test('undoes moving an owned alert from its previous incident back to its original incident', async () => {
		const first = await post('/api/v1/incidents', { name: 'Original', alertIds: ['u-owned-1', 'u-unowned-2'] });
		const second = await post('/api/v1/incidents', { name: 'Destination', alertIds: ['u-other-1'] });
		const firstId = first.body.data.id as number;
		const secondId = second.body.data.id as number;

		const moved = await post(`/api/v1/incidents/${secondId}/alerts`, { alertIds: ['u-owned-1'] });
		expect(moved.status).toBe(200);

		const undone = await post('/api/v1/incidents/undo', { undoToken: moved.body.undoToken });
		expect(undone.status).toBe(200);
		expect(undone.body.data.dissolved).toBe(false);

		const restored = await alertById('u-owned-1');
		expect(restored?.incidentId).toBe(firstId);
		expect(restored?.ownerId).toBe(String(testUserId));
	});

	test('restores a source incident that was dissolved when its last alert was dragged away', async () => {
		const solo = await post('/api/v1/incidents', { name: 'Solo Incident', alertIds: ['u-owned-1'] });
		const dest = await post('/api/v1/incidents', { name: 'Destination', alertIds: ['u-other-1'] });
		const soloId = solo.body.data.id as number;
		const destId = dest.body.data.id as number;

		const moved = await post(`/api/v1/incidents/${destId}/alerts`, { alertIds: ['u-owned-1'] });
		expect(moved.status).toBe(200);
		const missing = await get(`/api/v1/incidents/${soloId}`);
		expect(missing.status).toBe(404);

		const undone = await post('/api/v1/incidents/undo', { undoToken: moved.body.undoToken });
		expect(undone.status).toBe(200);

		const restoredSolo = await get(`/api/v1/incidents/${soloId}`);
		expect(restoredSolo.status).toBe(200);
		expect(restoredSolo.body.data.name).toBe('Solo Incident');
		expect(restoredSolo.body.data.alertIds).toEqual(['u-owned-1']);
	});

	test('undoes grouping selected alerts and dissolves newly created incident when safe', async () => {
		const grouped = await post('/api/v1/incidents', {
			name: 'Grouped Incident',
			alertIds: ['u-unowned-1', 'u-owned-1'],
		});
		expect(grouped.status).toBe(201);
		const newId = grouped.body.data.id as number;

		const undone = await post('/api/v1/incidents/undo', { undoToken: grouped.body.undoToken });
		expect(undone.status).toBe(200);
		expect(undone.body.data.dissolved).toBe(true);
		expect(undone.body.data.restoredAlertIds.sort()).toEqual(['u-owned-1', 'u-unowned-1']);

		const gone = await get(`/api/v1/incidents/${newId}`);
		expect(gone.status).toBe(404);

		const unownedAfter = await alertById('u-unowned-1');
		const ownedAfter = await alertById('u-owned-1');
		expect(unownedAfter?.incidentId ?? null).toBeNull();
		expect(unownedAfter?.ownerId ?? null).toBeNull();
		expect(ownedAfter?.incidentId ?? null).toBeNull();
		expect(ownedAfter?.ownerId).toBe(String(testUserId));
	});

	test('preserves newly created incident when unrelated alerts are subsequently added', async () => {
		const grouped = await post('/api/v1/incidents', {
			name: 'Grouped Incident',
			alertIds: ['u-unowned-1'],
		});
		const newId = grouped.body.data.id as number;

		const addedOther = await post(`/api/v1/incidents/${newId}/alerts`, { alertIds: ['u-other-1'] });
		expect(addedOther.status).toBe(200);

		const undone = await post('/api/v1/incidents/undo', { undoToken: grouped.body.undoToken });
		expect(undone.status).toBe(200);
		expect(undone.body.data.dissolved).toBe(false);
		expect(undone.body.data.restoredAlertIds).toEqual(['u-unowned-1']);

		const preserved = await get(`/api/v1/incidents/${newId}`);
		expect(preserved.status).toBe(200);
		expect(preserved.body.data.alertIds).toEqual(['u-other-1']);

		const restoredUnowned = await alertById('u-unowned-1');
		expect(restoredUnowned?.incidentId ?? null).toBeNull();
		expect(restoredUnowned?.ownerId ?? null).toBeNull();
	});

	test('rejects repeated undo requests and avoids duplicate audit entries', async () => {
		const grouped = await post('/api/v1/incidents', {
			name: 'Repeat Guard',
			alertIds: ['u-unowned-1'],
		});
		const undoToken = grouped.body.undoToken as string;

		const first = await post('/api/v1/incidents/undo', { undoToken });
		expect(first.status).toBe(200);

		const second = await post('/api/v1/incidents/undo', { undoToken });
		expect(second.status).toBe(409);

		const auditRes = await get('/api/v1/audit?page=1&pageSize=20');
		expect(auditRes.status).toBe(200);
		const logs = (auditRes.body.data.logs as AuditLog[]).filter(
			(log) => log.resourceType === AuditResourceType.INCIDENT
		);
		expect(logs.length).toBe(1);
		expect(logs[0].actionType).toBe(AuditActionType.DELETE);
		expect(logs[0].userId).toBe(testUserId);
		expect(logs[0].userName).toBe('Provider User');
		expect(logs[0].resourceName).toBe('Repeat Guard');
		expect(logs[0].timestamp).toBeDefined();
	});

	test('rejects stale state when incident was deleted or alerts were moved elsewhere', async () => {
		const grouped = await post('/api/v1/incidents', {
			name: 'Stale Incident',
			alertIds: ['u-unowned-1'],
		});
		const undoToken = grouped.body.undoToken as string;
		const incidentId = grouped.body.data.id as number;

		await del(`/api/v1/incidents/${incidentId}`).expect(200);

		const undone = await post('/api/v1/incidents/undo', { undoToken });
		expect(undone.status).toBe(409);
	});

	test('rejects undo when newly created incident was renamed without new alerts', async () => {
		const grouped = await post('/api/v1/incidents', {
			name: 'Initial Name',
			alertIds: ['u-unowned-1'],
		});
		const undoToken = grouped.body.undoToken as string;
		const incidentId = grouped.body.data.id as number;

		await patch(`/api/v1/incidents/${incidentId}`, { name: 'Edited Name' }).expect(200);

		const undone = await post('/api/v1/incidents/undo', { undoToken });
		expect(undone.status).toBe(409);

		const stillExists = await get(`/api/v1/incidents/${incidentId}`);
		expect(stillExists.status).toBe(200);
	});
});

describe('IncidentUndoStore lifecycle', () => {
	test('expires tokens after the configured window without wall-clock waiting', () => {
		let currentTime = 1_000;
		const store = new IncidentUndoStore(10_000, () => currentTime);
		const summary = { id: 1, name: 'Test', description: null } as IncidentSummary;
		const token = store.register({
			kind: 'create',
			targetIncident: summary,
			alerts: [{ alertId: 'a1', previousIncidentId: null, claimedOwnerId: 1 }],
			dissolvedIncidents: new Map(),
			createdByUserId: 1,
		});

		currentTime = 11_001;
		expect(() => store.claimForExecution(token, 1)).toThrow(UndoExpiredError);
		expect(() => store.claimForExecution(token, 1)).toThrow(UndoNotFoundError);
	});

	test('guards against concurrent in-progress claims and cross-user undo', () => {
		const store = new IncidentUndoStore(10_000, () => 1_000);
		const summary = { id: 1, name: 'Test', description: null } as IncidentSummary;
		const token = store.register({
			kind: 'add',
			targetIncident: summary,
			alerts: [{ alertId: 'a1', previousIncidentId: null, claimedOwnerId: 1 }],
			dissolvedIncidents: new Map(),
			createdByUserId: 1,
		});

		expect(() => store.claimForExecution(token, 2)).toThrow(UndoForbiddenError);
		store.claimForExecution(token, 1);
		expect(() => store.claimForExecution(token, 1)).toThrow(UndoConflictError);
	});
});
