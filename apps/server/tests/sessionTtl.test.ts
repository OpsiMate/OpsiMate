import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import { SuperTest, Test } from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { setupDB, setupExpressApp } from './setup';

// Operators share workstations across shifts, so a login lasts one shift (7h) by default,
// not a week: the next shift signs in as itself. The lifetime is auth.session_ttl /
// AUTH_SESSION_TTL, read at each signing, and every token the users API hands out —
// register, login, the one re-issued after a password change — carries it.

interface SessionClaims {
	iat: number;
	exp: number;
}

const lifetimeOf = (token: string): number => {
	const claims = jwt.decode(token) as SessionClaims;
	return claims.exp - claims.iat;
};

const HOUR = 3600;

describe('login session lifetime', () => {
	let db: Database.Database;
	let app: SuperTest<Test>;
	const ttlBefore = process.env.AUTH_SESSION_TTL;

	// The account every test logs in with, created here so each test also runs alone.
	// Registration is open only for the first account, so its token is kept for the test
	// that asserts on it.
	let registrationToken: string;

	beforeAll(async () => {
		db = await setupDB();
		app = await setupExpressApp(db);
		delete process.env.AUTH_SESSION_TTL;
		const registered = await app
			.post('/api/v1/users/register')
			.send({ username: 'shift1', fullName: 'Shift One', password: 'shift-password' });
		if (registered.status !== 201) throw new Error(`setup registration failed: ${registered.status}`);
		registrationToken = registered.body.token as string;
	});

	afterEach(() => {
		if (ttlBefore === undefined) delete process.env.AUTH_SESSION_TTL;
		else process.env.AUTH_SESSION_TTL = ttlBefore;
	});

	afterAll(() => {
		db.close();
	});

	test('register and login tokens expire 7 hours after they are issued', async () => {
		delete process.env.AUTH_SESSION_TTL;
		expect(lifetimeOf(registrationToken)).toBe(7 * HOUR);

		const login = await app.post('/api/v1/users/login').send({ identifier: 'shift1', password: 'shift-password' });
		expect(login.status).toBe(200);
		expect(lifetimeOf(login.body.token)).toBe(7 * HOUR);
	});

	test('a configured lifetime applies to the next login and to the token re-issued on a password change', async () => {
		process.env.AUTH_SESSION_TTL = '90m';
		const login = await app.post('/api/v1/users/login').send({ identifier: 'shift1', password: 'shift-password' });
		expect(login.status).toBe(200);
		expect(lifetimeOf(login.body.token)).toBe(90 * 60);

		process.env.AUTH_SESSION_TTL = '3600';
		const profile = await app
			.patch('/api/v1/users/profile')
			.set('Authorization', `Bearer ${login.body.token}`)
			.send({ fullName: 'Shift One', newPassword: 'shift-password-2' });
		expect(profile.status).toBe(200);
		expect(lifetimeOf(profile.body.data.token)).toBe(HOUR);
	});
});

// The Settings page's value: admins set how long a login lasts without touching the
// server, unless the deployment pins it in config.yml / AUTH_SESSION_TTL — then the page
// only shows it. Each change is audited, and applies to the next login.
describe('session settings API', () => {
	let db: Database.Database;
	let app: SuperTest<Test>;
	let token: string;
	const ttlBefore = process.env.AUTH_SESSION_TTL;

	const get = () => app.get('/api/v1/users/session-settings').set('Authorization', `Bearer ${token}`);
	const put = (body: object) =>
		app.put('/api/v1/users/session-settings').set('Authorization', `Bearer ${token}`).send(body);
	const login = () => app.post('/api/v1/users/login').send({ identifier: 'shift1', password: 'shift-password' });

	// The developer's shell may export AUTH_SESSION_TTL; it must not pin the setting here.
	beforeEach(() => {
		delete process.env.AUTH_SESSION_TTL;
	});

	beforeAll(async () => {
		delete process.env.AUTH_SESSION_TTL;
		db = await setupDB();
		app = await setupExpressApp(db);
		const registered = await app
			.post('/api/v1/users/register')
			.send({ username: 'shift1', fullName: 'Shift One', password: 'shift-password' });
		if (registered.status !== 201) throw new Error(`setup registration failed: ${registered.status}`);
		token = registered.body.token as string;
	});

	afterEach(() => {
		db.exec('DELETE FROM auth_settings');
	});

	afterAll(() => {
		if (ttlBefore === undefined) delete process.env.AUTH_SESSION_TTL;
		else process.env.AUTH_SESSION_TTL = ttlBefore;
		db.close();
	});

	test('starts at the 7h default, editable', async () => {
		const res = await get();
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({
			sessionTtl: '7h',
			sessionTtlSeconds: 7 * HOUR,
			source: 'default',
			updatedAt: null,
		});
	});

	test('a saved value is normalised, reported with its source, audited, and signs the next login', async () => {
		const saved = await put({ sessionTtl: ' 45 M ' });
		expect(saved.status).toBe(200);
		expect(saved.body.data).toMatchObject({ sessionTtl: '45m', sessionTtlSeconds: 45 * 60, source: 'database' });
		expect(typeof saved.body.data.updatedAt).toBe('string');
		expect((await get()).body.data.sessionTtl).toBe('45m');

		const audit = db
			.prepare(`SELECT details FROM audit_logs WHERE resource_type = 'SESSION' ORDER BY id DESC LIMIT 1`)
			.get() as { details: string };
		expect(audit.details).toBe('session_ttl: 7h (default) → 45m');

		expect(lifetimeOf((await login()).body.token)).toBe(45 * 60);

		// Seconds work too, and the change is recorded against the previous value.
		expect((await put({ sessionTtl: '3600' })).body.data).toMatchObject({
			sessionTtl: '3600',
			sessionTtlSeconds: HOUR,
		});
		expect(lifetimeOf((await login()).body.token)).toBe(HOUR);
	});

	test('an unusable value is refused with a readable reason and changes nothing', async () => {
		for (const bad of ['soon', '0', '1.5h', '7 fortnights', '1'.repeat(10)]) {
			const res = await put({ sessionTtl: bad });
			expect(res.status, bad).toBe(400);
			expect(res.body.error, bad).toMatch(/not a session length/);
		}
		expect((await put({})).status).toBe(400);
		expect((await get()).body.data.source).toBe('default');
	});

	test('a value pinned by the deployment is shown read-only and cannot be changed from the page', async () => {
		process.env.AUTH_SESSION_TTL = '12h';
		expect((await get()).body.data).toMatchObject({
			sessionTtl: '12h',
			sessionTtlSeconds: 12 * HOUR,
			source: 'config',
		});
		const res = await put({ sessionTtl: '1h' });
		expect(res.status).toBe(409);
		expect(res.body.error).toMatch(/AUTH_SESSION_TTL/);
		// The pinned value signs, whatever the page saved earlier.
		expect(lifetimeOf((await login()).body.token)).toBe(12 * HOUR);
	});

	test('a stored value that no longer parses counts as unset', async () => {
		db.prepare(
			`INSERT INTO auth_settings (id, session_ttl, updated_at) VALUES (1, 'whenever', '2026-01-01T00:00:00.000Z')`
		).run();
		expect((await get()).body.data).toMatchObject({ sessionTtl: '7h', source: 'default' });
		expect(lifetimeOf((await login()).body.token)).toBe(7 * HOUR);
	});

	test('only admins may read or change it', async () => {
		const viewer = await app
			.post('/api/v1/users')
			.set('Authorization', `Bearer ${token}`)
			.send({ username: 'viewer1', fullName: 'Viewer', password: 'viewer-password', role: 'viewer' });
		expect(viewer.status).toBe(201);
		const viewerLogin = await app
			.post('/api/v1/users/login')
			.send({ identifier: 'viewer1', password: 'viewer-password' });
		const viewerToken = viewerLogin.body.token as string;
		expect(
			(await app.get('/api/v1/users/session-settings').set('Authorization', `Bearer ${viewerToken}`)).status
		).toBe(403);
		expect(
			(
				await app
					.put('/api/v1/users/session-settings')
					.set('Authorization', `Bearer ${viewerToken}`)
					.send({ sessionTtl: '1h' })
			).status
		).toBe(403);
	});
});
