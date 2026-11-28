import { beforeAll, describe, expect, test } from 'vitest';
import { SuperTest, Test } from 'supertest';
import Database from 'better-sqlite3';
import { setupDB, setupExpressApp, setupUserWithToken } from './setup';
import { AlertHistoryRepository } from '../src/dal/alertHistoryRepository';
import { AlertHistoryEventType } from '@OpsiMate/shared';

// GET /alerts/:id/history is paged newest first (default 200, `before` = the previous
// page's nextBefore). A flapping alert has thousands of transitions; the drawer paints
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
		expect(res.body.data.nextBefore).toBe(entries[199].date);
		// Newest first throughout.
		for (let i = 1; i < entries.length; i++) {
			expect(Date.parse(entries[i - 1].date)).toBeGreaterThanOrEqual(Date.parse(entries[i].date));
		}
	});

	test('following nextBefore walks the whole timeline once, with no repeats and no gaps', async () => {
		const seen = new Set<string>();
		let before: string | null = null;
		let pages = 0;
		let total = 0;
		do {
			const res = await getHistory({ limit: '100', ...(before ? { before } : {}) });
			expect(res.status).toBe(200);
			const entries = res.body.data.data as HistoryEntry[];
			for (const entry of entries) {
				const key = `${entry.date}|${entry.description ?? ''}`;
				expect(seen.has(key)).toBe(false);
				seen.add(key);
			}
			total = res.body.data.total;
			before = res.body.data.nextBefore;
			pages++;
		} while (before);
		expect(seen.size).toBe(total);
		expect(pages).toBe(Math.ceil(total / 100));
	});

	test('a page past the end is empty with no cursor', async () => {
		const res = await getHistory({ before: '2025-01-01T00:00:00.000Z' });
		expect(res.status).toBe(200);
		expect(res.body.data.data).toEqual([]);
		expect(res.body.data.nextBefore).toBeNull();
	});

	test('a bad limit or cursor is a 400, not a 500', async () => {
		expect((await getHistory({ limit: '0' })).status).toBe(400);
		expect((await getHistory({ limit: '5000' })).status).toBe(400);
		expect((await getHistory({ before: 'yesterday' })).status).toBe(400);
	});
});
