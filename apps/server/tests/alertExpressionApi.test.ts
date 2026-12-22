import Database from 'better-sqlite3';
import { SuperTest, Test } from 'supertest';
import { beforeAll, describe, expect, test } from 'vitest';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';

// HTTP contract of the advanced `expression` parameter: it rides every list-shaped
// endpoint (list, facets, groups, analytics, bulk), is ANDed with filters and search,
// and a syntax error is a 400 that names the position. Semantics are pinned in
// alertExpression.test.ts; this is the wire.

let app: SuperTest<Test>;
let db: Database.Database;
let jwtToken: string;

const insertAlert = (id: string, name: string, tags: Record<string, string>) => {
	db.prepare(
		`INSERT INTO alerts (id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, is_dismissed)
		 VALUES (?, 'firing', ?, ?, ?, ?, ?, 'Summary', NULL, 0)`
	).run(
		id,
		JSON.stringify(tags),
		new Date().toISOString(),
		new Date().toISOString(),
		`https://example.com/${id}`,
		name
	);
};

const get = (url: string) => app.get(url).set('Authorization', `Bearer ${jwtToken}`);
const q = (expression: string) => encodeURIComponent(expression);

const QUESTION =
	'(application = shark AND site = japan AND NOT site = israel) AND (alertName contains 1234 OR alertName contains 213)';

interface AlertRow {
	id: string;
	alertName: string;
}

beforeAll(async () => {
	db = await setupDB();
	app = await setupExpressApp(db);
	jwtToken = await setupUserWithToken(app);
	insertAlert('e-1', 'Node 1234 down', { application: 'shark', site: 'japan' });
	insertAlert('e-2', 'Node 1234 down', { application: 'shark', site: 'israel' });
	insertAlert('e-3', 'Node 213 slow', { application: 'shark', site: 'japan' });
	insertAlert('e-4', 'Disk full', { application: 'shark', site: 'japan' });
	insertAlert('e-5', 'Node 1234 down', { application: 'whale', site: 'japan' });
});

describe('GET /alerts?expression', () => {
	test("the user's question comes back as the two matching rows", async () => {
		const res = await get(`/api/v1/alerts?expression=${q(QUESTION)}&limit=100&sort=alertName&dir=asc`);
		expect(res.status).toBe(200);
		expect(res.body.data.total).toBe(2);
		expect((res.body.data.alerts as AlertRow[]).map((a) => a.id).sort()).toEqual(['e-1', 'e-3']);
	});

	test('is ANDed with filters and search', async () => {
		const filters = encodeURIComponent(JSON.stringify({ 'tagKey:site': ['israel'] }));
		expect(
			(await get(`/api/v1/alerts?expression=${q(QUESTION)}&filters=${filters}&limit=100`)).body.data.total
		).toBe(0);
		expect((await get(`/api/v1/alerts?expression=${q(QUESTION)}&search=slow&limit=100`)).body.data.total).toBe(1);
	});

	test('alone, it switches the endpoint into the query contract (a paged, totalled response)', async () => {
		const res = await get(`/api/v1/alerts?expression=${q('application = whale')}`);
		expect(res.status).toBe(200);
		expect(res.body.data.total).toBe(1);
		expect(res.body.data.alerts[0].id).toBe('e-5');
	});

	test('a syntax error is a 400 that says what and where', async () => {
		const res = await get(`/api/v1/alerts?expression=${q('(application = shark')}`);
		expect(res.status).toBe(400);
		const messages = (res.body.details as Array<{ message: string }>).map((d) => d.message);
		expect(messages).toEqual(['expression: Missing ")" (at 20)']);
		expect((await get(`/api/v1/alerts?expression=${q('a = ')}`)).status).toBe(400);
	});

	test('a blank expression is no expression', async () => {
		const res = await get('/api/v1/alerts?expression=%20%20&limit=100');
		expect(res.status).toBe(200);
		expect(res.body.data.total).toBe(5);
	});
});

describe('expression on the other list-shaped endpoints', () => {
	test('facets count under the expression, for every field', async () => {
		const res = await get(`/api/v1/alerts/facets?expression=${q(QUESTION)}`);
		expect(res.status).toBe(200);
		expect(res.body.data.facets.alertName).toEqual({ 'Node 1234 down': 1, 'Node 213 slow': 1 });
		expect(res.body.data.facets['tagKey:site']).toEqual({ japan: 2 });
		expect((await get(`/api/v1/alerts/facets?expression=${q('a = ')}`)).status).toBe(400);
	});

	test('group summaries are computed over the expression-filtered set', async () => {
		const groupBy = encodeURIComponent(JSON.stringify(['tagKey:application']));
		const res = await get(`/api/v1/alerts/groups?groupBy=${groupBy}&expression=${q(QUESTION)}`);
		expect(res.status).toBe(200);
		const groups = res.body.data.groups as Array<{ value: string; count: number }>;
		expect(groups).toHaveLength(1);
		expect(groups[0]).toMatchObject({ value: 'shark', count: 2 });
	});

	test('a bulk action scoped by query honours the expression', async () => {
		const res = await app
			.post('/api/v1/alerts/bulk')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ action: 'comment', comment: 'from the expression', query: { expression: QUESTION } });
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ matched: 2, succeeded: 2, failed: 0 });
		const bad = await app
			.post('/api/v1/alerts/bulk')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ action: 'comment', comment: 'x', query: { expression: 'a = ' } });
		expect(bad.status).toBe(400);
	});

	test('analytics scope applies it — and the cache keys on it, so the unscoped answer is not reused', async () => {
		// The suite runs with caching off (setup.ts); this test is about the cache key, so
		// it turns the analytics cache on for its own requests.
		process.env.ALERTS_ANALYTICS_CACHE_TTL_MS = '60000';
		try {
			const all = await get('/api/v1/alerts/analytics?tz=UTC');
			expect(all.status).toBe(200);
			const scoped = await get(`/api/v1/alerts/analytics?tz=UTC&expression=${q(QUESTION)}`);
			expect(scoped.status).toBe(200);
			expect(scoped.body.data.overview.totalEpisodes.value).toBe(2);
			expect(all.body.data.overview.totalEpisodes.value).toBeGreaterThan(2);
			// And the other way round: the scoped entry does not answer the unscoped request.
			const allAgain = await get('/api/v1/alerts/analytics?tz=UTC');
			expect(allAgain.body.data.overview.totalEpisodes.value).toBe(all.body.data.overview.totalEpisodes.value);
		} finally {
			delete process.env.ALERTS_ANALYTICS_CACHE_TTL_MS;
		}
		expect((await get(`/api/v1/alerts/analytics?tz=UTC&expression=${q('a = ')}`)).status).toBe(400);
	});
});
