import { SuperTest, Test } from 'supertest';
import Database from 'better-sqlite3';
import { DashboardTimeRange } from '@OpsiMate/shared';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';

let app: SuperTest<Test>;
let db: Database.Database;
let jwtToken: string;

beforeAll(async () => {
	db = await setupDB();
	app = await setupExpressApp(db);
	jwtToken = await setupUserWithToken(app);
});

afterAll(() => {
	db.close();
});

describe('Dashboards API — column order persistence', () => {
	test('create and update round-trip columnOrder', async () => {
		const base = {
			name: 'order test',
			type: 'alerts' as const,
			description: '',
			filters: {},
			visibleColumns: ['type', 'alertName', 'summary'],
			columnOrder: ['type', 'alertName', 'summary', 'owner'],
			query: '',
			groupBy: [],
		};
		const created = await app.post('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`).send(base);
		expect(created.status).toBe(200);
		const id = String(created.body.data.id);

		const listById = async () => {
			const list = await app.get('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`);
			return (list.body.data as { id: string | number; columnOrder?: string[] }[]).find(
				(d) => String(d.id) === id
			);
		};
		expect((await listById())?.columnOrder).toEqual(['type', 'alertName', 'summary', 'owner']);

		const updated = await app
			.put(`/api/v1/dashboards/${id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, columnOrder: ['alertName', 'type', 'summary', 'owner'] });
		expect(updated.status).toBe(200);
		expect((await listById())?.columnOrder).toEqual(['alertName', 'type', 'summary', 'owner']);
	});

	test('create and update round-trip columnWidths; absent means undefined', async () => {
		const base = {
			name: 'widths test',
			type: 'alerts' as const,
			description: '',
			filters: {},
			visibleColumns: ['type', 'alertName', 'summary'],
			columnWidths: { alertName: 320, 'tagKey:env': 180 },
			query: '',
			groupBy: [],
		};
		const created = await app.post('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`).send(base);
		expect(created.status).toBe(200);
		const id = String(created.body.data.id);

		const listById = async () => {
			const list = await app.get('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`);
			return (list.body.data as { id: string | number; columnWidths?: Record<string, number> }[]).find(
				(d) => String(d.id) === id
			);
		};
		expect((await listById())?.columnWidths).toEqual({ alertName: 320, 'tagKey:env': 180 });

		// Update replaces the whole map; an update WITHOUT the field clears it (the
		// client always sends the current map, so absence is a real "no manual widths").
		const updated = await app
			.put(`/api/v1/dashboards/${id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, columnWidths: { owner: 200 } });
		expect(updated.status).toBe(200);
		expect((await listById())?.columnWidths).toEqual({ owner: 200 });

		const cleared = await app
			.put(`/api/v1/dashboards/${id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, columnWidths: undefined });
		expect(cleared.status).toBe(200);
		expect((await listById())?.columnWidths).toBeUndefined();
	});

	test('rejects non-positive column widths', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				name: 'bad widths',
				type: 'alerts' as const,
				description: '',
				filters: {},
				visibleColumns: ['type'],
				columnWidths: { alertName: 0 },
				query: '',
				groupBy: [],
			});
		expect(res.status).toBe(400);
	});

	test('a dashboard saved without columnOrder returns it as undefined', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				name: 'legacy dashboard',
				type: 'alerts',
				description: '',
				filters: {},
				visibleColumns: ['type'],
				query: '',
				groupBy: [],
			});
		expect(created.status).toBe(200);
		const list = await app.get('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`);
		const legacy = (list.body.data as { id: string | number; name: string; columnOrder?: string[] }[]).find(
			(d) => d.name === 'legacy dashboard'
		);
		expect(legacy?.columnOrder).toBeUndefined();
	});
});

// The alerts toolbar toggles are booleans, but SQLite has no boolean type and better-sqlite3
// refuses to bind one ("can only bind numbers, strings, bigints, buffers, and null") — so
// these round-trips are what prove the 0/1 conversion is in place at both ends. An absent
// value must stay absent rather than collapsing to false: the client resolves "never
// configured" from the user's legacy per-browser preference.
describe('Dashboards API — toolbar toggle persistence', () => {
	const base = {
		name: 'toggles test',
		type: 'alerts' as const,
		description: '',
		filters: {},
		visibleColumns: ['type', 'alertName'],
		query: '',
		groupBy: [],
	};

	interface ToggleDashboard {
		id: string | number;
		name: string;
		splitByAssignment?: boolean;
		severityColors?: boolean;
	}

	const findById = async (id: string): Promise<ToggleDashboard | undefined> => {
		const list = await app.get('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`);
		return (list.body.data as ToggleDashboard[]).find((d) => String(d.id) === id);
	};

	test('both toggles survive a create as real booleans', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, splitByAssignment: true, severityColors: true });
		expect(created.status).toBe(200);

		const saved = await findById(String(created.body.data.id));
		// Strict equality, not truthiness: a 0/1 leaking through would pass a loose check.
		expect(saved?.splitByAssignment).toBe(true);
		expect(saved?.severityColors).toBe(true);
	});

	test('an explicit false is stored as false, not dropped', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'explicit false', splitByAssignment: false, severityColors: false });
		expect(created.status).toBe(200);

		const saved = await findById(String(created.body.data.id));
		expect(saved?.splitByAssignment).toBe(false);
		expect(saved?.severityColors).toBe(false);
	});

	test('updates round-trip both directions', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'update round trip', splitByAssignment: true, severityColors: false });
		expect(created.status).toBe(200);
		const id = String(created.body.data.id);

		const updated = await app
			.put(`/api/v1/dashboards/${id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'update round trip', splitByAssignment: false, severityColors: true });
		expect(updated.status).toBe(200);

		const saved = await findById(id);
		expect(saved?.splitByAssignment).toBe(false);
		expect(saved?.severityColors).toBe(true);
	});

	test('a dashboard saved without the toggles returns them as undefined', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'no toggles' });
		expect(created.status).toBe(200);

		const saved = await findById(String(created.body.data.id));
		expect(saved?.splitByAssignment).toBeUndefined();
		expect(saved?.severityColors).toBeUndefined();
	});

	test('a non-boolean toggle is rejected', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'bad toggle', severityColors: 'yes' });
		expect(created.status).toBe(400);
	});
});

describe('GET /dashboards/:dashboardId', () => {
	interface SavedDashboard {
		id: string | number;
		name: string;
		filters: Record<string, string[]>;
		query: string;
		timeRange?: DashboardTimeRange;
	}

	test('returns the saved dashboard with its filters, query and time range', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				name: 'Prod DB',
				type: 'alerts' as const,
				description: '',
				filters: { severity: ['critical'], '!status': ['Resolved'] },
				visibleColumns: ['type', 'alertName'],
				query: 'postgres',
				groupBy: [],
				timeRange: { from: null, to: null, preset: 'last1h' },
			});
		expect(created.status).toBe(200);
		const id = String(created.body.data.id);

		const res = await app.get(`/api/v1/dashboards/${id}`).set('Authorization', `Bearer ${jwtToken}`);
		expect(res.status).toBe(200);
		expect(res.body.success).toBe(true);
		const saved = res.body.data as SavedDashboard;
		expect(String(saved.id)).toBe(id);
		expect(saved.name).toBe('Prod DB');
		expect(saved.filters).toEqual({ severity: ['critical'], '!status': ['Resolved'] });
		expect(saved.query).toBe('postgres');
		expect(saved.timeRange).toEqual({ from: null, to: null, preset: 'last1h' });
	});

	test('an unknown id is a 404', async () => {
		const res = await app.get('/api/v1/dashboards/999999').set('Authorization', `Bearer ${jwtToken}`);
		expect(res.status).toBe(404);
		expect(res.body).toEqual({ success: false, error: 'Dashboard not found' });
	});

	test('a malformed id is a 400, not a 500', async () => {
		const res = await app.get('/api/v1/dashboards/not-a-number').set('Authorization', `Bearer ${jwtToken}`);
		expect(res.status).toBe(400);
		expect(res.body.success).toBe(false);
	});
});

describe('CreateDashboardSchema validation', () => {
	const validBase = {
		name: 'Production Dashboard',
		type: 'alerts' as const,
		description: 'A valid description',
		filters: {},
		visibleColumns: ['type', 'alertName'],
		query: 'env=prod',
		groupBy: [],
	};

	test('rejects empty string name', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, name: '' });
		expect(res.status).toBe(400);
	});

	test('rejects whitespace-only name', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, name: '   ' });
		expect(res.status).toBe(400);
	});

	test('rejects name longer than 200 characters and accepts 200 characters', async () => {
		const tooLong = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, name: 'a'.repeat(201) });
		expect(tooLong.status).toBe(400);

		const exact = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, name: 'a'.repeat(200) });
		expect(exact.status).toBe(200);
	});

	test('rejects description longer than 1000 characters', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, description: 'a'.repeat(1001) });
		expect(res.status).toBe(400);
	});

	test('rejects query longer than 10000 characters', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, query: 'a'.repeat(10001) });
		expect(res.status).toBe(400);
	});

	test('rejects non-ISO datetime in timeRange.from', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				...validBase,
				timeRange: { from: 'yesterday', to: null, preset: 'custom' },
			});
		expect(res.status).toBe(400);
	});

	test('rejects non-ISO datetime in timeRange.to', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				...validBase,
				timeRange: { from: null, to: 'yesterday', preset: 'custom' },
			});
		expect(res.status).toBe(400);
	});

	test('rejects preset longer than 50 characters', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				...validBase,
				timeRange: { from: null, to: null, preset: 'p'.repeat(51) },
			});
		expect(res.status).toBe(400);
	});

	test('accepts valid full payload with ISO timestamps and null presets', async () => {
		const nowIso = new Date().toISOString();
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				...validBase,
				timeRange: { from: nowIso, to: nowIso, preset: 'custom' },
			});
		expect(res.status).toBe(200);
		const id = String(res.body.data.id);

		const listRes = await app.get('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`);
		expect(listRes.status).toBe(200);
		const found = (
			listRes.body.data as Array<{ id: string | number; timeRange?: { from: string; to: string } }>
		).find((d) => String(d.id) === id);
		expect(found?.timeRange?.from).toBe(nowIso);
		expect(found?.timeRange?.to).toBe(nowIso);

		const nullTimeRange = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({
				...validBase,
				timeRange: { from: null, to: null, preset: null },
			});
		expect(nullTimeRange.status).toBe(200);
	});

	test('PUT rejects empty string name and keeps stored name unchanged', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, name: 'Original Name' });
		expect(created.status).toBe(200);
		const id = String(created.body.data.id);

		const updated = await app
			.put(`/api/v1/dashboards/${id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...validBase, name: '' });
		expect(updated.status).toBe(400);

		const getRes = await app.get(`/api/v1/dashboards/${id}`).set('Authorization', `Bearer ${jwtToken}`);
		expect(getRes.status).toBe(200);
		expect(getRes.body.data.name).toBe('Original Name');
	});
});

// The advanced filter expression saves with the dashboard like filters and query do; a
// text that does not parse is refused, so a dashboard can never open to a syntax error.
describe('dashboard expression', () => {
	interface ExpressionDashboard {
		id: string | number;
		expression?: string;
	}
	const findExpression = async (id: string): Promise<ExpressionDashboard | undefined> => {
		const list = await app.get('/api/v1/dashboards').set('Authorization', `Bearer ${jwtToken}`);
		return (list.body.data as ExpressionDashboard[]).find((d) => String(d.id) === id);
	};
	const QUESTION =
		'(application = "shark" AND site = "japan" AND NOT site = "israel") AND (alertName contains "1234" OR alertName contains "213")';
	const base = {
		name: 'expression test',
		type: 'alerts' as const,
		description: '',
		filters: {},
		visibleColumns: ['type', 'alertName'],
		query: '',
		groupBy: [],
	};

	test('a new save over the transport cap is refused, so the dashboard stays queryable', async () => {
		const res = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'too long to send', expression: `summary = "${'漢'.repeat(1500)}"` });
		expect(res.status).toBe(400);
	});

	test('round-trips through create and update, and clears when saved blank', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'with expression', expression: QUESTION });
		expect(created.status).toBe(200);
		const id = String(created.body.data.id);
		expect((await findExpression(id))?.expression).toBe(QUESTION);

		const updated = await app
			.put(`/api/v1/dashboards/${id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'with expression', expression: 'severity = critical' });
		expect(updated.status).toBe(200);
		expect((await findExpression(id))?.expression).toBe('severity = critical');

		const cleared = await app
			.put(`/api/v1/dashboards/${id}`)
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'with expression', expression: '  ' });
		expect(cleared.status).toBe(200);
		expect((await findExpression(id))?.expression).toBeUndefined();
	});

	test('a dashboard saved without one returns none', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'no expression' });
		expect(created.status).toBe(200);
		expect((await findExpression(String(created.body.data.id)))?.expression).toBeUndefined();
	});

	test('an expression that does not parse is refused', async () => {
		const created = await app
			.post('/api/v1/dashboards')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ ...base, name: 'broken', expression: '(application = shark' });
		expect(created.status).toBe(400);
	});
});
