import { beforeAll, describe, expect, test } from 'vitest';
import { Response, SuperTest, Test } from 'supertest';
import Database from 'better-sqlite3';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';
import { AlertHistoryRepository } from '../src/dal/alertHistoryRepository';
import { AlertHistoryEventType, decodeAlertHistoryCursor, encodeAlertHistoryCursor } from '@OpsiMate/shared';

// GET /alerts/:id/history is paged newest first (default 200, `cursor` = the previous
// page's nextCursor). A flapping alert has thousands of transitions; the drawer paints
// one page at once and asks for older ones on demand. Counts and order are asserted,
// never elapsed time.

interface HistoryEntry {
	date: string;
	description?: string;
}

let app: SuperTest<Test>;
let db: Database.Database;
let jwtToken: string;

const EVENTS = 450;

const getHistory = (params: Record<string, string> = {}) =>
	app.get('/api/v1/alerts/flappy/history').query(params).set('Authorization', `Bearer ${jwtToken}`);

beforeAll(async () => {
	db = await setupDB();
	app = await setupExpressApp(db);
	jwtToken = await setupUserWithToken(app);
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO alerts (id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, is_dismissed)
		 VALUES ('flappy', 'firing', '{}', ?, ?, 'https://example.com/flappy', 'Flappy', 'Summary', NULL, 0)`
	).run(now, now);
	// Distinct instants a minute apart, so the cursor never lands inside a tie.
	const insert = db.prepare(
		`INSERT INTO alert_history_events (alert_id, event_type, actor_name, description, created_at) VALUES (?, ?, ?, ?, ?)`
	);
	const base = Date.parse('2026-01-01T00:00:00.000Z');
	for (let i = 0; i < EVENTS; i++) {
		insert.run(
			'flappy',
			AlertHistoryEventType.COMMENT_ADDED,
			'tester',
			`event ${i}`,
			new Date(base + i * 60_000).toISOString()
		);
	}
	// The repository is the app's writer; one event through it proves the two agree on format.
	await new AlertHistoryRepository(db).recordEvent({
		alertId: 'flappy',
		eventType: AlertHistoryEventType.SILENCED,
		actorName: 'tester',
		description: 'latest',
	});
});

describe('alert history paging', () => {
	test('the default read is the newest page of 200 with a cursor and the total', async () => {
		const res = await getHistory();
		expect(res.status).toBe(200);
		const entries = res.body.data.data as HistoryEntry[];
		expect(entries).toHaveLength(200);
		expect(entries[0].description).toBe('latest');
		// The trigger's "started firing" row and the synthetic update entry join the events.
		expect(res.body.data.total).toBeGreaterThanOrEqual(EVENTS + 1);
		expect(typeof res.body.data.nextCursor).toBe('string');
		// Newest first throughout.
		for (let i = 1; i < entries.length; i++) {
			expect(Date.parse(entries[i - 1].date)).toBeGreaterThanOrEqual(Date.parse(entries[i].date));
		}
	});

	test('following nextCursor walks the whole timeline once, with no repeats and no gaps', async () => {
		const seen = new Set<string>();
		let cursor: string | null = null;
		let pages = 0;
		let total: number;
		do {
			const res: Response = await getHistory({ limit: '100', ...(cursor ? { cursor } : {}) });
			expect(res.status).toBe(200);
			const entries = res.body.data.data as HistoryEntry[];
			for (const entry of entries) {
				const key = `${entry.date}|${entry.description ?? ''}`;
				expect(seen.has(key)).toBe(false);
				seen.add(key);
			}
			total = res.body.data.total;
			cursor = res.body.data.nextCursor;
			pages++;
		} while (cursor);
		expect(seen.size).toBe(total);
		expect(pages).toBe(Math.ceil(total / 100));
	});

	test('a page past the end is empty with no cursor', async () => {
		const res = await getHistory({
			cursor: encodeAlertHistoryCursor({ before: '2025-01-01T00:00:00.000Z', skip: 0 }),
		});
		expect(res.status).toBe(200);
		expect(res.body.data.data).toEqual([]);
		expect(res.body.data.nextCursor).toBeNull();
	});

	test('a page boundary inside a run of same-millisecond entries loses none of them', async () => {
		// Five distinct events written in the same millisecond, paged one at a time.
		const instant = '2026-06-01T00:00:00.000Z';
		const insert = db.prepare(
			`INSERT INTO alert_history_events (alert_id, event_type, actor_name, description, created_at) VALUES (?, ?, ?, ?, ?)`
		);
		db.prepare(
			`INSERT INTO alerts (id, status, tags, starts_at, updated_at, alert_url, alert_name, summary, runbook_url, is_dismissed)
			 VALUES ('tied', 'firing', '{}', ?, ?, 'https://example.com/tied', 'Tied', 'Summary', NULL, 0)`
		).run(instant, instant);
		for (let i = 0; i < 5; i++)
			insert.run('tied', AlertHistoryEventType.COMMENT_ADDED, 'tester', `tied ${i}`, instant);
		const seen: string[] = [];
		let cursor: string | null = null;
		do {
			const res: Response = await app
				.get('/api/v1/alerts/tied/history')
				.query({ limit: '1', ...(cursor ? { cursor } : {}) })
				.set('Authorization', `Bearer ${jwtToken}`);
			expect(res.status).toBe(200);
			seen.push(...(res.body.data.data as HistoryEntry[]).map((e) => e.description ?? ''));
			cursor = res.body.data.nextCursor;
		} while (cursor);
		expect(seen.filter((d) => d.startsWith('tied '))).toHaveLength(5);
		expect(new Set(seen).size).toBe(seen.length);
	});

	test('a bad limit or cursor is a 400, not a 500', async () => {
		expect((await getHistory({ limit: '0' })).status).toBe(400);
		expect((await getHistory({ limit: '5000' })).status).toBe(400);
		expect((await getHistory({ cursor: 'yesterday' })).status).toBe(400);
	});
});

interface CursorPayload {
	b?: unknown;
	s?: unknown;
}

interface BadCursorCase {
	name: string;
	text: string;
}

const encodePayload = (payload: CursorPayload): string =>
	Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');

describe('decodeAlertHistoryCursor', () => {
	test('round-trips a cursor the encoder wrote', () => {
		const cursor = { before: '2026-01-01T00:00:00.000Z', skip: 3 };
		expect(decodeAlertHistoryCursor(encodeAlertHistoryCursor(cursor))).toEqual(cursor);
		expect(decodeAlertHistoryCursor(encodeAlertHistoryCursor({ ...cursor, skip: 0 }))).toEqual({
			...cursor,
			skip: 0,
		});
	});

	const badCases: BadCursorCase[] = [
		{ name: 'an empty string', text: '' },
		{ name: 'text that is not base64url', text: '!!!not-base64url!!!' },
		{ name: 'base64url of non-JSON', text: Buffer.from('not json', 'utf8').toString('base64url') },
		{ name: 'JSON without b', text: encodePayload({ s: 0 }) },
		{ name: 'JSON without s', text: encodePayload({ b: '2026-01-01T00:00:00.000Z' }) },
		{ name: 'a b that is not a parseable date', text: encodePayload({ b: 'not-a-date', s: 0 }) },
		{ name: 'a negative s', text: encodePayload({ b: '2026-01-01T00:00:00.000Z', s: -1 }) },
		{ name: 'a fractional s', text: encodePayload({ b: '2026-01-01T00:00:00.000Z', s: 1.5 }) },
		{ name: 'a string s', text: encodePayload({ b: '2026-01-01T00:00:00.000Z', s: '2' }) },
	];

	test.each(badCases)('returns null for $name', ({ text }) => {
		expect(decodeAlertHistoryCursor(text)).toBeNull();
	});
});
