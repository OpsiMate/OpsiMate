import Database from 'better-sqlite3';
import { SuperTest, Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';
import { Alert, AlertSeverity, AlertStatus, computeAlertRedState } from '@OpsiMate/shared';

const alertRow = (overrides: Partial<Alert>): Alert => ({
	id: 'x',
	alertName: 'x',
	status: AlertStatus.FIRING,
	severity: AlertSeverity.EMERGENCY,
	type: 'Custom',
	tags: {},
	startsAt: '2026-12-30T08:00:00.000Z',
	updatedAt: '2026-12-30T08:00:00.000Z',
	isSilenced: false,
	alertUrl: '',
	createdAt: '2026-12-30T08:00:00.000Z',
	...overrides,
});

// The shared computation itself, on rows the database can hold.
describe('computeAlertRedState', () => {
	test('orders by the parsed instant, puts unknown start times last, never throws on them', () => {
		const offset = alertRow({ id: 'offset', startsAt: '2026-12-30T10:00:00+03:00' }); // 07:00Z
		const later = alertRow({ id: 'later', startsAt: '2026-12-30T09:00:00.000Z' });
		const unknown = alertRow({ id: 'unknown', startsAt: null as unknown as string });
		const state = computeAlertRedState([later, unknown, offset]);
		expect(state.alerts.map((a) => a.id)).toEqual(['offset', 'later', 'unknown']);
		expect(state.since).toBe('2026-12-30T10:00:00+03:00');
		expect(computeAlertRedState([unknown]).since).toBeNull();
	});

	test('silenced and muted emergencies do not count; other severities never do', () => {
		const state = computeAlertRedState([
			alertRow({ id: 'silenced', isSilenced: true }),
			alertRow({ id: 'muted', isMuted: true }),
			alertRow({ id: 'critical', severity: AlertSeverity.CRITICAL }),
		]);
		expect(state).toEqual({ active: false, count: 0, alerts: [], since: null });
	});
});

interface RedStateBody {
	active: boolean;
	count: number;
	alerts: Array<{ id: string; alertName: string; startsAt: string }>;
	since: string | null;
}

// GET /alerts/red-state: on while an emergency alert is firing and not silenced.
describe('GET /api/v1/alerts/red-state', () => {
	let app: SuperTest<Test>;
	let db: Database.Database;
	let token: string;

	const get = async (): Promise<RedStateBody> => {
		const res = await app.get('/api/v1/alerts/red-state').set('Authorization', `Bearer ${token}`);
		expect(res.status).toBe(200);
		return res.body.data as RedStateBody;
	};
	const post = (payload: Record<string, unknown>) =>
		app.post('/api/v1/alerts/custom').set('Authorization', `Bearer ${token}`).send(payload);

	beforeAll(async () => {
		db = await setupDB();
		app = await setupExpressApp(db);
		token = await setupUserWithToken(app);
	});

	afterAll(() => db.close());

	test('needs credentials', async () => {
		expect((await app.get('/api/v1/alerts/red-state')).status).toBe(401);
	});

	test('is off with only critical alerts, on with an emergency, off again once it is silenced or resolved', async () => {
		expect(
			await post({ id: 'rs-crit', status: 'firing', alertName: 'Disk full', severity: 'critical', tags: {} })
		).toMatchObject({ status: 200 });
		expect(await get()).toEqual({ active: false, count: 0, alerts: [], since: null });

		const startsAt = '2026-12-30T08:00:00.000Z';
		expect(
			await post({
				id: 'rs-em-1',
				status: 'firing',
				alertName: 'Site down',
				severity: 'emergency',
				tags: {},
				startsAt,
			})
		).toMatchObject({ status: 200 });
		// Synonyms reach it too.
		expect(
			await post({
				id: 'rs-em-2',
				status: 'firing',
				alertName: 'DB fatal',
				severity: 'FATAL',
				tags: {},
				startsAt: '2026-12-30T08:05:00.000Z',
			})
		).toMatchObject({ status: 200 });
		let state = await get();
		expect(state.active).toBe(true);
		expect(state.count).toBe(2);
		expect(state.alerts.map((a) => a.id)).toEqual(['rs-em-1', 'rs-em-2']);
		expect(state.since).toBe(startsAt);

		// Silencing is the escape hatch.
		const silenced = await app
			.patch('/api/v1/alerts/rs-em-1/silence')
			.set('Authorization', `Bearer ${token}`)
			.send({});
		expect(silenced.status).toBe(200);
		state = await get();
		expect(state.count).toBe(1);
		expect(state.alerts[0].id).toBe('rs-em-2');
		expect(state.since).toBe('2026-12-30T08:05:00.000Z');

		// Resolving the other ends it.
		expect(
			await post({ id: 'rs-em-2', status: 'resolved', alertName: 'DB fatal', severity: 'fatal', tags: {} })
		).toMatchObject({ status: 200 });
		expect(await get()).toEqual({ active: false, count: 0, alerts: [], since: null });
	});
});
