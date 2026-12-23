import { SuperTest, Test } from 'supertest';
import {
	Alert,
	ALERT_COMMENT_MAX_LENGTH,
	AlertStatus,
	AlertType,
	DEFAULT_ALERT_SEVERITY,
	Logger,
} from '@OpsiMate/shared';
import Database from 'better-sqlite3';
import { AlertRow, ResolvedAlertRow } from '../src/dal/models';
import { AlertRepository } from '../src/dal/alertRepository';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';

const logger = new Logger('test-alerts');

let app: SuperTest<Test>;
let db: Database.Database;
let testAlerts: Alert[] = [];
let testResolvedAlerts: Alert[] = [];
let jwtToken: string;

const seedAlerts = () => {
	// Clear existing alerts
	db.exec('DELETE FROM alerts');
	db.exec('DELETE FROM alerts_resolved');

	// Create sample active alerts
	const sampleAlerts: Omit<AlertRow, 'created_at'>[] = [
		{
			id: 'alert-1',
			type: 'Grafana',
			status: 'active',
			tags: JSON.stringify({ tag: 'system' }),
			starts_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
			alert_url: 'https://example.com/alert/1',
			alert_name: 'Test Alert 1',
			summary: 'Summary 1',
			runbook_url: 'https://runbook.com/1',
			is_dismissed: false,
		},
		{
			id: 'alert-2',
			type: 'Grafana',
			status: 'warning',
			tags: JSON.stringify({ tag: 'security' }),
			starts_at: new Date(Date.now() - 3600000).toISOString(), // 1 hour ago
			updated_at: new Date().toISOString(),
			alert_url: 'https://example.com/alert/2',
			alert_name: 'Test Alert 2',
			summary: 'Summary 2',
			runbook_url: 'https://runbook.com/2',
			is_dismissed: false,
		},
		{
			id: 'alert-3',
			status: 'critical',
			type: 'Grafana',
			tags: JSON.stringify({ tag: 'database' }),
			starts_at: new Date(Date.now() - 7200000).toISOString(), // 2 hours ago
			updated_at: new Date().toISOString(),
			alert_url: 'https://example.com/alert/3',
			alert_name: 'Test Alert 3',
			summary: 'Summary 3',
			runbook_url: 'https://runbook.com/3',
			is_dismissed: true,
		},
	];

	// Insert active alerts
	const insertStmt = db.prepare(`
        INSERT INTO alerts (id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url,
                            is_dismissed)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

	sampleAlerts.forEach((alert) => {
		insertStmt.run(
			alert.id,
			alert.status,
			alert.tags,
			alert.starts_at,
			alert.updated_at,
			alert.alert_url,
			alert.alert_name,
			alert.summary,
			alert.runbook_url,
			alert.is_dismissed ? 1 : 0
		);
	});

	// -------------------------
	// Add sample resolved alert
	// -------------------------

	const sampleResolvedAlerts = [
		{
			id: 'resolved-1',
			type: 'Grafana' as AlertType,
			status: 'resolved',
			tags: { tag: 'system' },
			starts_at: new Date(Date.now() - 5 * 3600000).toISOString(), // 5 hours ago
			updated_at: new Date().toISOString(),
			alert_url: 'https://example.com/resolved/1',
			alert_name: 'Resolved Test Alert',
			summary: 'Resolved Summary',
			runbook_url: 'https://runbook.com/resolved1',
			archived_at: new Date().toISOString(),
			is_dismissed: false,
		},
	];

	const insertResolvedStmt = db.prepare(`
        INSERT INTO alerts_resolved
        (id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, archived_at,
         is_dismissed)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

	sampleResolvedAlerts.forEach((alert) => {
		insertResolvedStmt.run(
			alert.id,
			alert.status,
			JSON.stringify(alert.tags ?? {}),
			alert.starts_at,
			alert.updated_at,
			alert.alert_url,
			alert.alert_name,
			alert.summary,
			alert.runbook_url,
			alert.archived_at,
			alert.is_dismissed ? 1 : 0
		);
	});

	// Convert active alerts to exported testAlerts
	testAlerts = sampleAlerts.map((row) => ({
		id: row.id,
		status: row.status == 'firing' ? AlertStatus.FIRING : AlertStatus.RESOLVED,
		type: row.type,
		// The seed writes no severity column, and the repository reads a missing one
		// back as the default, so the fixture mirrors that.
		severity: DEFAULT_ALERT_SEVERITY,
		tags: JSON.parse(row.tags),
		startsAt: row.starts_at,
		updatedAt: row.updated_at,
		alertUrl: row.alert_url,
		alertName: row.alert_name,
		createdAt: Date.now().toString(),
		isSilenced: row.is_dismissed,
	}));

	// Optionally export resolved alerts to tests
	testResolvedAlerts = sampleResolvedAlerts.map((row) => ({
		id: row.id,
		status: row.status == 'firing' ? AlertStatus.FIRING : AlertStatus.RESOLVED,
		type: row.type,
		severity: DEFAULT_ALERT_SEVERITY,
		tags: row.tags,
		startsAt: row.starts_at,
		updatedAt: row.updated_at,
		alertUrl: row.alert_url,
		alertName: row.alert_name,
		archivedAt: row.archived_at,
		createdAt: Date.now().toString(),
		isSilenced: row.is_dismissed,
	}));

	logger.info(`Seeded ${sampleAlerts.length} active alerts + ${sampleResolvedAlerts.length} resolved alerts`);
};

beforeAll(async () => {
	db = await setupDB();
	app = await setupExpressApp(db);
	jwtToken = await setupUserWithToken(app);
});

beforeEach(() => {
	seedAlerts();
});

afterAll(() => {
	db.close();
});

describe('Alerts API', () => {
	describe('GET /api/v1/alerts', () => {
		test('should fetch all alerts successfully', async () => {
			const response = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(Array.isArray(response.body.data.alerts)).toBe(true);
			expect(response.body.data.alerts).toHaveLength(3);
		});

		test('should return correct alert structure', async () => {
			const response = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			const alerts = response.body.data?.alerts;

			expect(alerts[0]).toHaveProperty('id');
			expect(alerts[0]).toHaveProperty('status');
			expect(alerts[0]).toHaveProperty('tags');
			expect(alerts[0]).toHaveProperty('startsAt');
			expect(alerts[0]).toHaveProperty('updatedAt');
			expect(alerts[0]).toHaveProperty('alertUrl');
			expect(alerts[0]).toHaveProperty('alertName');
			expect(alerts[0]).toHaveProperty('isSilenced');
			expect(alerts[0]).toHaveProperty('summary');
			expect(alerts[0]).toHaveProperty('runbookUrl');
		});

		test('should return empty array when no alerts exist', async () => {
			// Clear all alerts
			db.exec('DELETE FROM alerts');

			const response = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alerts).toHaveLength(0);
		});
	});

	describe('PATCH /api/v1/alerts/:id/silence', () => {
		test('should silence an active alert successfully', async () => {
			const alertId = testAlerts[0].id; // 'alert-1'
			expect(testAlerts[0].isSilenced).toBe(false);

			const response = await app
				.patch(`/api/v1/alerts/${alertId}/silence`)
				.set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alert.isSilenced).toBe(true);
			expect(response.body.data?.alert.id).toBe(alertId);
		});

		test('should handle silencing an already silenced alert', async () => {
			const alertId = testAlerts[2].id; // 'alert-3' (already silenced)
			expect(testAlerts[2].isSilenced).toBe(true);

			const response = await app
				.patch(`/api/v1/alerts/${alertId}/silence`)
				.set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alert.isSilenced).toBe(true);
		});

		test('should return 404 for non-existent alert', async () => {
			const response = await app
				.patch('/api/v1/alerts/nonexistent-id-123/silence')
				.set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(404);
			expect(response.body.success).toBe(false);
		});

		test('should return 401 for request without authentication', async () => {
			const alertId = testAlerts[0].id; // 'alert-1'

			const response = await app.patch(`/api/v1/alerts/${alertId}/silence`);
			// No Authorization header set

			expect(response.status).toBe(401);
			expect(response.body.success).toBe(false);
		});
	});

	describe('PATCH /api/v1/alerts/:id/unsilence', () => {
		test('should unsilence a silenced alert successfully', async () => {
			const alertId = testAlerts[2].id; // 'alert-3' (already silenced)
			expect(testAlerts[2].isSilenced).toBe(true);

			const response = await app
				.patch(`/api/v1/alerts/${alertId}/unsilence`)
				.set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alert.isSilenced).toBe(false);
			expect(response.body.data?.alert.id).toBe(alertId);
		});

		test('should handle unsilencing an already active alert', async () => {
			const alertId = testAlerts[0].id; // 'alert-1' (not silenced)
			expect(testAlerts[0].isSilenced).toBe(false);

			const response = await app
				.patch(`/api/v1/alerts/${alertId}/unsilence`)
				.set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alert.isSilenced).toBe(false);
		});

		test('should return 404 for non-existent alert', async () => {
			const response = await app
				.patch('/api/v1/alerts/nonexistent-id-123/unsilence')
				.set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(404);
			expect(response.body.success).toBe(false);
		});

		test('should return 401 for request without authentication', async () => {
			const alertId = testAlerts[2].id; // 'alert-3'

			const response = await app.patch(`/api/v1/alerts/${alertId}/unsilence`);
			// No Authorization header set

			expect(response.status).toBe(401);
			expect(response.body.success).toBe(false);
		});

		test('should handle silence and unsilence cycle correctly', async () => {
			const alertId = testAlerts[0].id; // 'alert-1'

			// First silence the alert
			const silenceResponse = await app
				.patch(`/api/v1/alerts/${alertId}/silence`)
				.set('Authorization', `Bearer ${jwtToken}`);
			expect(silenceResponse.status).toBe(200);
			expect(silenceResponse.body.data?.alert.isSilenced).toBe(true);

			// Then unsilence the alert
			const unsilenceResponse = await app
				.patch(`/api/v1/alerts/${alertId}/unsilence`)
				.set('Authorization', `Bearer ${jwtToken}`);
			expect(unsilenceResponse.status).toBe(200);
			expect(unsilenceResponse.body.data?.alert.isSilenced).toBe(false);

			// Verify final state in database
			const finalStmt = db.prepare('SELECT is_dismissed FROM alerts WHERE id = ?');
			const finalResult = finalStmt.get(alertId) as { is_dismissed: number };
			expect(finalResult.is_dismissed).toBe(0);
		});
	});

	describe('PATCH /api/v1/alerts/:id/owner', () => {
		test('should set owner for an alert successfully', async () => {
			const alertId = testAlerts[0].id; // 'alert-1'
			// User ID 1 is the test user created in setupUserWithToken

			const response = await app
				.patch(`/api/v1/alerts/${alertId}/owner`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ownerId: '1' });

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alert.ownerId).toBe('1');
			expect(response.body.data?.alert.id).toBe(alertId);
		});

		test('should change owner for an alert successfully', async () => {
			const alertId = testAlerts[0].id; // 'alert-1'

			// First set owner to 1
			await app
				.patch(`/api/v1/alerts/${alertId}/owner`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ownerId: '1' });

			// Register a non-admin user (admin creates them)
			await app.post('/api/v1/users').set('Authorization', `Bearer ${jwtToken}`).send({
				email: 'who@example.com',
				fullName: 'Who User',
				password: 'securepassword',
				role: 'viewer',
			});

			// Then change owner to a different user (we'll use the same ID since we only have one test user)
			const response = await app
				.patch(`/api/v1/alerts/${alertId}/owner`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ownerId: '2' });

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alert.ownerId).toBe('2');
		});

		test('should clear owner for an alert (set to null)', async () => {
			const alertId = testAlerts[0].id; // 'alert-1'

			// First set an owner
			await app
				.patch(`/api/v1/alerts/${alertId}/owner`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ownerId: '1' });

			// Then clear the owner
			const response = await app
				.patch(`/api/v1/alerts/${alertId}/owner`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ownerId: null });

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data?.alert.ownerId).toBeNull();
		});

		test('should return 404 for non-existent alert', async () => {
			const response = await app
				.patch('/api/v1/alerts/nonexistent-id-123/owner')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ownerId: '1' });

			expect(response.status).toBe(404);
			expect(response.body.success).toBe(false);
		});

		test('should return 400 for invalid ownerId (number)', async () => {
			const alertId = testAlerts[0].id;

			const response = await app
				.patch(`/api/v1/alerts/${alertId}/owner`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ownerId: 1 });

			expect(response.status).toBe(400);
			expect(response.body.success).toBe(false);
			expect(response.body.error).toBe('Validation error');
		});

		test('should return 401 for request without authentication', async () => {
			const alertId = testAlerts[0].id;

			const response = await app.patch(`/api/v1/alerts/${alertId}/owner`).send({ ownerId: '1' });

			expect(response.status).toBe(401);
			expect(response.body.success).toBe(false);
		});
	});

	describe('POST /api/v1/alerts/custom', () => {
		test('should create a new alert successfully with valid payload', async () => {
			const payload = {
				id: 'new-alert-1',
				status: 'active',
				tags: { tag: 'testing' },
				startsAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				alertUrl: 'https://example.com/new',
				alertName: 'Custom Alert Test',
				summary: 'Something happened',
				runbookUrl: 'https://runbook.com/test',
				createdAt: new Date().toISOString(),
			};

			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data.alertId).toBe(payload.id);

			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(payload.id) as AlertRow;
			expect(row).toBeDefined();
			expect(row.alert_name).toBe(payload.alertName);
		});

		test('should persist a links array and serve it back on the alert', async () => {
			const payload = {
				id: 'links-alert-1',
				tags: {},
				alertName: 'Links Test',
				links: [
					{ label: 'OpsiMate demo', icon: '', url: 'https://demo.opsimate.dev/' },
					{ label: 'Grafana demo', icon: 'grafana', url: 'https://demo.grafana.dev/' },
				],
			};

			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT links FROM alerts WHERE id = ?').get(payload.id) as { links: string };
			expect(JSON.parse(row.links)).toEqual(payload.links);

			const list = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
			const alert = list.body.data.alerts.find((a: { id: string }) => a.id === payload.id);
			expect(alert.links).toEqual(payload.links);
		});

		test('should fold the fix field into the fix tag', async () => {
			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id: 'fix-field-alert', tags: {}, alertName: 'Fix Field Test', fix: 'manual' });

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT tags FROM alerts WHERE id = ?').get('fix-field-alert') as { tags: string };
			expect(JSON.parse(row.tags).fix).toBe('manual');
		});

		test('an explicit fix tag wins over the fix field', async () => {
			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id: 'fix-field-tag-wins',
					tags: { fix: 'auto' },
					alertName: 'Fix Tag Wins Test',
					fix: 'manual',
				});

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT tags FROM alerts WHERE id = ?').get('fix-field-tag-wins') as {
				tags: string;
			};
			expect(JSON.parse(row.tags).fix).toBe('auto');
		});

		test('should reject a links entry with an invalid url', async () => {
			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id: 'links-alert-bad',
					tags: {},
					alertName: 'Bad Links Test',
					links: [{ label: 'nope', url: 'not-a-url' }],
				});

			expect(response.status).toBe(400);
			expect(response.body.error).toBe('Validation error');
		});

		test('should store a normalized explicit severity', async () => {
			const payload = {
				id: 'severity-explicit',
				tags: {},
				alertName: 'Severity Test',
				severity: 'CRITICAL',
			};

			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(payload.id) as AlertRow;
			expect(row.severity).toBe('critical');
		});

		test('should default severity to warning when omitted, and mirror it into the tag', async () => {
			const payload = {
				id: 'severity-default',
				tags: {},
				alertName: 'Severity Default Test',
			};

			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(payload.id) as AlertRow;
			expect(row.severity).toBe('warning');
			expect(JSON.parse(row.tags).severity).toBe('warning');
		});

		test('should default severity for prototype-key payloads instead of crashing', async () => {
			// 'constructor' / '__proto__' survive lowercasing and would resolve to inherited
			// object members without the hasOwn guard in normalizeAlertSeverity.
			for (const [id, evil] of [
				['severity-proto-1', 'constructor'],
				['severity-proto-2', '__proto__'],
			]) {
				const response = await app
					.post('/api/v1/alerts/custom')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send({ id, tags: {}, alertName: 'Prototype Key Test', severity: evil });

				expect(response.status).toBe(200);
				const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as AlertRow;
				expect(row.severity).toBe('warning');
			}
		});

		test('should fall back to the severity tag when the explicit field is blank', async () => {
			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id: 'severity-blank-explicit',
					tags: { severity: 'critical' },
					alertName: 'Blank Severity Test',
					severity: '',
				});

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get('severity-blank-explicit') as AlertRow;
			expect(row.severity).toBe('critical');
		});

		test('should serve legacy rows (NULL severity column) from their severity tag', async () => {
			// Simulates a row written before the severity column existed.
			db.prepare(
				`INSERT INTO alerts (id, status, type, tags, starts_at, updated_at, alert_url, alert_name)
				 VALUES ('severity-legacy', 'firing', 'Zabbix', ?, ?, ?, '', 'Legacy Severity Test')`
			).run(JSON.stringify({ severity: 'Disaster' }), new Date().toISOString(), new Date().toISOString());

			const response = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
			expect(response.status).toBe(200);
			const legacy = (response.body.data.alerts as Alert[]).find((a) => a.id === 'severity-legacy');
			expect(legacy?.severity).toBe('critical');
		});

		test('should derive severity from a severity tag, mapping synonyms and normalizing the tag', async () => {
			const payload = {
				id: 'severity-from-tag',
				tags: { severity: 'Disaster' },
				alertName: 'Severity Tag Test',
			};

			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(payload.id) as AlertRow;
			expect(row.severity).toBe('critical');
			// The stored tag is rewritten to the normalized value so label matchers
			// (mute policies/enrichments) see the same scale as the severity field.
			expect(JSON.parse(row.tags).severity).toBe('critical');
		});

		test('should expose severity on the alerts list API', async () => {
			const response = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);

			expect(response.status).toBe(200);
			const alerts = response.body.data.alerts as Alert[];
			expect(alerts.length).toBeGreaterThan(0);
			// Every alert carries a normalized severity, including legacy seeded rows without one.
			for (const alert of alerts) {
				expect(['critical', 'warning', 'info']).toContain(alert.severity);
			}
		});

		test('should return 400 for invalid payload (missing required fields)', async () => {
			const payload = {
				// Missing id, startsAt, etc.
				status: 'active',
			};

			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(400);
			expect(response.body.error).toBeDefined();
		});

		test('should return 400 for invalid URL fields', async () => {
			const payload = {
				id: 'bad-url-alert',
				status: 'active',
				tags: { tag: 'bad' },
				startsAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				alertUrl: 'not-a-url',
				alertName: 'Bad URL Test',
				createdAt: new Date().toISOString(),
			};

			const response = await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(400);
			expect(response.body.error).toBeDefined();
		});

		test('should return 401 when no auth token is provided', async () => {
			const payload = {
				id: 'unauthorized-alert',
				status: 'active',
				tags: { tag: 'security' },
				startsAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
				alertUrl: 'https://example.com/a',
				alertName: 'Unauthorized Alert',
				createdAt: new Date().toISOString(),
			};

			const response = await app.post('/api/v1/alerts/custom').send(payload);

			expect(response.status).toBe(401);
			expect(response.body.success).toBe(false);
		});
	});

	describe('is_read on re-arrival (re-bold whenever an alert fires again)', () => {
		const basePayload = {
			id: 'reread-1',
			tags: { service: 'api', team: 'platform' },
			alertName: 'Re-read Test Alert',
			summary: 'p99 latency above 800ms',
			severity: 'critical',
		};

		const postAlert = (overrides: Record<string, unknown> = {}) =>
			app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ ...basePayload, updatedAt: new Date().toISOString(), ...overrides });

		const isRead = () =>
			(db.prepare('SELECT is_read FROM alerts WHERE id = ?').get(basePayload.id) as { is_read: number }).is_read;

		const markRead = async () => {
			const response = await app
				.patch(`/api/v1/alerts/${basePayload.id}/read`)
				.set('Authorization', `Bearer ${jwtToken}`);
			expect(response.status).toBe(200);
			expect(isRead()).toBe(1);
		};

		test('a new alert starts unread', async () => {
			expect((await postAlert()).status).toBe(200);
			expect(isRead()).toBe(0);
		});

		test('a repeat arrival with identical content flips a read alert back to unread', async () => {
			await postAlert();
			await markRead();

			expect((await postAlert()).status).toBe(200);
			expect(isRead()).toBe(0);
		});

		test('an arrival with updated content flips a read alert back to unread', async () => {
			await postAlert();
			await markRead();

			expect((await postAlert({ summary: 'p99 latency above 1600ms (escalating)' })).status).toBe(200);
			expect(isRead()).toBe(0);
		});

		test('marking read after a re-arrival clears the unread state again', async () => {
			await postAlert();
			await markRead();
			await postAlert();
			expect(isRead()).toBe(0);

			await markRead();
			expect(isRead()).toBe(1);
		});
	});

	describe('OR matcher groups and match-all', () => {
		test('a mute policy with OR groups mutes alerts matching ANY group', async () => {
			await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id: 'or-mute-a', tags: { env: 'prod' }, alertName: 'OR Mute A' });
			await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id: 'or-mute-b', tags: { team: 'db' }, alertName: 'OR Mute B' });
			await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id: 'or-mute-c', tags: { env: 'dev' }, alertName: 'OR Mute C' });

			const created = await app
				.post('/api/v1/mute-policies')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					name: 'or groups policy',
					labelMatcherGroups: [[{ key: 'env', value: 'prod' }], [{ key: 'team', value: 'db' }]],
				});
			expect(created.status).toBe(201);
			expect(created.body.data.labelMatcherGroups).toEqual([
				[{ key: 'env', value: 'prod' }],
				[{ key: 'team', value: 'db' }],
			]);

			const list = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
			const byId = Object.fromEntries(list.body.data.alerts.map((a: { id: string }) => [a.id, a]));
			expect(byId['or-mute-a'].isMuted).toBe(true);
			expect(byId['or-mute-b'].isMuted).toBe(true);
			expect(byId['or-mute-c'].isMuted).toBeUndefined();

			await app
				.delete(`/api/v1/mute-policies/${created.body.data.id}`)
				.set('Authorization', `Bearer ${jwtToken}`);
		});

		test("a 'contains' matcher matches by case-insensitive substring", async () => {
			await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id: 'contains-a', tags: { service: 'CPU-worker-3' }, alertName: 'Contains A' });
			await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id: 'contains-b', tags: { service: 'db-primary' }, alertName: 'Contains B' });

			const created = await app
				.post('/api/v1/mute-policies')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					name: 'contains policy',
					labelMatcherGroups: [[{ key: 'service', value: 'cpu', op: 'contains' }]],
				});
			expect(created.status).toBe(201);

			const list = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
			const byId = Object.fromEntries(list.body.data.alerts.map((a: { id: string }) => [a.id, a]));
			expect(byId['contains-a'].isMuted).toBe(true);
			expect(byId['contains-b'].isMuted).toBeUndefined();

			await app
				.delete(`/api/v1/mute-policies/${created.body.data.id}`)
				.set('Authorization', `Bearer ${jwtToken}`);
		});

		test('enrichment updates preserve labelMatcherGroups and matchAll', async () => {
			const created = await app
				.post('/api/v1/enrichments')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					name: 'update keeps groups',
					labelMatcherGroups: [[{ key: 'a', value: '1' }], [{ key: 'b', value: '2' }]],
					addFields: [{ key: 'x', value: 'y' }],
				});
			expect(created.status).toBe(201);

			const updated = await app
				.put(`/api/v1/enrichments/${created.body.data.id}`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					labelMatcherGroups: [[{ key: 'c', value: '3', op: 'contains' }]],
					matchAll: false,
				});
			expect(updated.status).toBe(200);
			expect(updated.body.data.labelMatcherGroups).toEqual([[{ key: 'c', value: '3', op: 'contains' }]]);

			await app.delete(`/api/v1/enrichments/${created.body.data.id}`).set('Authorization', `Bearer ${jwtToken}`);
		});

		test('a match-all mute policy needs no criteria and mutes everything', async () => {
			const created = await app
				.post('/api/v1/mute-policies')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ name: 'global mute', matchAll: true });
			expect(created.status).toBe(201);
			expect(created.body.data.matchAll).toBe(true);

			const list = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
			expect(list.body.data.alerts.length).toBeGreaterThan(0);
			for (const alert of list.body.data.alerts) {
				expect(alert.isMuted).toBe(true);
			}

			await app
				.delete(`/api/v1/mute-policies/${created.body.data.id}`)
				.set('Authorization', `Bearer ${jwtToken}`);
		});

		test('a match-all enrichment decorates every alert', async () => {
			const created = await app
				.post('/api/v1/enrichments')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ name: 'global tagger', matchAll: true, addFields: [{ key: 'org', value: 'opsimate' }] });
			expect(created.status).toBe(201);

			const list = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
			for (const alert of list.body.data.alerts) {
				expect(alert.tags.org).toBe('opsimate');
			}

			await app.delete(`/api/v1/enrichments/${created.body.data.id}`).set('Authorization', `Bearer ${jwtToken}`);
		});

		test('a policy with neither criteria nor matchAll is rejected', async () => {
			const response = await app
				.post('/api/v1/mute-policies')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ name: 'no criteria' });
			expect(response.status).toBe(400);
		});
	});

	describe('enrichment links', () => {
		test('a matching rule appends templated links, materializing legacy alertUrl first', async () => {
			await app
				.post('/api/v1/alerts/custom')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id: 'enrich-links-1',
					tags: { host: 'db-7' },
					alertName: 'Enrich Links Test',
					alertUrl: 'https://source.example.com/a1',
				});

			const created = await app
				.post('/api/v1/enrichments')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					name: 'add host dashboard link',
					nameContains: 'Enrich Links',
					addLinks: [
						{
							label: '{{label.host}} dashboard',
							icon: 'grafana',
							url: 'https://grafana.example.com/d/{{label.host}}',
						},
					],
				});
			expect(created.status).toBe(201);

			const list = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
			const alert = list.body.data.alerts.find((a: { id: string }) => a.id === 'enrich-links-1');
			expect(alert.links).toEqual([
				// The alert's own legacy link materializes so the enrichment doesn't hide it.
				{ label: 'Source', icon: 'Custom', url: 'https://source.example.com/a1' },
				{ label: 'db-7 dashboard', icon: 'grafana', url: 'https://grafana.example.com/d/db-7' },
			]);
			expect(alert.appliedEnrichments).toHaveLength(1);

			await app.delete(`/api/v1/enrichments/${created.body.data.id}`).set('Authorization', `Bearer ${jwtToken}`);
		});

		test('a links-only rule is a valid enrichment (no fields, no summary)', async () => {
			const created = await app
				.post('/api/v1/enrichments')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					name: 'links only',
					nameContains: 'whatever',
					addLinks: [{ label: 'Docs', url: 'https://docs.example.com' }],
				});
			expect(created.status).toBe(201);
			expect(created.body.data.addLinks).toEqual([{ label: 'Docs', icon: '', url: 'https://docs.example.com' }]);

			await app.delete(`/api/v1/enrichments/${created.body.data.id}`).set('Authorization', `Bearer ${jwtToken}`);
		});
	});

	describe('POST /api/v1/alerts/custom/grafana links', () => {
		test('surfaces generator/dashboard/panel/runbook URLs as deduped links', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/grafana')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					alerts: [
						{
							fingerprint: 'grafana-links-1',
							status: 'firing',
							labels: { alertname: 'Grafana Links Test' },
							annotations: { summary: 'links test', runbook_url: 'https://runbook.example.com/g' },
							generatorURL: 'https://grafana.example.com/alerting/1',
							// Duplicates generatorURL on purpose — must dedupe.
							dashboardURL: 'https://grafana.example.com/alerting/1',
							panelURL: 'https://grafana.example.com/d/abc?panelId=2',
						},
					],
				});

			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT links, alert_url, runbook_url FROM alerts WHERE id = ?')
				.get('grafana-links-1') as {
				links: string;
				alert_url: string;
				runbook_url: string;
			};
			expect(JSON.parse(row.links)).toEqual([
				{ label: 'View in Grafana', icon: 'grafana', url: 'https://grafana.example.com/alerting/1' },
				{ label: 'Panel', icon: 'grafana', url: 'https://grafana.example.com/d/abc?panelId=2' },
				{ label: 'Runbook', icon: '', url: 'https://runbook.example.com/g' },
			]);
			// Legacy fields stay populated for consumers that still read them.
			expect(row.alert_url).toBe('https://grafana.example.com/alerting/1');
			expect(row.runbook_url).toBe('https://runbook.example.com/g');
		});

		test('omits links entirely when the payload carries no URLs', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/grafana')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					alerts: [
						{
							fingerprint: 'grafana-links-2',
							status: 'firing',
							labels: { alertname: 'Grafana No Links Test' },
						},
					],
				});

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT links FROM alerts WHERE id = ?').get('grafana-links-2') as {
				links: string | null;
			};
			expect(row.links).toBeNull();
		});
	});

	describe('POST /api/v1/alerts/custom/datadog', () => {
		interface DatadogAlertRow {
			alert_name: string;
			status: string;
			tags: string | null;
			starts_at: string;
			updated_at: string;
		}

		interface DatadogTimestampRow {
			starts_at: string;
			updated_at: string;
		}

		test('should create a new Datadog alert successfully with valid payload', async () => {
			const alertId = 'alert-id';
			const alertInstanceId = 'alert-id-instance';
			const date = '1765302826000';
			const lastUpdated = '1765302886000';

			const payload = {
				alert_id: alertId,
				id: alertInstanceId,
				title: '[Triggered] High CPU Usage',
				message: 'CPU usage above 90%',
				alert_status: 'Triggered',
				alert_transition: 'Triggered',
				event_type: 'query_alert_monitor',
				link: 'https://app.datadoghq.com/monitors/123',
				tags: 'service:web,env:prod',
				alert_scope: 'service:web',
				date,
				last_updated: lastUpdated,
				org: {
					id: '123456',
					name: 'Opsimate',
				},
			};

			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data.alertId).toBe(alertInstanceId);

			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(payload.id) as DatadogAlertRow;
			expect(row).toBeDefined();
			expect(row.alert_name).toBe(payload.title);
			expect(row.status).toBe('firing');
			expect(row.starts_at).toBe(new Date(Number(date)).toISOString());
			expect(row.updated_at).toBe(new Date(Number(lastUpdated)).toISOString());

			// Validate tags mapping – primary tag should be derived from alert_scope / tags.
			// The ingestion funnel also mirrors the resolved severity into the tags.
			const parsedTags = row.tags ? (JSON.parse(row.tags) as Record<string, string>) : {};
			expect(parsedTags).toEqual({ service: 'web', env: 'prod', severity: 'warning' });
		});

		// Datadog's docs show $TAGS as "monitor, name:myService, role:computing-node", and end
		// a tag's key at the FIRST colon, so the value may hold more of them.
		test('trims the $TAGS list and keeps the colons inside a tag value', async () => {
			const id = 'datadog-tags-with-colons';
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id,
					title: 'Pod restarted',
					date: '1765302826000',
					tags: 'monitor, image:nginx:1.25, url:https://example.com:8443/health, severity:critical',
				});

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as DatadogAlertRow;
			expect(JSON.parse(row.tags ?? '{}')).toEqual({
				image: 'nginx:1.25',
				url: 'https://example.com:8443/health',
				severity: 'critical',
			});
		});

		test('keeps a tag whose key is __proto__', async () => {
			const id = 'datadog-proto-tag';
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id, title: 'Pod restarted', date: '1765302826000', tags: '__proto__:prod' });

			expect(response.status).toBe(200);
			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as DatadogAlertRow;
			expect(row.tags).toContain('"__proto__":"prod"');
		});

		test('accepts ISO date and last_updated timestamps', async () => {
			const date = '2026-09-12T00:00:00.000Z';
			const lastUpdated = '2026-09-12T00:05:00.000Z';
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id: 'datadog-iso-timestamps', title: 'ISO timestamps', date, last_updated: lastUpdated });

			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT starts_at, updated_at FROM alerts WHERE id = ?')
				.get('datadog-iso-timestamps') as DatadogTimestampRow;
			expect(row).toEqual({ starts_at: date, updated_at: lastUpdated });
		});

		test('preserves decimal epoch timestamps with Date time-clipping', async () => {
			const date = '1765302826000.9';
			const lastUpdated = '1765302886000.1';
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id: 'datadog-decimal-timestamps',
					title: 'Decimal timestamps',
					date,
					last_updated: lastUpdated,
				});

			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT starts_at, updated_at FROM alerts WHERE id = ?')
				.get('datadog-decimal-timestamps') as DatadogTimestampRow;
			expect(row).toEqual({
				starts_at: new Date(Number(date)).toISOString(),
				updated_at: new Date(Number(lastUpdated)).toISOString(),
			});
		});

		test.each([
			{ name: 'ISO', date: '2026-09-12T00:00:00.000Z', expected: '2026-09-12T00:00:00.000Z' },
			{ name: 'numeric-string epoch', date: '1765302826000', expected: new Date(1765302826000).toISOString() },
		])('uses date for both timestamps when last_updated is missing ($name)', async ({ name, date, expected }) => {
			const id = `datadog-no-last-updated-${name}`;
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id, title: 'No last updated', date });

			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT starts_at, updated_at FROM alerts WHERE id = ?')
				.get(id) as DatadogTimestampRow;
			expect(row).toEqual({ starts_at: expected, updated_at: expected });
		});

		test('falls back to current time for invalid timestamps instead of returning 500', async () => {
			const before = Date.now();
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id: 'datadog-invalid-timestamps',
					title: 'Invalid timestamps',
					date: 'not-a-date',
					last_updated: 'also-not-a-date',
				});
			const after = Date.now();

			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT starts_at, updated_at FROM alerts WHERE id = ?')
				.get('datadog-invalid-timestamps') as DatadogTimestampRow;
			for (const timestamp of [row.starts_at, row.updated_at]) {
				const parsed = Date.parse(timestamp);
				expect(Number.isNaN(parsed)).toBe(false);
				expect(parsed).toBeGreaterThanOrEqual(before);
				expect(parsed).toBeLessThanOrEqual(after);
			}
		});

		test('falls back to current time for empty and whitespace-only timestamps', async () => {
			const before = Date.now();
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					id: 'datadog-blank-timestamps',
					title: 'Blank timestamps',
					date: '',
					last_updated: ' \t ',
				});
			const after = Date.now();

			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT starts_at, updated_at FROM alerts WHERE id = ?')
				.get('datadog-blank-timestamps') as DatadogTimestampRow;
			for (const timestamp of [row.starts_at, row.updated_at]) {
				const parsed = Date.parse(timestamp);
				expect(Number.isNaN(parsed)).toBe(false);
				expect(parsed).toBeGreaterThanOrEqual(before);
				expect(parsed).toBeLessThanOrEqual(after);
			}
		});

		test.each([
			{ name: 'zero', value: '0' },
			{ name: 'padded zero', value: ' 0 ' },
			{ name: 'decimal zero', value: '0.0' },
		])('preserves $name timestamps as Unix epoch zero', async ({ name, value }) => {
			const id = `datadog-${name.replaceAll(' ', '-')}-timestamp`;
			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ id, title: 'Zero timestamp', date: value, last_updated: value });

			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT starts_at, updated_at FROM alerts WHERE id = ?')
				.get(id) as DatadogTimestampRow;
			expect(row).toEqual({
				starts_at: '1970-01-01T00:00:00.000Z',
				updated_at: '1970-01-01T00:00:00.000Z',
			});
		});

		test('should resolve an existing Datadog alert when alert_transition is recovered', async () => {
			const now = '1765302826000';
			const alertId = 'datadog-alert-resolve';
			const alertInstanceId = 'datadog-alert-resolve-1';

			const firingPayload = {
				id: alertInstanceId,
				alert_id: alertId,
				title: '[Triggered] Test Alert',
				message: 'Initial firing event',
				alert_status: 'Triggered',
				alert_transition: 'Triggered',
				event_type: 'query_alert_monitor',
				link: 'https://app.datadoghq.com/monitors/456',
				tags: 'service:test,env:dev',
				alert_scope: 'service:test',
				date: now,
				last_updated: now,
				org: {
					id: '123456',
					name: 'Opsimate',
				},
			};

			// First create the active alert
			const createResponse = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(firingPayload);

			expect(createResponse.status).toBe(200);
			expect(createResponse.body.success).toBe(true);

			const activeRow = db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertInstanceId);
			expect(activeRow).toBeDefined();

			// Now send a recovered event for the same alert (only alert_transition matters)
			const recoveredPayload = {
				...firingPayload,
				alert_transition: 'Recovered',
				message: 'Alert has recovered',
			};

			const recoveredResponse = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(recoveredPayload);

			expect(recoveredResponse.status).toBe(200);
			expect(recoveredResponse.body.success).toBe(true);
			expect(recoveredResponse.body.data.alertId).toBe(alertInstanceId);

			const rowAfter = db.prepare('SELECT * FROM alerts WHERE id = ?').get(alertInstanceId);
			expect(rowAfter).toBeUndefined();

			const resolvedRow = db
				.prepare('SELECT * FROM alerts_resolved WHERE id = ?')
				.get(alertInstanceId) as ResolvedAlertRow;
			expect(resolvedRow).toBeDefined();
			expect(resolvedRow.id).toBe(alertInstanceId);
		});

		test('should return 400 for invalid Datadog payload', async () => {
			const payload = {
				// Missing title
				alert_id: 'bad-datadog-alert',
			};

			const response = await app
				.post('/api/v1/alerts/custom/datadog')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(400);
			expect(response.body.error).toBeDefined();
		});

		test('should return 401 when no auth token is provided', async () => {
			const payload = {
				alert_id: 'unauthorized-datadog-alert',
				title: 'Unauthorized Datadog Alert',
				alert_status: 'Triggered',
			};

			const response = await app.post('/api/v1/alerts/custom/datadog').send(payload);

			expect(response.status).toBe(401);
			expect(response.body.success).toBe(false);
		});
	});

	describe('POST /api/v1/alerts/custom/uptimekuma', () => {
		const baseHeartbeat = {
			monitorID: 4,
			status: 0,
			time: new Date().toISOString(),
			msg: 'connect ECONNREFUSED',
			important: true,
			retries: 1,
			timezone: 'Asia/Jerusalem',
			timezoneOffset: '+02:00',
			localDateTime: '2025-11-29 17:20:31',
		};

		const baseMonitor = {
			id: 4,
			name: 'Test Monitor',
			description: null,
			path: ['Test Monitor'],
			pathName: 'Test Monitor',
			parent: null,
			childrenIDs: [],
			url: 'http://localhost:9999/health',
			method: 'GET',
			hostname: null,
			port: null,
			maxretries: 0,
			weight: 2000,
			active: true,
			forceInactive: false,
			type: 'http',
			timeout: 30,
			interval: 60,
			retryInterval: 60,
			resendInterval: 0,
			keyword: null,
			invertKeyword: false,
			expiryNotification: false,
			ignoreTls: false,
			upsideDown: false,
			packetSize: 56,
			maxredirects: 10,
			accepted_statuscodes: ['200-299'],
			dns_resolve_type: 'A',
			dns_resolve_server: '1.1.1.1',
			dns_last_result: null,
			docker_container: '',
			docker_host: null,
			proxyId: null,
			notificationIDList: { '2': true },
			tags: [],
			maintenance: false,
			mqttTopic: '',
			mqttSuccessMessage: '',
			mqttCheckType: 'keyword',
			databaseQuery: null,
			authMethod: null,
			grpcUrl: null,
			grpcProtobuf: null,
			grpcMethod: null,
			grpcServiceName: null,
			grpcEnableTls: false,
			radiusCalledStationId: null,
			radiusCallingStationId: null,
			game: null,
			gamedigGivenPortOnly: true,
			httpBodyEncoding: 'json',
			jsonPath: '$',
			expectedValue: null,
			kafkaProducerTopic: null,
			kafkaProducerBrokers: [],
			kafkaProducerSsl: false,
			kafkaProducerAllowAutoTopicCreation: false,
			kafkaProducerMessage: null,
			screenshot: null,
			cacheBust: false,
			remote_browser: null,
			snmpOid: null,
			jsonPathOperator: '==',
			snmpVersion: '2c',
			smtpSecurity: null,
			rabbitmqNodes: [],
			conditions: [],
			ipFamily: null,
			ping_numeric: true,
			ping_count: 3,
			ping_per_request_timeout: 2,
			includeSensitiveData: false,
		};

		// ---------------------------
		// TEST 1: Should create alert
		// ---------------------------
		test('should create an alert on DOWN status', async () => {
			const payload = {
				heartbeat: { ...baseHeartbeat, status: 0 },
				monitor: baseMonitor,
				msg: '[DOWN] ECONNREFUSED',
			};

			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data.alertId).toBe('UPTIMEKUMA_4');

			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get('UPTIMEKUMA_4') as AlertRow;
			expect(row).toBeDefined();
			expect(row.alert_name).toBe(baseMonitor.pathName);
			expect(row.status).toBe('firing');
		});

		// --------------------------------------------------------
		// TEST 2: Should resolve an existing alert on UP (status 1)
		// --------------------------------------------------------
		test('should resolve alert on UP status', async () => {
			// First create alert
			db.prepare(
				`
                    INSERT INTO alerts (id, type, status, tags, starts_at, updated_at, alert_url, alert_name)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                `
			).run(
				'UPTIMEKUMA_4',
				'UptimeKuma',
				'active',
				JSON.stringify({ tag: 'Test Monitor' }),
				new Date().toISOString(),
				new Date().toISOString(),
				baseMonitor.url,
				baseMonitor.name
			);

			const payload = {
				heartbeat: { ...baseHeartbeat, status: 1 },
				monitor: baseMonitor,
				msg: '[UP] recovered',
			};

			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.data.alertId).toBe('UPTIMEKUMA_4');

			const resolvedAlert = db.prepare('SELECT * FROM alerts_resolved WHERE id = ?').get('UPTIMEKUMA_4');
			expect(resolvedAlert).toBeDefined();

			const active = db.prepare('SELECT * FROM alerts WHERE id = ?').get('UPTIMEKUMA_4');
			expect(active).toBeUndefined();
		});

		// ----------------------------------
		// TEST 3: Missing fields = 400 error
		// ----------------------------------
		test('should return 400 for invalid payload (missing heartbeat)', async () => {
			const payload = {
				monitor: baseMonitor,
				msg: 'no heartbeat',
			};

			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(400);
		});

		// Real Uptime Kuma heartbeats carry status as a NUMBER (0/1/2). A schema written
		// with z.enum silently matched nothing and 400'd every genuine alert — this pins
		// that a realistic payload is accepted, and that a bad time is a 400, not a 500.
		test('accepts a realistic payload with a numeric status and a minimal monitor', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({
					heartbeat: { ...baseHeartbeat, status: 2 },
					// Only what the handler reads; Kuma's other 40 fields vary by monitor type.
					monitor: { id: 77, name: 'Minimal', pathName: 'Minimal', tags: [] },
					msg: '[Minimal] [🟡 Pending] retrying',
				});
			expect(response.status).toBe(200);
			expect(response.body.data.alertId).toBe('UPTIMEKUMA_77');
		});

		test('returns 400 (not 500) for an unparseable heartbeat.time', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ heartbeat: { ...baseHeartbeat, time: 'not-a-date' }, monitor: baseMonitor, msg: 'x' });
			expect(response.status).toBe(400);
			expect(response.body.error).toBe('Validation error');
		});

		// Grounded in Uptime Kuma's source: the Test button calls
		// Notification.send(notification, msg) with monitorJSON/heartbeatJSON at their
		// null defaults, so the real test body is { heartbeat: null, monitor: null, msg }.
		// A presence check ("key in body") would 400 it and break every integration setup.
		test('the REAL Uptime Kuma Test payload (both fields null) creates a test alert', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ heartbeat: null, monitor: null, msg: 'My Webhook Testing' });
			expect(response.status).toBe(200);
			expect(response.body).toEqual({ success: true, data: null });
		});

		test('one real field with the other null/missing is a 400, not a phantom test alert', async () => {
			const count = () =>
				(db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE alert_name = 'Test Alert'").get() as { c: number })
					.c;
			const before = count();
			for (const payload of [
				{ heartbeat: null, monitor: baseMonitor, msg: 'x' },
				{ heartbeat: baseHeartbeat, monitor: null, msg: 'x' },
				{ heartbeat: baseHeartbeat, msg: 'x' },
			]) {
				const response = await app
					.post('/api/v1/alerts/custom/uptimekuma')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send(payload);
				expect(response.status, JSON.stringify(payload)).toBe(400);
			}
			expect(count()).toBe(before);
		});

		// Uptime Kuma's cert-expiry and domain-expiry notices use the very same
		// Notification.send(config, msg) call as the Test button (model/monitor.js and
		// model/domain_expiry.js), so they also arrive with heartbeat and monitor null.
		// Only the message tells them apart; they must become real alerts, not Test Alerts.
		test('a certificate-expiry notice becomes a firing alert with a stable id', async () => {
			const send = (days: number) =>
				app
					.post('/api/v1/alerts/custom/uptimekuma')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send({
						heartbeat: null,
						monitor: null,
						msg: `[Shop][https://shop.example.com] valid certificate shop.example.com will expire in ${days} days`,
					});
			const first = await send(21);
			expect(first.status).toBe(200);
			const alertId = first.body.data.alertId as string;
			expect(alertId).toMatch(/^UPTIMEKUMA_CERT_[0-9a-f]{12}$/);

			const second = await send(7);
			expect(second.body.data.alertId).toBe(alertId);

			const row = db
				.prepare('SELECT type, status, alert_name, summary, alert_url, tags FROM alerts WHERE id = ?')
				.get(alertId) as AlertRow;
			expect(row.type).toBe('UptimeKuma');
			expect(row.status).toBe('firing');
			expect(row.alert_name).toBe('Shop: TLS certificate expires in 7 days');
			expect(row.summary).toBe(
				'[Shop][https://shop.example.com] valid certificate shop.example.com will expire in 7 days'
			);
			expect(row.alert_url).toBe('https://shop.example.com');
			expect(JSON.parse(row.tags)).toMatchObject({
				notice: 'certificate',
				monitor: 'Shop',
				certificate: 'shop.example.com',
				certificate_type: 'valid',
			});
			expect(
				(
					db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE alert_name LIKE '%TLS certificate%'").get() as {
						c: number;
					}
				).c
			).toBe(1);
		});

		test('a domain-expiry notice becomes a firing alert', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ heartbeat: null, monitor: null, msg: 'Domain name example.org will expire in 30 days' });
			expect(response.status).toBe(200);
			const row = db
				.prepare('SELECT alert_name, summary, tags FROM alerts WHERE id = ?')
				.get(response.body.data.alertId) as AlertRow;
			expect(row.alert_name).toBe('Domain example.org expires in 30 days');
			expect(row.summary).toBe('Domain name example.org will expire in 30 days');
			expect(JSON.parse(row.tags)).toMatchObject({ notice: 'domain', domain: 'example.org' });
		});

		test('the Test button message is still a Test Alert, and an unknown message is a generic notice', async () => {
			const testAlerts = () =>
				(db.prepare("SELECT COUNT(*) AS c FROM alerts WHERE alert_name = 'Test Alert'").get() as { c: number })
					.c;
			const before = testAlerts();
			const test = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ heartbeat: null, monitor: null, msg: 'OpsiMate prod Testing' });
			expect(test.body).toEqual({ success: true, data: null });
			expect(testAlerts()).toBe(before + 1);

			const other = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ heartbeat: null, monitor: null, msg: 'Something unexpected from Uptime Kuma' });
			expect(other.status).toBe(200);
			expect(other.body.data.alertId).toMatch(/^UPTIMEKUMA_NOTICE_[0-9a-f]{12}$/);
			const row = db
				.prepare('SELECT alert_name, tags FROM alerts WHERE id = ?')
				.get(other.body.data.alertId) as AlertRow;
			expect(row.alert_name).toBe('Something unexpected from Uptime Kuma');
			expect(JSON.parse(row.tags)).toMatchObject({ notice: 'other' });
			expect(testAlerts()).toBe(before + 1);
		});

		test('should create a test alert for an empty request body', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/uptimekuma')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send();

			expect(response.status).toBe(200);
			expect(response.body).toEqual({ success: true, data: null });

			const row = db
				.prepare("SELECT type, status, alert_name, summary FROM alerts WHERE alert_name = 'Test Alert'")
				.get();
			expect(row).toEqual({
				type: 'UptimeKuma',
				status: 'firing',
				alert_name: 'Test Alert',
				summary: 'Test Alert by UptimeKuma was created successfully',
			});
		});

		// ----------------------------------------
		// TEST 4: Unauthorized = 401 without token
		// ----------------------------------------
		test('should return 401 when no auth token is provided', async () => {
			const payload = {
				heartbeat: baseHeartbeat,
				monitor: baseMonitor,
				msg: 'unauthorized test',
			};

			const response = await app.post('/api/v1/alerts/custom/uptimekuma').send(payload);

			expect(response.status).toBe(401);
			expect(response.body.success).toBe(false);
		});
	});

	describe('POST /api/v1/alerts/custom/gcp', () => {
		test('should create a new GCP alert successfully with valid payload', async () => {
			const payload = {
				incident: {
					incident_id: 'gcp-alert-1',
					state: 'open',
					resource_name: 'compute-instance',
					started_at: new Date().toISOString(),
					url: 'https://console.cloud.google.com/alerting/incidents/1',
					policy_name: 'High CPU Usage',
					summary: 'CPU > 90%',
					documentation: { content: 'https://runbook.com/cpu' },
				},
			};

			const response = await app
				.post('/api/v1/alerts/custom/gcp')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data.alertId).toBe(payload.incident.incident_id);

			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(payload.incident.incident_id) as AlertRow;
			expect(row).toBeDefined();
			expect(row.alert_name).toBe(payload.incident.policy_name);
			expect(row.status).toBe('firing');
		});

		test('should update an existing GCP alert when incident already exists', async () => {
			const existingId = testAlerts[0].id;

			const payload = {
				incident: {
					incident_id: existingId,
					state: 'incident_updated',
					resource_name: 'updated-resource',
					started_at: new Date().toISOString(),
					url: 'https://console.cloud.google.com/alerting/incidents/updated',
					policy_name: 'Updated Policy',
					summary: 'Updated summary',
					documentation: { content: 'https://runbook.com/updated' },
				},
			};

			const response = await app
				.post('/api/v1/alerts/custom/gcp')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);

			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(existingId) as AlertRow;
			expect(row).toBeDefined();
			expect(row.alert_name).toBe(payload.incident.policy_name);
			expect(row.status).toBe('firing');
		});

		test('should delete an alert when GCP incident state is closed', async () => {
			const existingId = testAlerts[0].id;

			const payload = {
				incident: {
					incident_id: existingId,
					state: 'closed',
					resource_name: 'system',
					started_at: new Date().toISOString(),
					url: '',
					policy_name: '',
					summary: '',
				},
			};

			const response = await app
				.post('/api/v1/alerts/custom/gcp')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);

			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(existingId);
			expect(row).toBeUndefined();

			const resolvedRow = db
				.prepare('SELECT * FROM alerts_resolved WHERE id = ?')
				.get(existingId) as ResolvedAlertRow;

			expect(resolvedRow).toBeDefined();
			expect(resolvedRow.id).toBe(existingId);
		});

		test('should return 400 for missing incident field', async () => {
			const response = await app
				.post('/api/v1/alerts/custom/gcp')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ notIncident: true });

			expect(response.status).toBe(400);
			expect(response.body.error).toBe('Missing incident in payload');
		});

		test('should return 401 when no auth token is provided', async () => {
			const payload = {
				incident: {
					incident_id: 'unauthorized-gcp-alert',
					state: 'open',
				},
			};

			const response = await app.post('/api/v1/alerts/custom/gcp').send(payload);

			expect(response.status).toBe(401);
			expect(response.body.success).toBe(false);
		});

		test('should create a GCP alert successfully with complex payload', async () => {
			const payload = {
				incident: {
					condition: {
						conditionThreshold: {
							aggregations: [
								{
									alignmentPeriod: '300s',
									perSeriesAligner: 'ALIGN_RATE',
								},
							],
							comparison: 'COMPARISON_GT',
							duration: '0s',
							filter: 'resource.type = "gce_instance" AND metric.type = "compute.googleapis.com/instance/cpu/usage_time"',
							trigger: { count: 1 },
						},
						displayName: 'idans123123',
						name: 'projects/opsimate/alertPolicies/4182657834417840826/conditions/4182657834417841543',
					},
					condition_name: 'idans123123',
					documentation: {
						content: 'its a very cool test',
						mime_type: 'text/markdown',
						subject: '[ALERT - No severity] idans123123 on opsimate opsimate-server',
					},
					ended_at: null,
					incident_id: '0.nzm8u2jxkaq5',
					metadata: {
						system_labels: {},
						user_labels: {},
					},
					metric: {
						displayName: 'CPU usage',
						labels: { instance_name: 'opsimate-server' },
						type: 'compute.googleapis.com/instance/cpu/usage_time',
					},
					observed_value: '0.250',
					policy_name: 'mytestforgcp',
					resource: {
						labels: {
							instance_id: '5882678762632851126',
							project_id: 'opsimate',
							zone: 'us-central1-c',
						},
						type: 'gce_instance',
					},
					resource_display_name: 'opsimate-server',
					resource_id: '',
					resource_name: 'opsimate opsimate-server',
					resource_type_display_name: 'VM Instance',
					scoping_project_id: 'opsimate',
					scoping_project_number: 39358210889,
					severity: 'No severity',
					started_at: 1763324240,
					state: 'open',
					summary:
						'CPU usage for opsimate opsimate-server with metric labels {instance_name=opsimate-server} is above the threshold of 0.000 with a value of 0.250.',
					threshold_value: '0',
					url: 'https://console.cloud.google.com/monitoring/alerting/alerts/0.nzm8u2jxkaq5?channelType=webhook&project=opsimate',
				},
				version: '1.2',
			};

			const response = await app
				.post('/api/v1/alerts/custom/gcp')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send(payload);

			expect(response.status).toBe(200);
			expect(response.body.success).toBe(true);
			expect(response.body.data.alertId).toBe('0.nzm8u2jxkaq5');

			// Validate DB
			const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get('0.nzm8u2jxkaq5') as AlertRow;
			expect(row).toBeDefined();
			expect(row.alert_name).toBe('mytestforgcp');
			expect(row.summary).toContain('CPU usage for opsimate');
			expect(row.status).toBe('firing');

			// ISO 8601 regex: 2025-11-17T18:03:39.352Z
			const isoRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

			expect(typeof row.starts_at).toBe('string');
			expect(row.starts_at).toMatch(isoRegex);

			expect(typeof row.updated_at).toBe('string');
			expect(row.updated_at).toMatch(isoRegex);
		});
	});

	describe('Resolved Alerts API', () => {
		describe('GET /api/v1/alerts/resolved', () => {
			test('should fetch all resolved alerts successfully', async () => {
				const response = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);

				expect(response.status).toBe(200);
				expect(response.body.success).toBe(true);
				expect(Array.isArray(response.body.data.alerts)).toBe(true);
				expect(response.body.data.alerts.length).toBe(1);

				const alert = response.body.data.alerts[0];
				expect(alert.id).toBe(testResolvedAlerts[0].id);
				expect(alert.alertName).toBe(testResolvedAlerts[0].alertName);
			});

			test('should return empty array when no resolved alerts exist', async () => {
				db.exec('DELETE FROM alerts_resolved');

				const response = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);

				expect(response.status).toBe(200);
				expect(response.body.success).toBe(true);
				expect(response.body.data.alerts).toHaveLength(0);
			});

			test('should return 401 when no auth token is provided', async () => {
				const response = await app.get('/api/v1/alerts/resolved');

				expect(response.status).toBe(401);
				expect(response.body.success).toBe(false);
			});
		});

		// An alert's enrichment describes it — the added tags, links, summary and severity
		// shouldn't vanish the moment it resolves. Actions matter here too: an action whose
		// filter matches an enrichment-added tag has to keep matching on the Resolved view,
		// and its payload templates from these same values.
		describe('enrichment on resolved alerts', () => {
			test('a resolved alert carries the same enrichment an active one gets', async () => {
				await app
					.post('/api/v1/alerts/custom')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send({
						id: 'resolved-enrich-1',
						tags: { host: 'db-9' },
						alertName: 'Resolved Enrichment Test',
					});

				const created = await app
					.post('/api/v1/enrichments')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send({
						name: 'tag and link resolved alerts',
						nameContains: 'Resolved Enrichment',
						addFields: [{ key: 'team', value: 'platform-{{label.host}}' }],
						addLinks: [{ label: 'Runbook', icon: 'grafana', url: 'https://rb.example.com/{{label.host}}' }],
					});
				expect(created.status).toBe(201);

				const active = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
				const activeAlert = active.body.data.alerts.find((a: { id: string }) => a.id === 'resolved-enrich-1');
				expect(activeAlert.tags.team).toBe('platform-db-9');

				// Resolve it, then read it back off the resolved listing.
				const resolved = await app
					.delete('/api/v1/alerts/resolved-enrich-1')
					.set('Authorization', `Bearer ${jwtToken}`);
				expect(resolved.status).toBe(200);

				const list = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);
				const alert = list.body.data.alerts.find((a: { id: string }) => a.id === 'resolved-enrich-1');
				expect(alert).toBeDefined();
				expect(alert.tags.team).toBe('platform-db-9');
				expect(alert.links).toEqual([
					{ label: 'Runbook', icon: 'grafana', url: 'https://rb.example.com/db-9' },
				]);
				expect(alert.appliedEnrichments).toHaveLength(1);

				await app
					.delete(`/api/v1/enrichments/${created.body.data.id}`)
					.set('Authorization', `Bearer ${jwtToken}`);
				await app
					.delete('/api/v1/alerts/resolved/resolved-enrich-1')
					.set('Authorization', `Bearer ${jwtToken}`);
			});

			test('a mute policy does not mark a resolved alert muted', async () => {
				await app
					.post('/api/v1/alerts/custom')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send({ id: 'resolved-mute-1', tags: {}, alertName: 'Resolved Mute Test' });

				const policy = await app
					.post('/api/v1/mute-policies')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send({ name: 'mute resolved test', nameContains: 'Resolved Mute', matchAll: false });
				expect(policy.status).toBe(201);

				await app.delete('/api/v1/alerts/resolved-mute-1').set('Authorization', `Bearer ${jwtToken}`);

				const list = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);
				const alert = list.body.data.alerts.find((a: { id: string }) => a.id === 'resolved-mute-1');
				expect(alert).toBeDefined();
				// Muting suppresses a FIRING alert; it carries no meaning once resolved.
				expect(alert.isMuted).toBeFalsy();

				await app
					.delete(`/api/v1/mute-policies/${policy.body.data.id}`)
					.set('Authorization', `Bearer ${jwtToken}`);
				await app.delete('/api/v1/alerts/resolved/resolved-mute-1').set('Authorization', `Bearer ${jwtToken}`);
			});
		});

		describe('Active to Resolved transition', () => {
			test('should resolve alert with resolved status when deleted', async () => {
				// Create a new alert
				const newAlertPayload = {
					id: 'alert-to-delete',
					status: 'active',
					tags: { tag: 'testing' },
					startsAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
					alertUrl: 'https://example.com/delete-test',
					alertName: 'Alert to Delete',
					summary: 'This alert will be deleted',
					runbookUrl: 'https://runbook.com/delete',
					createdAt: new Date().toISOString(),
				};

				const createResponse = await app
					.post('/api/v1/alerts/custom')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send(newAlertPayload);

				expect(createResponse.status).toBe(200);
				expect(createResponse.body.success).toBe(true);

				// Verify alert exists in active alerts table
				const activeRow = db.prepare('SELECT * FROM alerts WHERE id = ?').get(newAlertPayload.id);
				expect(activeRow).toBeDefined();

				// Delete the alert (this should resolve it)
				const deleteResponse = await app
					.delete(`/api/v1/alerts/${newAlertPayload.id}`)
					.set('Authorization', `Bearer ${jwtToken}`);

				expect(deleteResponse.status).toBe(200);
				expect(deleteResponse.body.success).toBe(true);

				// Verify alert is removed from active alerts table
				const activeRowAfterDelete = db.prepare('SELECT * FROM alerts WHERE id = ?').get(newAlertPayload.id);
				expect(activeRowAfterDelete).toBeUndefined();

				// Verify alert is in resolved alerts table with resolved status
				const resolvedRow = db
					.prepare('SELECT * FROM alerts_resolved WHERE id = ?')
					.get(newAlertPayload.id) as ResolvedAlertRow;
				expect(resolvedRow).toBeDefined();
				expect(resolvedRow.id).toBe(newAlertPayload.id);
				expect(resolvedRow.status).toBe('resolved');
				expect(resolvedRow.alert_name).toBe(newAlertPayload.alertName);
				expect(resolvedRow.archived_at).toBeDefined();
			});

			test('should drop the resolved copy when a resolved alert fires again', async () => {
				const alertPayload = {
					id: 'alert-refire',
					status: 'active',
					tags: { tag: 'testing' },
					startsAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
					alertUrl: 'https://example.com/refire-test',
					alertName: 'Alert that fires again',
					summary: 'Resolved manually, then reported firing by the source',
					runbookUrl: 'https://runbook.com/refire',
				};

				// Fire, then resolve manually (delete moves it to the resolved table)
				const createResponse = await app
					.post('/api/v1/alerts/custom')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send(alertPayload);
				expect(createResponse.status).toBe(200);

				const deleteResponse = await app
					.delete(`/api/v1/alerts/${alertPayload.id}`)
					.set('Authorization', `Bearer ${jwtToken}`);
				expect(deleteResponse.status).toBe(200);
				expect(db.prepare('SELECT 1 FROM alerts_resolved WHERE id = ?').get(alertPayload.id)).toBeDefined();

				// The same alert fires again: it must exist as active ONLY — a lingering
				// resolved copy showed the alert twice in the UI (firing + resolved).
				const refireResponse = await app
					.post('/api/v1/alerts/custom')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send(alertPayload);
				expect(refireResponse.status).toBe(200);

				expect(db.prepare('SELECT 1 FROM alerts WHERE id = ?').get(alertPayload.id)).toBeDefined();
				expect(db.prepare('SELECT 1 FROM alerts_resolved WHERE id = ?').get(alertPayload.id)).toBeUndefined();
			});
		});

		describe('DELETE /api/v1/alerts/resolved/:id', () => {
			test('should delete a resolved alert successfully', async () => {
				const response = await app
					.delete(`/api/v1/alerts/resolved/${testResolvedAlerts[0].id}`)
					.set('Authorization', `Bearer ${jwtToken}`);

				expect(response.status).toBe(200);
				expect(response.body.success).toBe(true);

				const row = db.prepare('SELECT * FROM alerts_resolved WHERE id = ?').get(testResolvedAlerts[0].id);

				expect(row).toBeUndefined();
			});

			test('should return 401 when no auth token is provided', async () => {
				const response = await app.delete('/api/v1/alerts/resolved/some-id');

				expect(response.status).toBe(401);
				expect(response.body.success).toBe(false);
			});

			test('should return 403 when an editor tries to delete a resolved alert', async () => {
				const email = 'editor-alert-delete@test.com';
				const password = 'password123';

				await app.post('/api/v1/users').set('Authorization', `Bearer ${jwtToken}`).send({
					email,
					fullName: 'Editor User',
					password,
					role: 'editor',
				});

				const loginResponse = await app.post('/api/v1/users/login').send({
					email,
					password,
				});

				expect(loginResponse.status).toBe(200);

				const response = await app
					.delete(`/api/v1/alerts/resolved/${testResolvedAlerts[0].id}`)
					.set('Authorization', `Bearer ${loginResponse.body.token}`);

				expect(response.status).toBe(403);
				expect(response.body).toEqual({
					success: false,
					error: 'Forbidden: Admins only',
				});
			});

			test('should return 404 when the resolved alert does not exist', async () => {
				const response = await app
					.delete('/api/v1/alerts/resolved/never-seen')
					.set('Authorization', `Bearer ${jwtToken}`);

				expect(response.status).toBe(404);
				expect(response.body.success).toBe(false);
				expect(response.body.error).toBe('Resolved alert not found');
			});

			test('should return 404 when deleting the same resolved alert twice', async () => {
				const id = 'resolved-delete-twice';
				db.prepare(
					`
			INSERT INTO alerts_resolved
			(id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, archived_at,
			is_dismissed)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`
				).run(
					id,
					'resolved',
					'{}',
					new Date().toISOString(),
					new Date().toISOString(),
					'https://example.com/delete-twice',
					'Delete Twice Test',
					'First 200, second 404',
					'https://runbook.com/delete-twice',
					new Date().toISOString(),
					0
				);

				const first = await app
					.delete(`/api/v1/alerts/resolved/${id}`)
					.set('Authorization', `Bearer ${jwtToken}`);
				expect(first.status).toBe(200);
				expect(first.body.success).toBe(true);

				const second = await app
					.delete(`/api/v1/alerts/resolved/${id}`)
					.set('Authorization', `Bearer ${jwtToken}`);
				expect(second.status).toBe(404);
				expect(second.body.success).toBe(false);
				expect(second.body.error).toBe('Resolved alert not found');
			});

			test('should return 404 for a firing alert id and leave the alert in place', async () => {
				const response = await app
					.delete(`/api/v1/alerts/resolved/${testAlerts[0].id}`)
					.set('Authorization', `Bearer ${jwtToken}`);

				expect(response.status).toBe(404);
				expect(response.body.success).toBe(false);

				const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(testAlerts[0].id);
				expect(row).toBeDefined();
			});

			test('should keep answering 200 for a webhook resolve of an unknown id', async () => {
				const response = await app
					.post('/api/v1/alerts/custom')
					.set('Authorization', `Bearer ${jwtToken}`)
					.send({ id: 'never-seen-resolve', status: 'resolved' });

				expect(response.status).toBe(200);
				expect(response.body.success).toBe(true);
			});
		});

		describe('POST /api/v1/alerts/:alertId/comments', () => {
			test('should return 401 for request without authentication', async () => {
				const alertId = testAlerts[0].id;

				const response = await app.post(`/api/v1/alerts/${alertId}/comments`);

				expect(response.statusCode).toBe(401);
				expect(response.body.success).toBe(false);
				expect(response.body.error).toBe('Missing Authorization header or API token');
			});
		});

		describe('PATCH /api/v1/alerts/comments/:commentId', () => {
			test('should return 401 for request without authentication', async () => {
				const testCommentId = 'comment-1';

				const response = await app.patch(`/api/v1/alerts/comments/${testCommentId}`);

				expect(response.statusCode).toBe(401);
				expect(response.body.success).toBe(false);
				expect(response.body.error).toBe('Missing Authorization header or API token');
			});
		});

		describe('DELETE /api/v1/alerts/comments/:commentId', () => {
			test('should return 401 for request without authentication', async () => {
				const testCommentId = 'comment-1';

				const response = await app.delete(`/api/v1/alerts/comments/${testCommentId}`);

				expect(response.statusCode).toBe(401);
				expect(response.body.success).toBe(false);
				expect(response.body.error).toBe('Missing Authorization header or API token');
			});
		});
	});
});

describe('Daily reset settings API', () => {
	// Each test starts from a clean config (the table survives seedAlerts, which only
	// clears the alerts tables), and leaves one behind: an enabled comments target would
	// otherwise delete the comments the next describe block creates.
	beforeEach(() => {
		db.exec('DELETE FROM silence_reset_config');
	});
	afterEach(() => {
		db.exec('DELETE FROM silence_reset_config');
		// seedAlerts (the file-wide beforeEach) touches neither comments nor history events;
		// the survivors of one test must not leak into the next one's counts, nor into the
		// last-comment listing tests further down.
		db.exec('DELETE FROM alert_comments');
		db.exec('DELETE FROM alert_history_events');
	});

	const put = (body: object) =>
		app.put('/api/v1/alerts/daily-reset').set('Authorization', `Bearer ${jwtToken}`).send(body);

	test('GET returns disabled defaults for both targets', async () => {
		const response = await app.get('/api/v1/alerts/daily-reset').set('Authorization', `Bearer ${jwtToken}`);

		expect(response.status).toBe(200);
		expect(response.body.data).toEqual({
			hour: 0,
			silences: { enabled: false, lastClearedAt: null },
			comments: { enabled: false, lastClearedAt: null },
		});
	});

	test('PUT updates the hour and each target independently', async () => {
		const response = await put({ hour: 17, silences: { enabled: true } });
		expect(response.status).toBe(200);
		expect(response.body.data).toMatchObject({
			hour: 17,
			silences: { enabled: true },
			comments: { enabled: false },
		});

		// Partial updates keep the other fields.
		const comments = await put({ comments: { enabled: true } });
		expect(comments.body.data).toMatchObject({
			hour: 17,
			silences: { enabled: true },
			comments: { enabled: true },
		});
		const hour = await put({ hour: 9 });
		expect(hour.body.data).toMatchObject({ hour: 9, silences: { enabled: true }, comments: { enabled: true } });
		const off = await put({ silences: { enabled: false } });
		expect(off.body.data).toMatchObject({ hour: 9, silences: { enabled: false }, comments: { enabled: true } });
	});

	test('PUT rejects an invalid hour, an empty body and a malformed target', async () => {
		expect((await put({ hour: 24 })).status).toBe(400);
		expect((await put({})).status).toBe(400);
		expect((await put({ comments: { enabled: 'yes' } })).status).toBe(400);
	});

	test('endpoints reject non-admin users', async () => {
		await app
			.post('/api/v1/users')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ email: 'sr-viewer@example.com', fullName: 'SR Viewer', password: 'testpassword', role: 'viewer' });
		const login = await app
			.post('/api/v1/users/login')
			.send({ email: 'sr-viewer@example.com', password: 'testpassword' });
		const viewerToken = login.body.token as string;

		const get = await app.get('/api/v1/alerts/daily-reset').set('Authorization', `Bearer ${viewerToken}`);
		expect(get.status).toBe(403);
		const denied = await app
			.put('/api/v1/alerts/daily-reset')
			.set('Authorization', `Bearer ${viewerToken}`)
			.send({ silences: { enabled: true } });
		expect(denied.status).toBe(403);
	});

	test('listing after the configured hour clears silences from before it, once', async () => {
		// Current hour: the day's occurrence is already in the past (or exactly now), so the
		// first listing applies the reset deterministically.
		const currentHour = new Date().getHours();
		await put({ hour: currentHour, silences: { enabled: true } });

		// Silence alert-1 and backdate silenced_at to before the occurrence — the timeline
		// CodeRabbit flagged: silence established before the hour, sweep arriving later.
		await app
			.patch(`/api/v1/alerts/${testAlerts[0].id}/silence`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ silencedUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString() });
		db.prepare(`UPDATE alerts SET silenced_at = ? WHERE id = ?`).run(
			new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
			testAlerts[0].id
		);
		// alert-2: silenced NOW — after the occurrence — so the (late) sweep must leave it.
		await app
			.patch(`/api/v1/alerts/${testAlerts[1].id}/silence`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({});
		// alert-3 is seeded silenced with no silenced_at (pre-migration shape) — swept as old.

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		expect(listing.status).toBe(200);
		const silenced = (listing.body.data.alerts as { id: string; isSilenced: boolean }[]).filter(
			(a) => a.isSilenced
		);
		expect(silenced.map((a) => a.id)).toEqual([testAlerts[1].id]);

		// The reset is applied once per occurrence: the surviving silence stays silenced on
		// subsequent listings until the next day's occurrence.
		const second = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const silencedAfter = (second.body.data.alerts as { id: string; isSilenced: boolean }[]).filter(
			(a) => a.isSilenced
		);
		expect(silencedAfter.map((a) => a.id)).toEqual([testAlerts[1].id]);

		// History explains the flip on the cleared alert.
		const history = await app
			.get(`/api/v1/alerts/${testAlerts[0].id}/history`)
			.set('Authorization', `Bearer ${jwtToken}`);
		const descriptions = (history.body.data.data as { description: string }[]).map((h) => h.description);
		expect(descriptions).toContain('Silence cleared by daily reset');
		// The silences target alone ran: the comments marker is untouched.
		const settings = await app.get('/api/v1/alerts/daily-reset').set('Authorization', `Bearer ${jwtToken}`);
		expect(settings.body.data.silences.lastClearedAt).not.toBeNull();
		expect(settings.body.data.comments.lastClearedAt).toBeNull();
	});

	test('enabling comment deletion arms it for the next occurrence: nothing is deleted right away', async () => {
		const currentHour = new Date().getHours();
		const occurrence = new Date();
		occurrence.setHours(currentHour, 0, 0, 0);
		const old = await app
			.post(`/api/v1/alerts/${testAlerts[0].id}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: 'from last week' });
		db.prepare(`UPDATE alert_comments SET created_at = ? WHERE id = ?`).run(
			new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' '),
			old.body.data.comment.id
		);

		// The hour has already passed today. Enabling must not wipe the history on the spot:
		// the marker is set to today's occurrence, so the first sweep is tomorrow's.
		const enabled = await put({ hour: currentHour, comments: { enabled: true } });
		expect(enabled.body.data.comments.lastClearedAt).toBe(occurrence.toISOString());
		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		expect(listing.status).toBe(200);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM alert_comments`).get()).toEqual({ n: 1 });
		// Re-saving while enabled without touching the hour leaves the marker alone.
		const resaved = await put({ silences: { enabled: false } });
		expect(resaved.body.data.comments.lastClearedAt).toBe(occurrence.toISOString());
		// Moving the hour to one that has already passed today arms that hour's occurrence —
		// never an immediate sweep. One hour back is always earlier than the current marker
		// (at 00:xx it is yesterday 23:00), so the marker stays: it only moves forward.
		const earlierHour = (currentHour + 23) % 24;
		const moved = await put({ hour: earlierHour });
		expect(moved.body.data.comments.lastClearedAt).toBe(occurrence.toISOString());
		await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM alert_comments`).get()).toEqual({ n: 1 });
		// A marker from before the new hour's occurrence advances to it: pretend the last run
		// was a day ago, then move the hour — the move must arm today's occurrence of the new
		// hour (or keep the old marker if that occurrence is older still), never sweep.
		const stale = new Date(occurrence.getTime() - 24 * 60 * 60 * 1000).toISOString();
		db.prepare(`UPDATE silence_reset_config SET comments_last_cleared_at = ? WHERE id = 1`).run(stale);
		const laterHour = (currentHour + 1) % 24;
		const later = new Date(occurrence);
		later.setHours(laterHour, 0, 0, 0);
		if (later.getTime() > Date.now()) later.setDate(later.getDate() - 1);
		const advanced = await put({ hour: laterHour });
		expect(advanced.body.data.comments.lastClearedAt).toBe(
			(later.getTime() > new Date(stale).getTime() ? later : new Date(stale)).toISOString()
		);
		expect(new Date(advanced.body.data.comments.lastClearedAt).getTime()).toBeGreaterThan(
			new Date(stale).getTime()
		);
		await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM alert_comments`).get()).toEqual({ n: 1 });
		// Moving the hour while deletion is OFF arms nothing.
		await put({ comments: { enabled: false } });
		db.prepare(`UPDATE silence_reset_config SET comments_last_cleared_at = NULL WHERE id = 1`).run();
		const movedOff = await put({ hour: currentHour });
		expect(movedOff.body.data.comments.lastClearedAt).toBeNull();
	});

	test('listing after the configured hour deletes comments from before it, once, and leaves silences alone', async () => {
		const currentHour = new Date().getHours();
		await put({ hour: currentHour, comments: { enabled: true } });
		const occurrence = new Date();
		occurrence.setHours(currentHour, 0, 0, 0);
		// Enabling armed the target for tomorrow; pretend a day went by.
		db.prepare(`UPDATE silence_reset_config SET comments_last_cleared_at = ? WHERE id = 1`).run(
			new Date(occurrence.getTime() - 24 * 60 * 60 * 1000).toISOString()
		);

		const comment = (alertId: string, text: string) =>
			app
				.post(`/api/v1/alerts/${alertId}/comments`)
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ comment: text });
		// Two old comments on alert-1 (backdated to yesterday) and one on the seeded silenced
		// alert-3; one comment on alert-2 written NOW, i.e. after the occurrence — it survives.
		const old1 = await comment(testAlerts[0].id, 'old one');
		const old2 = await comment(testAlerts[0].id, 'old two');
		const old3 = await comment(testAlerts[2].id, 'old three');
		const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
		for (const res of [old1, old2, old3]) {
			db.prepare(`UPDATE alert_comments SET created_at = ? WHERE id = ?`).run(
				yesterday,
				res.body.data.comment.id
			);
		}
		const fresh = await comment(testAlerts[1].id, 'fresh');
		// Written in the very second of the occurrence: created_at holds whole seconds, so
		// this is the earliest stamp a comment made AFTER the hour can carry — it must survive.
		db.prepare(`UPDATE alert_comments SET created_at = ? WHERE id = ?`).run(
			occurrence.toISOString().slice(0, 19).replace('T', ' '),
			fresh.body.data.comment.id
		);

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		expect(listing.status).toBe(200);
		const byId = Object.fromEntries(
			(listing.body.data.alerts as { id: string; lastComment: string | null; isSilenced: boolean }[]).map((a) => [
				a.id,
				a,
			])
		);
		// The old comments are gone, the fresh one is the only comment left.
		expect(byId[testAlerts[0].id].lastComment).toBeNull();
		expect(byId[testAlerts[1].id].lastComment).toBe('fresh');
		expect(db.prepare(`SELECT COUNT(*) AS n FROM alert_comments`).get()).toEqual({ n: 1 });
		// Silences are not this target's business: alert-3 stays silenced.
		expect(byId[testAlerts[2].id].isSilenced).toBe(true);

		// Once per occurrence: a comment backdated to before the cutoff AFTER the sweep ran
		// survives the next listing — the marker, not the comment's age, decides.
		const late = await comment(testAlerts[0].id, 'backdated after the sweep');
		db.prepare(`UPDATE alert_comments SET created_at = ? WHERE id = ?`).run(yesterday, late.body.data.comment.id);
		await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		expect(db.prepare(`SELECT COUNT(*) AS n FROM alert_comments`).get()).toEqual({ n: 2 });

		// One timeline entry per affected alert, the COMMENT_ADDED entries kept (two deleted
		// comments plus the late one above).
		const history = await app
			.get(`/api/v1/alerts/${testAlerts[0].id}/history`)
			.set('Authorization', `Bearer ${jwtToken}`);
		const entries = history.body.data.data as { eventType?: string; description?: string }[];
		expect(entries.filter((h) => h.eventType === 'comments_cleared')).toHaveLength(1);
		expect(entries.filter((h) => h.eventType === 'comment_added')).toHaveLength(3);
		expect(entries.map((h) => h.description)).toContain('Comments cleared by daily reset');
		const untouched = await app
			.get(`/api/v1/alerts/${testAlerts[1].id}/history`)
			.set('Authorization', `Bearer ${jwtToken}`);
		expect(
			(untouched.body.data.data as { eventType?: string }[]).filter((h) => h.eventType === 'comments_cleared')
		).toHaveLength(0);

		const settings = await app.get('/api/v1/alerts/daily-reset').set('Authorization', `Bearer ${jwtToken}`);
		expect(settings.body.data.comments.lastClearedAt).not.toBeNull();
		expect(settings.body.data.silences.lastClearedAt).toBeNull();
	});

	test('an install from before the comments target gets the new columns and keeps its settings', async () => {
		// The old table shape, with a live configuration in it.
		db.exec(`
			DROP TABLE silence_reset_config;
			CREATE TABLE silence_reset_config (
				id INTEGER PRIMARY KEY CHECK (id = 1),
				enabled INTEGER NOT NULL DEFAULT 0,
				hour INTEGER NOT NULL DEFAULT 0,
				last_cleared_at TEXT,
				updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
			);
			INSERT INTO silence_reset_config (id, enabled, hour, last_cleared_at) VALUES (1, 1, 6, '2026-12-01T06:00:00.000Z');
		`);
		await new AlertRepository(db).initAlertsTable();

		const response = await app.get('/api/v1/alerts/daily-reset').set('Authorization', `Bearer ${jwtToken}`);
		expect(response.body.data).toEqual({
			hour: 6,
			silences: { enabled: true, lastClearedAt: '2026-12-01T06:00:00.000Z' },
			comments: { enabled: false, lastClearedAt: null },
		});
	});
});

describe('Last comment on alert listings', () => {
	test("GET /alerts attaches each alert's newest comment as lastComment", async () => {
		const alertId = testAlerts[0].id;
		// No comments yet -> null
		const before = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const noComment = (before.body.data.alerts as { id: string; lastComment: string | null }[]).find(
			(a) => a.id === alertId
		);
		expect(noComment?.lastComment).toBeNull();

		await app
			.post(`/api/v1/alerts/${alertId}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: 'first note' });
		await app
			.post(`/api/v1/alerts/${alertId}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: 'newest note' });

		const response = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (response.body.data.alerts as { id: string; lastComment: string | null }[]).find(
			(a) => a.id === alertId
		);
		expect(alert?.lastComment).toBe('newest note');

		// Other alerts stay null.
		const other = (response.body.data.alerts as { id: string; lastComment: string | null }[]).find(
			(a) => a.id === testAlerts[1].id
		);
		expect(other?.lastComment).toBeNull();
	});
});

describe('Firing times on alert listings', () => {
	test('unresolve adds an in-range firing timestamp to firingTimes', async () => {
		const alertId = testAlerts[0].id;
		const before = Date.now();

		// resolve (moves to resolved) then unresolve (back to firing, records UNRESOLVED)
		await app.delete(`/api/v1/alerts/${alertId}`).set('Authorization', `Bearer ${jwtToken}`).send({});
		await app.patch(`/api/v1/alerts/resolved/${alertId}/unresolve`).set('Authorization', `Bearer ${jwtToken}`);

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (listing.body.data.alerts as { id: string; firingTimes?: string[] }[]).find(
			(a) => a.id === alertId
		);
		expect(alert?.firingTimes?.length).toBeGreaterThan(0);
		// At least one firing timestamp is from AFTER the unresolve started — the seeded
		// fixture rows are older than `before`, so this can only match the unresolve moment.
		const unresolveRecorded = (alert?.firingTimes ?? []).some((t) => new Date(t).getTime() >= before);
		expect(unresolveRecorded).toBe(true);
		// All normalized ISO-UTC.
		for (const t of alert?.firingTimes ?? []) {
			expect(t).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
		}
	});
});

describe('Started At stability', () => {
	test('re-sending an active alert with a newer startsAt does not move Started At', async () => {
		const T1 = '2026-08-01T10:00:00.000Z';
		const T2 = '2026-08-01T12:30:00.000Z';
		const payload = {
			id: 'episode-stable',
			status: 'firing',
			alertName: 'Episode Stability',
			summary: 'first push',
			tags: {},
		};
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T1 });
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, summary: 'second push', startsAt: T2 });

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (listing.body.data.alerts as Alert[]).find((a) => a.id === payload.id);
		// Same episode: Started At stays at the first firing, other fields update.
		expect(alert?.startsAt).toBe(T1);
		expect(alert?.summary).toBe('second push');

		// The history's firing entry matches Started At exactly — this pair diverging is
		// the bug this suite guards against (history showing an earlier "firing" hour).
		const history = await app
			.get(`/api/v1/alerts/${payload.id}/history`)
			.set('Authorization', `Bearer ${jwtToken}`);
		const firing = (history.body.data.data as { date: string; description?: string }[]).filter(
			(e) => e.description === 'Alert started firing'
		);
		expect(firing).toHaveLength(1);
		expect(firing[0].date).toBe(T1);
	});

	test('a new episode after resolve picks up the new startsAt', async () => {
		const T1 = '2026-08-01T10:00:00.000Z';
		// Must postdate the resolve: a re-fire claiming a PRE-resolve start is treated as
		// a replayed stale claim and stamped with the observed moment instead.
		const T3 = new Date(Date.now() + 1000).toISOString();
		const payload = { id: 'episode-new', status: 'firing', alertName: 'New Episode', summary: 's', tags: {} };
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T1 });
		await app.delete(`/api/v1/alerts/${payload.id}`).set('Authorization', `Bearer ${jwtToken}`).send({});
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T3 });

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (listing.body.data.alerts as Alert[]).find((a) => a.id === payload.id);
		expect(alert?.startsAt).toBe(T3);
	});

	test('marker-less SQLite timestamps are normalized to ISO UTC in listings', async () => {
		db.prepare(
			`INSERT INTO alerts (id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, is_dismissed)
			 VALUES ('legacy-format', 'firing', '{}', '2026-08-01 10:00:00', '2026-08-01 11:00:00', 'u', 'Legacy', 's', 0)`
		).run();

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (listing.body.data.alerts as Alert[]).find((a) => a.id === 'legacy-format');
		expect(alert?.startsAt).toBe('2026-08-01T10:00:00.000Z');
		expect(alert?.updatedAt).toBe('2026-08-01T11:00:00.000Z');
	});
});

describe('Unresolve starts a new episode', () => {
	test('unresolving stamps Started At with the unresolve moment, not the original start', async () => {
		const alertId = testAlerts[0].id;
		const before = Date.now();
		const original = (await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`)).body.data
			.alerts as Alert[];
		const originalStart = original.find((a) => a.id === alertId)?.startsAt;

		await app.delete(`/api/v1/alerts/${alertId}`).set('Authorization', `Bearer ${jwtToken}`).send({});
		const unresolved = await app
			.patch(`/api/v1/alerts/resolved/${alertId}/unresolve`)
			.set('Authorization', `Bearer ${jwtToken}`);
		expect(unresolved.status).toBe(200);

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (listing.body.data.alerts as Alert[]).find((a) => a.id === alertId);
		// New episode: startsAt is the unresolve moment (>= test start), not the seed value.
		expect(alert?.startsAt).not.toBe(originalStart);
		expect(new Date(alert?.startsAt ?? 0).getTime()).toBeGreaterThanOrEqual(before);
		expect(alert?.startsAt).toBe(alert?.updatedAt);
	});

	test('the history timeline keeps the original firing entry and shows one unresolve entry', async () => {
		// Seed via the API so the alert's status is genuinely 'firing' (the fixture rows
		// use 'active'/'warning', whose trigger entries don't render as firing).
		const T1 = '2026-08-01T08:00:00.000Z';
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ id: 'unresolve-hist', status: 'firing', alertName: 'UH', summary: 's', tags: {}, startsAt: T1 });
		await app.delete('/api/v1/alerts/unresolve-hist').set('Authorization', `Bearer ${jwtToken}`).send({});
		await app.patch('/api/v1/alerts/resolved/unresolve-hist/unresolve').set('Authorization', `Bearer ${jwtToken}`);

		const history = await app
			.get('/api/v1/alerts/unresolve-hist/history')
			.set('Authorization', `Bearer ${jwtToken}`);
		const entries = history.body.data.data as { eventType: string; description?: string; date: string }[];
		const firingEntries = entries.filter((e) => e.description === 'Alert started firing');
		const unresolveEntries = entries.filter((e) => e.eventType === 'unresolved');
		// The original firing survives as the episode's historical record; the unresolve
		// is recorded once (restoreAlert removes the trigger's duplicate re-insert row).
		expect(firingEntries).toHaveLength(1);
		expect(firingEntries[0].date).toBe(T1);
		expect(unresolveEntries).toHaveLength(1);
	});

	test('a source re-fire replaying a pre-resolve startsAt stamps the observed moment instead', async () => {
		const T1 = '2026-08-01T08:00:00.000Z';
		const payload = { id: 'refire-stale', status: 'firing', alertName: 'RS', summary: 's', tags: {} };
		const before = Date.now();
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T1 });
		await app.delete('/api/v1/alerts/refire-stale').set('Authorization', `Bearer ${jwtToken}`).send({});
		// Source re-fires but replays the ORIGINAL incident start (predates the resolve).
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T1 });

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (listing.body.data.alerts as Alert[]).find((a) => a.id === 'refire-stale');
		expect(alert?.startsAt).not.toBe(T1);
		expect(new Date(alert?.startsAt ?? 0).getTime()).toBeGreaterThanOrEqual(before);
	});

	test('a source re-fire with a genuinely fresh startsAt keeps the claimed start', async () => {
		const T1 = '2026-08-01T08:00:00.000Z';
		const payload = { id: 'refire-fresh', status: 'firing', alertName: 'RF', summary: 's', tags: {} };
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T1 });
		await app.delete('/api/v1/alerts/refire-fresh').set('Authorization', `Bearer ${jwtToken}`).send({});
		// Created AFTER the resolve so it postdates archived_at no matter how slowly the
		// requests above ran — otherwise the stale-claim rule would (correctly) reject it.
		const fresh = new Date(Date.now() + 60_000).toISOString();
		// New incident with its own recent start (after the resolve): trusted verbatim.
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: fresh });

		const listing = await app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);
		const alert = (listing.body.data.alerts as Alert[]).find((a) => a.id === 'refire-fresh');
		expect(alert?.startsAt).toBe(fresh);
	});
});

describe('Synthesized last-update history entry', () => {
	test('an alert updated after its start gains an UPDATED entry at updated_at', async () => {
		const T_START = '2026-08-02T21:00:00.000Z';
		const T_UPDATE = '2026-08-03T00:01:00.000Z';
		const payload = { id: 'late-update', status: 'firing', alertName: 'LateUpdate', summary: 's', tags: {} };
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T_START, updatedAt: T_START });
		// The update re-sends the ORIGINAL start (like real sources do) so the scenario
		// stays purely "same episode, new update" — only updated_at moves.
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...payload, startsAt: T_START, updatedAt: T_UPDATE });

		const history = await app.get('/api/v1/alerts/late-update/history').set('Authorization', `Bearer ${jwtToken}`);
		const entries = history.body.data.data as { date: string; eventType?: string; description?: string }[];
		const updated = entries.filter((e) => e.eventType === 'updated');
		// Exactly one synthesized entry, at the latest update - so a time window that
		// contains the update but not the original firing still shows history.
		expect(updated).toHaveLength(1);
		expect(updated[0].date).toBe(T_UPDATE);
		// The firing entry itself stays at the episode start.
		const firing = entries.filter((e) => e.description === 'Alert started firing');
		expect(firing).toHaveLength(1);
		expect(firing[0].date).toBe(T_START);
	});

	test('a never-updated alert gets no duplicate entry at its start moment', async () => {
		const T = '2026-08-02T21:00:00.000Z';
		await app.post('/api/v1/alerts/custom').set('Authorization', `Bearer ${jwtToken}`).send({
			id: 'fresh',
			status: 'firing',
			alertName: 'Fresh',
			summary: 's',
			tags: {},
			startsAt: T,
			updatedAt: T,
		});

		const history = await app.get('/api/v1/alerts/fresh/history').set('Authorization', `Bearer ${jwtToken}`);
		const entries = history.body.data.data as { date: string; eventType?: string }[];
		expect(entries.filter((e) => e.eventType === 'updated')).toHaveLength(0);
		// The firing entry itself is still there at that moment — matched by type, not
		// just timestamp, so an unrelated same-moment event can't satisfy this.
		expect(entries.some((e) => e.date === T && e.eventType === 'status_changed')).toBe(true);
	});
});

// SQLite's CURRENT_TIMESTAMP is UTC but carries no timezone marker, and the client feeds
// these straight into new Date(...) — which reads a bare "YYYY-MM-DD HH:MM:SS" as LOCAL
// time. Unnormalized, a comment posted right now renders as hours old for anyone east of
// UTC (a UTC+3 viewer saw "3h ago" on a fresh comment).
interface CommentResponse {
	id: string;
	comment: string;
	createdAt: string;
	updatedAt: string;
}

describe('Comment timestamps are ISO UTC', () => {
	const alertId = 'comment-tz-alert';

	test('createdAt and updatedAt come back as ISO UTC, matching real time', async () => {
		await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ id: alertId, tags: {}, alertName: 'Comment TZ Test' });

		const before = Date.now();
		const created = await app
			.post(`/api/v1/alerts/${alertId}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: 'what time is it' });
		expect(created.status).toBe(201);

		const list = await app.get(`/api/v1/alerts/${alertId}/comments`).set('Authorization', `Bearer ${jwtToken}`);
		const comment = (list.body.data.comments as CommentResponse[]).find((c) => c.comment === 'what time is it');
		expect(comment).toBeDefined();

		// Explicitly UTC — this is what stops new Date() reading it as local time.
		expect(comment!.createdAt).toMatch(/Z$/);
		expect(comment!.updatedAt).toMatch(/Z$/);

		// The instant it names must be NOW, not now shifted by a timezone offset. A whole
		// hour of tolerance would still pass under the old behaviour in UTC+1, so this is
		// deliberately tight (SQLite truncates to the second, hence the small allowance).
		const parsed = new Date(comment!.createdAt).getTime();
		expect(Math.abs(parsed - before)).toBeLessThan(5_000);
	});

	test('an edited comment keeps a UTC updatedAt', async () => {
		const created = await app
			.post(`/api/v1/alerts/${alertId}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: 'before edit' });
		expect(created.status).toBe(201);

		const updated = await app
			.patch(`/api/v1/alerts/comments/${created.body.data.comment.id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: 'after edit' });
		expect(updated.status).toBe(200);

		const list = await app.get(`/api/v1/alerts/${alertId}/comments`).set('Authorization', `Bearer ${jwtToken}`);
		const comment = (list.body.data.comments as CommentResponse[]).find((c) => c.comment === 'after edit');
		expect(comment!.updatedAt).toMatch(/Z$/);
		expect(Math.abs(new Date(comment!.updatedAt).getTime() - Date.now())).toBeLessThan(5_000);
	});
});

describe('Alert comment length limit', () => {
	const alertId = 'comment-limit-alert';
	const atLimit = 'a'.repeat(ALERT_COMMENT_MAX_LENGTH);
	const overLimit = 'a'.repeat(ALERT_COMMENT_MAX_LENGTH + 1);

	const createAlert = () =>
		app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ id: alertId, tags: {}, alertName: 'Comment Limit Test' });

	test('POST accepts a comment of exactly the maximum length', async () => {
		await createAlert();
		const response = await app
			.post(`/api/v1/alerts/${alertId}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: atLimit });
		expect(response.status).toBe(201);
	});

	test('POST rejects a comment one character over the maximum', async () => {
		await createAlert();
		const response = await app
			.post(`/api/v1/alerts/${alertId}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: overLimit });
		expect(response.status).toBe(400);
		expect(response.body.error).toBe('Validation error');
	});

	test('PATCH accepts a comment of exactly the maximum length and rejects one more', async () => {
		await createAlert();
		const created = await app
			.post(`/api/v1/alerts/${alertId}/comments`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ comment: 'short' });
		const url = `/api/v1/alerts/comments/${created.body.data.comment.id}`;

		const ok = await app.patch(url).set('Authorization', `Bearer ${jwtToken}`).send({ comment: atLimit });
		expect(ok.status).toBe(200);

		const tooLong = await app.patch(url).set('Authorization', `Bearer ${jwtToken}`).send({ comment: overLimit });
		expect(tooLong.status).toBe(400);
		expect(tooLong.body.error).toBe('Validation error');
	});
});
