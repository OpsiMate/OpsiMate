import Database from 'better-sqlite3';
import jwt from 'jsonwebtoken';
import { SuperTest, Test } from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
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
