import { beforeAll, describe, expect, test, vi } from 'vitest';
import { SuperTest, Test } from 'supertest';
import Database from 'better-sqlite3';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';
import { ResolvedAlertRepository } from '../src/dal/resolvedAlertRepository';

// Integration coverage for the alerts snapshot cache at the HTTP layer: the
// content-derived ETag / 304 contract, TTL'd caching, and write-path invalidation.
// setup.ts pins ALERTS_SNAPSHOT_TTL_MS=0 for the rest of the suite; this file opts
// into a long TTL before building its app so caching is actually observable.

let app: SuperTest<Test>;
let db: Database.Database;
let jwtToken: string;

const insertAlert = (id: string, name: string) => {
	db.prepare(
		`INSERT INTO alerts (id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, is_dismissed)
		 VALUES (?, 'active', '{}', ?, ?, ?, ?, 'Summary', NULL, 0)`
	).run(id, new Date().toISOString(), new Date().toISOString(), `https://example.com/${id}`, name);
};

const getAlerts = () => app.get('/api/v1/alerts').set('Authorization', `Bearer ${jwtToken}`);

interface AlertIdRow {
	id: string;
}

beforeAll(async () => {
	process.env.ALERTS_SNAPSHOT_TTL_MS = '60000';
	process.env.ALERTS_SNAPSHOT_REFRESH_MS = '200';
	db = await setupDB();
	app = await setupExpressApp(db);
	jwtToken = await setupUserWithToken(app);
	// Restore the suite-wide default so files sharing this worker are unaffected.
	process.env.ALERTS_SNAPSHOT_TTL_MS = '0';
	delete process.env.ALERTS_SNAPSHOT_REFRESH_MS;
	insertAlert('cache-alert-1', 'Cache Alert 1');
});

describe('alerts snapshot cache over HTTP', () => {
	test('sets a stable ETag and honors If-None-Match with a bodyless 304', async () => {
		const first = await getAlerts();
		expect(first.status).toBe(200);
		const etag = first.headers['etag'];
		expect(etag).toBeTruthy();
		expect(first.headers['cache-control']).toBe('no-cache');
		expect(first.body.data.alerts).toHaveLength(1);

		const revalidated = await app
			.get('/api/v1/alerts')
			.set('Authorization', `Bearer ${jwtToken}`)
			.set('If-None-Match', etag);
		expect(revalidated.status).toBe(304);
		expect(revalidated.text ?? '').toBe('');
	});

	test('serves from cache within the TTL: direct DB writes are invisible', async () => {
		const before = await getAlerts();
		insertAlert('cache-alert-2', 'Cache Alert 2');
		const after = await getAlerts();

		// The cache cannot see a write that bypassed the BL — that is the point of the
		// test: it proves responses are truly served from the snapshot, not recomputed.
		expect(after.body.data.alerts).toHaveLength(before.body.data.alerts.length);
		expect(after.headers['etag']).toBe(before.headers['etag']);
	});

	test('a mutation through the API invalidates: the immediate refetch sees it', async () => {
		const before = await getAlerts();
		const etagBefore = before.headers['etag'];

		const silence = await app
			.patch('/api/v1/alerts/cache-alert-1/silence')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({});
		expect(silence.status).toBe(200);

		const after = await getAlerts();
		const silenced = after.body.data.alerts.find((a: { id: string }) => a.id === 'cache-alert-1');
		expect(silenced.isSilenced).toBe(true);
		expect(after.headers['etag']).not.toBe(etagBefore);
		// The recompute also finally surfaces the direct DB write the previous test
		// proved invisible — invalidation rebuilds from the source of truth.
		expect(after.body.data.alerts.map((a: { id: string }) => a.id)).toContain('cache-alert-2');
		// And the stale ETag no longer revalidates.
		const revalidated = await app
			.get('/api/v1/alerts')
			.set('Authorization', `Bearer ${jwtToken}`)
			.set('If-None-Match', etagBefore);
		expect(revalidated.status).toBe(200);
	});
	test('silencing an active alert does not rebuild the resolved list', async () => {
		// Warm the resolved snapshot, then count rebuilds across an active-only click.
		const warm = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);
		expect(warm.status).toBe(200);
		const rebuilds = vi.spyOn(ResolvedAlertRepository.prototype, 'getAllResolvedAlerts');
		const sinceRebuilds = vi.spyOn(ResolvedAlertRepository.prototype, 'getResolvedAlertsSince');

		const silence = await app
			.patch('/api/v1/alerts/cache-alert-1/unsilence')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({});
		expect(silence.status).toBe(200);
		const after = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);
		expect(after.status).toBe(200);
		expect(after.headers['etag']).toBe(warm.headers['etag']);
		expect(rebuilds).not.toHaveBeenCalled();
		expect(sinceRebuilds).not.toHaveBeenCalled();
		rebuilds.mockRestore();
		sinceRebuilds.mockRestore();
	});

	test('resolving an alert rebuilds both lists: the immediate refetch sees it on each side', async () => {
		await getAlerts(); // warm the active list after the previous test's click
		insertAlert('cache-alert-to-resolve', 'Cache Alert To Resolve');
		const activeBefore = await getAlerts();
		// Served from the warm cache: the direct insert is not visible yet.
		expect(activeBefore.body.data.alerts.map((a: AlertIdRow) => a.id)).not.toContain('cache-alert-to-resolve');
		const resolved = await app
			.post('/api/v1/alerts/bulk')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ action: 'resolve', ids: ['cache-alert-to-resolve'] });
		expect(resolved.status).toBe(200);
		expect(resolved.body.data.succeeded).toBe(1);
		const activeAfter = await getAlerts();
		expect(activeAfter.body.data.alerts.map((a: AlertIdRow) => a.id)).not.toContain('cache-alert-to-resolve');
		// A resolve moves an alert between the lists, so BOTH resolved lists drop: the
		// windowed read (hot list) and the parameterless one (archive, what "All time"
		// shows) are fresh at once. See AlertBL.invalidateResolved.
		const resolvedList = await app
			.get('/api/v1/alerts/resolved')
			.query({ sort: 'startsAt', dir: 'desc', limit: '100', from: new Date(Date.now() - 3600_000).toISOString() })
			.set('Authorization', `Bearer ${jwtToken}`);
		expect(resolvedList.body.data.alerts.map((a: AlertIdRow) => a.id)).toContain('cache-alert-to-resolve');
		const allTime = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);
		expect(allTime.body.data.alerts.map((a: AlertIdRow) => a.id)).toContain('cache-alert-to-resolve');
	});

	test('a comment on a resolved alert drops the hot list but only marks the archive stale', async () => {
		// Own alert, resolved here, so the test holds without the one before it.
		insertAlert('cache-alert-commented', 'Cache Alert Commented');
		const resolved = await app
			.post('/api/v1/alerts/bulk')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ action: 'resolve', ids: ['cache-alert-commented'] });
		expect(resolved.body.data.succeeded).toBe(1);
		// Date frozen (timers real, supertest needs them): the archive's refresh window
		// cannot elapse mid-sequence, so a rebuild below could only come from the write.
		vi.useFakeTimers({ toFake: ['Date'] });
		const archiveRebuilds = vi.spyOn(ResolvedAlertRepository.prototype, 'getAllResolvedAlerts');
		try {
			const hotQuery = {
				sort: 'startsAt',
				dir: 'desc',
				limit: '100',
				from: new Date(Date.now() - 3600_000).toISOString(),
			};
			const hotBefore = await app
				.get('/api/v1/alerts/resolved')
				.query(hotQuery)
				.set('Authorization', `Bearer ${jwtToken}`);
			const archiveBefore = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);
			expect(archiveBefore.body.data.alerts.map((a: AlertIdRow) => a.id)).toContain('cache-alert-commented');
			archiveRebuilds.mockClear();

			const commented = await app
				.post('/api/v1/alerts/cache-alert-commented/comments')
				.set('Authorization', `Bearer ${jwtToken}`)
				.send({ comment: 'Looked into it' });
			expect(commented.status).toBe(201);

			const hotAfter = await app
				.get('/api/v1/alerts/resolved')
				.query(hotQuery)
				.set('Authorization', `Bearer ${jwtToken}`);
			expect(hotAfter.headers['etag']).not.toBe(hotBefore.headers['etag']);
			// The archive is served as it was; its rebuild waits for the refresh window.
			const archiveAfter = await app.get('/api/v1/alerts/resolved').set('Authorization', `Bearer ${jwtToken}`);
			expect(archiveAfter.headers['etag']).toBe(archiveBefore.headers['etag']);
			expect(archiveRebuilds).not.toHaveBeenCalled();
		} finally {
			archiveRebuilds.mockRestore();
			vi.useRealTimers();
		}
	});

	test('a webhook does not invalidate: the snapshot is served until the refresh window passes', async () => {
		const before = await getAlerts();
		const posted = await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ id: 'cache-alert-webhook', alertName: 'From a webhook', tags: {} });
		expect(posted.status).toBe(200);

		// Nobody refetches on a webhook, so the poll right after it is served the copy
		// the server already holds — same ETag, no rebuild.
		const stale = await getAlerts();
		expect(stale.headers['etag']).toBe(before.headers['etag']);
		expect(stale.body.data.alerts.map((a: AlertIdRow) => a.id)).not.toContain('cache-alert-webhook');

		// Past the window, one more stale answer while the rebuild runs, then it is there.
		await new Promise((resolve) => setTimeout(resolve, 250));
		await getAlerts();
		await new Promise((resolve) => setImmediate(resolve));
		const fresh = await getAlerts();
		expect(fresh.body.data.alerts.map((a: AlertIdRow) => a.id)).toContain('cache-alert-webhook');
		expect(fresh.headers['etag']).not.toBe(before.headers['etag']);
	});
	test('a bulk action by query selects from a fresh view, not the stale-served snapshot', async () => {
		await getAlerts(); // warm the cache
		const posted = await app
			.post('/api/v1/alerts/custom')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ id: 'stale-bulk-target', alertName: 'Bulk target from a webhook', tags: {} });
		expect(posted.status).toBe(200);
		// A poll right after the webhook is still the stale copy (previous test proves it).
		// A user action must not be: "resolve everything matching" has to include this alert.
		const bulk = await app
			.post('/api/v1/alerts/bulk')
			.set('Authorization', `Bearer ${jwtToken}`)
			.send({ action: 'resolve', query: { search: 'bulk target from a webhook' } });
		expect(bulk.status).toBe(200);
		expect(bulk.body.data.matched).toBe(1);
		expect(bulk.body.data.succeeded).toBe(1);
		const after = await getAlerts();
		expect(after.body.data.alerts.map((a: AlertIdRow) => a.id)).not.toContain('stale-bulk-target');
	});
});
