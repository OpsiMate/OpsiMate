import { AuditActionType, AuditResourceType, SessionSettings, UpdateSessionSettings, User } from '@OpsiMate/shared';
import { DEFAULT_SESSION_TTL, getConfiguredSessionTtl, parseSessionTtl, sessionTtlSeconds } from '../../config/config';
import { AuthSettingsRepository } from '../../dal/authSettingsRepository';
import { AuditBL } from '../audit/audit.bl';

// config.yml / AUTH_SESSION_TTL pin the session length: the page can only show it.
export class SessionSettingsManagedError extends Error {
	constructor() {
		super(
			'The session length is set in config.yml (auth.session_ttl) or the AUTH_SESSION_TTL environment variable on the server; change it there.'
		);
		this.name = 'SessionSettingsManagedError';
	}
}

export class SessionSettingsValidationError extends Error {
	constructor(value: string) {
		super(`"${value}" is not a session length. Use a number and a unit — 45m, 7h, 2d — or a number of seconds.`);
		this.name = 'SessionSettingsValidationError';
	}
}

// How long a login lasts, as the Settings page sees and sets it. Resolution, highest
// first: the deployment's config (env, then file) → the value saved on the page → 7h.
// Deployments that manage it centrally keep the page read-only; everyone else sets it
// in the UI, and it applies to the next login without a restart.
export class SessionSettingsBL {
	constructor(
		private readonly repo: AuthSettingsRepository,
		private readonly auditBL: AuditBL
	) {}

	// What the users API signs with.
	async resolveTtl(): Promise<string | number> {
		const configured = getConfiguredSessionTtl();
		if (configured) return configured.value;
		const saved = parseSessionTtl((await this.repo.getSettings()).session_ttl);
		return saved ?? DEFAULT_SESSION_TTL;
	}

	async getSettings(): Promise<SessionSettings> {
		const configured = getConfiguredSessionTtl();
		if (configured) return toSettings(configured.value, 'config', null);
		const row = await this.repo.getSettings();
		const saved = parseSessionTtl(row.session_ttl);
		// A stored value that no longer parses (an older format, a hand edit) counts as unset.
		if (saved === null) return toSettings(DEFAULT_SESSION_TTL, 'default', null);
		return toSettings(saved, 'database', row.updated_at);
	}

	async updateSettings(updates: UpdateSessionSettings, user?: User): Promise<SessionSettings> {
		if (getConfiguredSessionTtl()) throw new SessionSettingsManagedError();
		const parsed = parseSessionTtl(updates.sessionTtl);
		if (parsed === null) throw new SessionSettingsValidationError(updates.sessionTtl);
		const normalised = String(parsed);
		const saved = await this.repo.setSessionTtl(normalised, (current) => {
			this.auditBL.logActionInTransaction({
				actionType: AuditActionType.UPDATE,
				resourceType: AuditResourceType.SESSION,
				resourceId: 'session-settings',
				userId: user ? Number(user.id) : 0,
				userName: user?.fullName ?? 'unknown',
				resourceName: 'Login session length',
				details: `session_ttl: ${current.session_ttl ?? `${DEFAULT_SESSION_TTL} (default)`} → ${normalised}`,
			});
		});
		return toSettings(parsed, 'database', saved.updated_at);
	}
}

const toSettings = (
	ttl: string | number,
	source: SessionSettings['source'],
	updatedAt: string | null
): SessionSettings => ({
	sessionTtl: String(ttl),
	sessionTtlSeconds: sessionTtlSeconds(ttl),
	source,
	updatedAt,
});
