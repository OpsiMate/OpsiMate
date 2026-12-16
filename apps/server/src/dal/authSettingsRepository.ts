import Database from 'better-sqlite3';
import { runAsync } from './db';

// Singleton login-session settings row saved from the Settings page (same pattern as
// ldap_config / ai_config): one org-wide record, id pinned to 1. session_ttl is the value
// as the admin wrote it ("7h", "45m", "3600"); NULL means the page never set it.

export interface AuthSettingsRow {
	session_ttl: string | null;
	updated_at: string | null;
}

const EMPTY_ROW: AuthSettingsRow = { session_ttl: null, updated_at: null };

export class AuthSettingsRepository {
	constructor(private db: Database.Database) {}

	initAuthSettingsTable(): Promise<void> {
		return runAsync(() => {
			this.db.exec(`
				CREATE TABLE IF NOT EXISTS auth_settings (
					id INTEGER PRIMARY KEY CHECK (id = 1),
					session_ttl TEXT,
					updated_at TEXT
				);
			`);
		});
	}

	getSettings(): Promise<AuthSettingsRow> {
		return runAsync(
			() =>
				(this.db.prepare(`SELECT session_ttl, updated_at FROM auth_settings WHERE id = 1`).get() as
					AuthSettingsRow | undefined) ?? EMPTY_ROW
		);
	}

	// Write in ONE transaction with whatever the callback does alongside (the audit row),
	// so a change is never saved without being recorded, nor recorded without being saved.
	// The callback is synchronous (better-sqlite3); whatever it throws rolls everything back.
	setSessionTtl(sessionTtl: string, inTransaction: (current: AuthSettingsRow) => void): Promise<AuthSettingsRow> {
		return runAsync(() => {
			const run = this.db.transaction(() => {
				const current =
					(this.db.prepare(`SELECT session_ttl, updated_at FROM auth_settings WHERE id = 1`).get() as
						AuthSettingsRow | undefined) ?? EMPTY_ROW;
				inTransaction(current);
				const updatedAt = new Date().toISOString();
				this.db
					.prepare(
						`INSERT INTO auth_settings (id, session_ttl, updated_at)
						 VALUES (1, ?, ?)
						 ON CONFLICT(id) DO UPDATE SET
							session_ttl = excluded.session_ttl,
							updated_at = excluded.updated_at`
					)
					.run(sessionTtl, updatedAt);
				return { session_ttl: sessionTtl, updated_at: updatedAt };
			});
			return run();
		});
	}
}
