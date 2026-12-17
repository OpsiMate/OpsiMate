import * as yaml from 'js-yaml';
import * as fs from 'fs';
import { Logger } from '@OpsiMate/shared';

const logger = new Logger('config/config');

// Which directory groups grant which OpsiMate role. Entries are full group DNs
// (cn=ops,ou=groups,dc=example,dc=com) or bare group names (ops); matching is
// case-insensitive. The highest matching role wins: admin > editor > operation > viewer.
export interface LdapRoleMapping {
	admin?: string[];
	editor?: string[];
	operation?: string[];
	viewer?: string[];
}

export interface LdapTlsConfig {
	// Verify the server certificate. Leave on; turn off only for a lab.
	rejectUnauthorized?: boolean;
	// Path to a PEM CA bundle for a private CA.
	ca_file?: string;
	// The PEM itself (set from the Settings page, where there is no file to point at).
	ca?: string;
}

// Directory login. Users sign in with their username or email and directory password;
// the account is created in OpsiMate on first login, with the role from role_mapping.
export interface LdapConfig {
	enabled: boolean;
	// ldap://host:389 or ldaps://host:636
	url?: string;
	// Upgrade an ldap:// connection with StartTLS before binding.
	start_tls?: boolean;
	// Service account used to look users up. Omit both for an anonymous search.
	bind_dn?: string;
	bind_password?: string;
	// Where users live, and how to find one by what was typed at login (a username or
	// an email).
	search_base?: string;
	// {{login}} is replaced by the (escaped) typed value; {{email}} is its old name and
	// means the same. Default: (|(<username_attribute>={{login}})(<email_attribute>={{login}}))
	search_filter?: string;
	username_attribute?: string; // default: uid (sAMAccountName on Active Directory)
	email_attribute?: string; // default: mail
	name_attribute?: string; // default: displayName (falls back to cn)
	// Groups: read from the user's memberOf attribute, and/or searched for.
	groups_attribute?: string; // default: memberOf
	group_search_base?: string;
	// {{dn}} is replaced by the (escaped) user DN. Default: (member={{dn}})
	group_search_filter?: string;
	role_mapping?: LdapRoleMapping;
	// Role for a directory user in none of the mapped groups. Omit to refuse them.
	default_role?: 'admin' | 'editor' | 'viewer' | 'operation';
	timeout_ms?: number; // default: 5000
	// Failed directory logins per email before OpsiMate stops asking the directory for
	// 15 minutes (protects the account from the directory's own lockout). 0 = no limit,
	// for directories without a lockout policy. Default: 5.
	login_max_failures?: number;
	tls?: LdapTlsConfig;
}

export interface OpsimateConfig {
	server: {
		port: number;
		host: string;
	};
	database: {
		path: string;
	};
	security: {
		private_keys_path: string;
		api_token: string;
	};
	mailer?: {
		enabled: boolean;
		host?: string;
		port?: number;
		secure?: boolean;
		from?: string;
		replyTo?: string;
		mailLinkBaseUrl?: string;
		templates?: {
			welcomeTemplate?: {
				subject?: string;
				content?: string;
			};
		};
		auth?: {
			user: string;
			pass: string;
		};
		tls?: {
			rejectUnauthorized: boolean;
		};
	};
	ldap?: LdapConfig;
	alerts?: {
		// How many days of resolved alerts the server keeps in its hot, per-request cache.
		// Resolved alerts older than this are still stored and still served, from a
		// separate archive cache. A click on the live page never drops that archive
		// (only a resolve, unresolve or delete does); when it is merely stale it is
		// rebuilt in the background, and only a cold or TTL-expired archive is rebuilt
		// on the request that needs it. 0 = keep every resolved alert hot (the pre-0.1.10
		// behaviour). Env: ALERTS_RESOLVED_WINDOW_DAYS wins.
		resolved_window_days?: number;
	};
	login?: {
		// Typing a name without "@" at login means <name>@<this domain>, so people need not
		// type their full address every time. One domain per installation. Env:
		// LOGIN_DEFAULT_EMAIL_DOMAIN. Unset = login takes the full email only.
		default_email_domain?: string;
	};
	auth?: {
		// How long a login stays valid before the person has to sign in again. Operators
		// share workstations across shifts, so the default is one shift (7h) rather than
		// the week it used to be: the next shift signs in as itself and its actions are
		// attributed to the right person. A string is <number><unit> with unit s, m, h or
		// d; a bare number is seconds. Env: AUTH_SESSION_TTL wins. Either pins the value:
		// the Settings page then shows it read-only. Unset, an admin sets it on the page.
		session_ttl?: string | number;
	};
}

let cachedConfig: OpsimateConfig | null = null;

export function loadConfig(): OpsimateConfig {
	if (cachedConfig) {
		return cachedConfig;
	}

	const configPath: string | null = process.env.CONFIG_FILE || null;

	if (!configPath || !fs.existsSync(configPath)) {
		logger.warn(`Config file not found starting from ${process.cwd()}, using defaults`);
		const defaultConfig = getDefaultConfig();
		defaultConfig.ldap = resolveLdapConfig(undefined);
		ldapManagedByConfig = hasLdapEnv();
		cachedConfig = defaultConfig;
		return defaultConfig;
	}

	logger.info(`Loading config from: ${configPath}`);
	const configFile = fs.readFileSync(configPath, 'utf8');
	const config = yaml.load(configFile) as OpsimateConfig;

	// Validate required fields
	if (!config.server?.port || !config.database?.path || !config.security?.private_keys_path) {
		logger.error('Invalid config file: missing required fields');
		throw new Error(`Invalid config file: ${configPath}`);
	}

	// Set default mailer config if not provided
	if (!config.mailer) {
		config.mailer = { enabled: false };
	}

	// Ensure mailer is properly configured if enabled
	if (config.mailer.enabled) {
		if (!config.mailer.host || !config.mailer.port || !config.mailer.auth?.user || !config.mailer.auth?.pass) {
			logger.warn('Mailer is enabled but SMTP configuration is incomplete. Email features will be disabled.');
			config.mailer.enabled = false;
		}
	}

	// A bare `ldap:` (YAML null) is not a configuration.
	ldapManagedByConfig = config.ldap != null || hasLdapEnv();
	config.ldap = resolveLdapConfig(config.ldap);

	cachedConfig = config;
	logger.info(`Configuration loaded from ${configPath}`);
	return config;
}

function getDefaultConfig(): OpsimateConfig {
	return {
		server: {
			port: 3001,
			host: process.env.SERVER_HOST || '0.0.0.0',
		},
		database: {
			path: '../../data/database/opsimate.db',
		},
		security: {
			private_keys_path: '../../data/private-keys',
			api_token: process.env.API_TOKEN || 'opsimate',
		},
		mailer: {
			enabled: process.env.EMAIL_ENABLED === 'true',
			host: process.env.SMTP_HOST || undefined,
			port: process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : undefined,
			from: process.env.SMTP_FROM || undefined,
			mailLinkBaseUrl: process.env.APP_BASE_URL || undefined,
			auth: {
				user: process.env.SMTP_USER || '',
				pass: process.env.SMTP_PASS || '',
			},
		},
	};
}

// Helper function to get individual config sections
export function getServerConfig() {
	return loadConfig().server;
}

export function getDatabaseConfig() {
	return loadConfig().database;
}

export function getSecurityConfig() {
	return loadConfig().security;
}

export const DEFAULT_RESOLVED_WINDOW_DAYS = 30;
// Logged once per process: getAlertsConfig runs on every resolved read.
let warnedResolvedWindow = false;

export interface AlertsConfig {
	resolvedWindowDays: number;
}

// The alerts section with its defaults applied; the environment overrides the file.
export function getAlertsConfig(): AlertsConfig {
	const fromEnv = process.env.ALERTS_RESOLVED_WINDOW_DAYS;
	const fromFile = loadConfig().alerts?.resolved_window_days;
	const raw = fromEnv !== undefined && fromEnv !== '' ? Number(fromEnv) : fromFile;
	if (raw === undefined || (Number.isInteger(raw) && raw >= 0)) {
		return { resolvedWindowDays: raw ?? DEFAULT_RESOLVED_WINDOW_DAYS };
	}
	if (!warnedResolvedWindow) {
		warnedResolvedWindow = true;
		logger.warn(
			`alerts.resolved_window_days must be a non-negative integer (got ${JSON.stringify(raw)}); using ${DEFAULT_RESOLVED_WINDOW_DAYS}`
		);
	}
	return { resolvedWindowDays: DEFAULT_RESOLVED_WINDOW_DAYS };
}

export function getMailerConfig() {
	return loadConfig().mailer;
}

export const DEFAULT_SESSION_TTL = '7h';
// <number><unit>, unit s/m/h/d — the subset of jsonwebtoken's expiresIn strings that
// reads the same to everyone. A bare number is seconds. The digit count is bounded
// because the signer is not forgiving past what it accepts: a 300-digit number of
// seconds converts to Infinity and a 100+ character duration string is refused, and
// either would turn every login into a 500 instead of the warning and fallback below.
const MAX_TTL_DIGITS = 9;
const SESSION_TTL_PATTERN = new RegExp(`^(\\d{1,${MAX_TTL_DIGITS}})\\s*([smhd])$`, 'i');
const SESSION_TTL_SECONDS_PATTERN = new RegExp(`^\\d{1,${MAX_TTL_DIGITS}}$`);
// Logged once per process: getSessionTtl runs on every login.
let warnedSessionTtl = false;

// A session length as jsonwebtoken's expiresIn takes it — "7h" or a number of seconds —
// or null when the value is unusable. One parser for every source (config file,
// environment, Settings page), so they can never disagree on what is valid.
export function parseSessionTtl(raw: unknown): string | number | null {
	if (typeof raw === 'number') {
		return Number.isSafeInteger(raw) && raw > 0 && raw < 10 ** MAX_TTL_DIGITS ? raw : null;
	}
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (SESSION_TTL_SECONDS_PATTERN.test(trimmed) && Number(trimmed) > 0) return Number(trimmed);
	const match = SESSION_TTL_PATTERN.exec(trimmed);
	if (match && Number(match[1]) > 0) return `${Number(match[1])}${match[2].toLowerCase()}`;
	return null;
}

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

// A parsed session length in seconds.
export function sessionTtlSeconds(ttl: string | number): number {
	if (typeof ttl === 'number') return ttl;
	const match = SESSION_TTL_PATTERN.exec(ttl);
	return match ? Number(match[1]) * UNIT_SECONDS[match[2].toLowerCase()] : Number(ttl);
}

export interface ConfiguredSessionTtl {
	value: string | number;
	source: 'env' | 'file';
}

// The session length the deployment pins — AUTH_SESSION_TTL, else the file's
// auth.session_ttl — or null when neither is set (the Settings page then decides). An
// unusable value is logged once and counts as not set, so a typo in config.yml shortens
// nobody's session to zero and lengthens nobody's to a week.
export function getConfiguredSessionTtl(): ConfiguredSessionTtl | null {
	const fromEnv = process.env.AUTH_SESSION_TTL;
	const fromFile = loadConfig().auth?.session_ttl;
	const [raw, source]: [unknown, 'env' | 'file'] =
		fromEnv !== undefined && fromEnv.trim() !== '' ? [fromEnv.trim(), 'env'] : [fromFile, 'file'];
	if (raw === undefined || raw === null) return null;
	const value = parseSessionTtl(raw);
	if (value !== null) return { value, source };
	if (!warnedSessionTtl) {
		warnedSessionTtl = true;
		logger.warn(
			`auth.session_ttl must be a positive number of seconds or <number><s|m|h|d> (got ${JSON.stringify(raw)}); ignoring it`
		);
	}
	return null;
}

// The pinned session length, or the default. The Settings page's value is layered in by
// SessionSettingsBL, which is what the users API signs with.
export function getSessionTtl(): string | number {
	return getConfiguredSessionTtl()?.value ?? DEFAULT_SESSION_TTL;
}

export function isEmailEnabled(): boolean {
	const mailerConfig = getMailerConfig();
	return mailerConfig?.enabled === true;
}

export function getLdapConfig(): LdapConfig {
	return loadConfig().ldap ?? { enabled: false };
}

// The domain appended to a login name typed without "@", or null when the feature is
// off. config.yml first, then LOGIN_DEFAULT_EMAIL_DOMAIN; a leading "@" is tolerated.
export function getLoginDefaultEmailDomain(): string | null {
	const raw = loadConfig().login?.default_email_domain ?? process.env.LOGIN_DEFAULT_EMAIL_DOMAIN;
	const domain = raw?.trim().replace(/^@/, '').toLowerCase();
	return domain ? domain : null;
}

const LDAP_ROLES = ['admin', 'editor', 'operation', 'viewer'] as const;
type LdapRole = (typeof LDAP_ROLES)[number];

const envList = (value: string | undefined): string[] | undefined =>
	value === undefined
		? undefined
		: value
				.split(/[;|]/)
				.map((entry) => entry.trim())
				.filter(Boolean);

// The ldap section from config.yml, with LDAP_* environment variables layered on top
// (the Docker / Helm way to configure it), validated. An enabled but incomplete
// section is switched off with a warning rather than failing the boot: the local
// login keeps working and the log says what is missing.
// The search filter default before usernames. Installations that saved LDAP settings
// through the page (which always sent the filter it showed) have it stored as an explicit
// filter, and a config file may carry it copied from the old example; read back as a
// choice it would keep every login email-only. It is the default, not an override, and
// wherever settings are read it is dropped so the current default applies.
export const LEGACY_DEFAULT_SEARCH_FILTER = '(mail={{email}})';
export const isLegacyDefaultSearchFilter = (filter: unknown): boolean =>
	typeof filter === 'string' && filter.trim() === LEGACY_DEFAULT_SEARCH_FILTER;

export function resolveLdapConfig(fromFile: LdapConfig | undefined): LdapConfig {
	const env = process.env;
	const ldap: LdapConfig = { ...(fromFile ?? { enabled: false }) };
	// YAML may carry "true"/"false" as strings; only a real true (or "true") enables.
	ldap.enabled = (ldap.enabled as unknown) === true || (ldap.enabled as unknown) === 'true';
	if (env.LDAP_ENABLED !== undefined) ldap.enabled = env.LDAP_ENABLED === 'true';
	if (env.LDAP_URL) ldap.url = env.LDAP_URL;
	if (env.LDAP_START_TLS !== undefined) ldap.start_tls = env.LDAP_START_TLS === 'true';
	if (env.LDAP_BIND_DN) ldap.bind_dn = env.LDAP_BIND_DN;
	if (env.LDAP_BIND_PASSWORD) ldap.bind_password = env.LDAP_BIND_PASSWORD;
	if (env.LDAP_SEARCH_BASE) ldap.search_base = env.LDAP_SEARCH_BASE;
	// YAML's empty value (`search_filter:`) is null: no filter. The old default copied
	// from the file is the default, not an override. An environment value is a choice
	// made now and stands as written — "(mail={{email}})" there means email-only.
	const fileFilter = ldap.search_filter as unknown;
	if (
		fileFilter === null ||
		(typeof fileFilter === 'string' && fileFilter.trim() === '') ||
		isLegacyDefaultSearchFilter(fileFilter)
	) {
		delete ldap.search_filter;
	}
	if (env.LDAP_SEARCH_FILTER) ldap.search_filter = env.LDAP_SEARCH_FILTER;
	if (env.LDAP_USERNAME_ATTRIBUTE) ldap.username_attribute = env.LDAP_USERNAME_ATTRIBUTE;
	if (env.LDAP_EMAIL_ATTRIBUTE) ldap.email_attribute = env.LDAP_EMAIL_ATTRIBUTE;
	if (env.LDAP_NAME_ATTRIBUTE) ldap.name_attribute = env.LDAP_NAME_ATTRIBUTE;
	if (env.LDAP_GROUPS_ATTRIBUTE) ldap.groups_attribute = env.LDAP_GROUPS_ATTRIBUTE;
	if (env.LDAP_GROUP_SEARCH_BASE) ldap.group_search_base = env.LDAP_GROUP_SEARCH_BASE;
	if (env.LDAP_GROUP_SEARCH_FILTER) ldap.group_search_filter = env.LDAP_GROUP_SEARCH_FILTER;
	if (env.LDAP_TIMEOUT_MS) ldap.timeout_ms = Number(env.LDAP_TIMEOUT_MS);
	if (env.LDAP_LOGIN_MAX_FAILURES) ldap.login_max_failures = Number(env.LDAP_LOGIN_MAX_FAILURES);
	if (env.LDAP_TLS_REJECT_UNAUTHORIZED !== undefined) {
		ldap.tls = { ...ldap.tls, rejectUnauthorized: env.LDAP_TLS_REJECT_UNAUTHORIZED !== 'false' };
	}
	if (env.LDAP_TLS_CA_FILE) ldap.tls = { ...ldap.tls, ca_file: env.LDAP_TLS_CA_FILE };
	// Group lists: LDAP_ROLE_ADMIN_GROUPS="cn=ops,ou=groups,dc=x;sre" (; or | separated —
	// DNs contain commas).
	const mapping: LdapRoleMapping = {};
	for (const role of LDAP_ROLES) {
		// A single group written as a string instead of a list is still one group.
		const fromYaml: unknown = ldap.role_mapping?.[role];
		if (typeof fromYaml === 'string') mapping[role] = [fromYaml];
		else if (Array.isArray(fromYaml)) mapping[role] = fromYaml.map(String);
	}
	for (const role of LDAP_ROLES) {
		const groups = envList(env[`LDAP_ROLE_${role.toUpperCase()}_GROUPS`]);
		if (groups) mapping[role] = groups;
	}
	ldap.role_mapping = mapping;
	if (env.LDAP_DEFAULT_ROLE) ldap.default_role = env.LDAP_DEFAULT_ROLE as LdapRole;
	// A blank attribute name means "the default", not an attribute called ""; stray
	// spaces around a name are not part of it.
	for (const key of ['username_attribute', 'email_attribute', 'name_attribute', 'groups_attribute'] as const) {
		if (typeof ldap[key] !== 'string') continue;
		const trimmed = ldap[key].trim();
		if (trimmed === '') delete ldap[key];
		else ldap[key] = trimmed;
	}

	if (!ldap.enabled) return ldap;
	const problems = validateLdapConfig(ldap);
	if (problems.length > 0) {
		logger.warn(`LDAP login is enabled but misconfigured — disabled. Missing/invalid: ${problems.join(', ')}`);
		return { ...ldap, enabled: false };
	}
	if (/^ldap:\/\//i.test(ldap.url ?? '') && !ldap.start_tls) {
		logger.warn('LDAP login uses ldap:// without start_tls: passwords cross the network unencrypted');
	}
	return ldap;
}

// An LDAP attribute description (RFC 4512): a name (`mail`, `sAMAccountName`) or a
// numeric OID (`0.9.2342.19200300.100.1.3`), with optional `;option`s (`cn;lang-en`).
const ATTRIBUTE_DESCRIPTION = /^(?:[A-Za-z][A-Za-z0-9-]*|\d+(?:\.\d+)*)(?:;[A-Za-z0-9-]+)*$/;
const isAttributeDescription = (value: string): boolean => ATTRIBUTE_DESCRIPTION.test(value.trim());

// What stops this LDAP config from working, as short field notes; empty = usable.
// Shared by config.yml / env loading and the Settings page.
export function validateLdapConfig(ldap: LdapConfig): string[] {
	const mapping = ldap.role_mapping ?? {};
	const problems: string[] = [];
	if (!ldap.url || !/^ldaps?:\/\//i.test(ldap.url)) problems.push('url (ldap:// or ldaps://)');
	if (!ldap.search_base) problems.push('search_base');
	for (const key of ['username_attribute', 'email_attribute', 'name_attribute', 'groups_attribute'] as const) {
		const value = ldap[key];
		// Blank means the default (see resolveLdapConfig); anything else must be an
		// attribute description — a list, or a name with a space, would break the filter.
		if (
			value !== undefined &&
			!(typeof value === 'string' && (value.trim() === '' || isAttributeDescription(value)))
		)
			problems.push(`${key} (an attribute name)`);
	}
	if (ldap.bind_dn && !ldap.bind_password) problems.push('bind_password (bind_dn is set)');
	if (ldap.default_role && !LDAP_ROLES.includes(ldap.default_role)) problems.push('default_role');
	if (
		ldap.search_filter !== undefined &&
		(typeof ldap.search_filter !== 'string' ||
			(!ldap.search_filter.includes('{{login}}') && !ldap.search_filter.includes('{{email}}')))
	)
		problems.push('search_filter must contain {{login}}');
	if (ldap.group_search_filter && !ldap.group_search_filter.includes('{{dn}}')) {
		problems.push('group_search_filter must contain {{dn}}');
	}
	if (ldap.timeout_ms !== undefined && !(Number.isFinite(ldap.timeout_ms) && ldap.timeout_ms > 0)) {
		// NaN would mean "no timeout" to the client: a hung directory would hang logins.
		problems.push('timeout_ms (a positive number of milliseconds)');
	}
	if (
		ldap.login_max_failures !== undefined &&
		!(Number.isInteger(ldap.login_max_failures) && ldap.login_max_failures >= 0)
	) {
		problems.push('login_max_failures (a whole number, 0 = no limit)');
	}
	if (ldap.tls?.ca_file && !fs.existsSync(ldap.tls.ca_file))
		problems.push(`tls.ca_file (${ldap.tls.ca_file} not found)`);
	if (ldap.start_tls && /^ldaps:\/\//i.test(ldap.url ?? '')) problems.push('start_tls (not with ldaps://)');
	const mapped = LDAP_ROLES.some((role) => (mapping[role]?.length ?? 0) > 0);
	if (!mapped && !ldap.default_role) problems.push('role_mapping or default_role (otherwise nobody may log in)');
	return problems;
}

// config.yml has an ldap section, or any LDAP_* variable is set: LDAP is then
// configured by the deployment, and the Settings page shows it read-only.
let ldapManagedByConfig = false;

export function isLdapManagedByConfig(): boolean {
	loadConfig();
	return ldapManagedByConfig;
}

// Only the variables this module reads, and only when set to something: an empty
// LDAP_URL= left in a compose/Helm template must not lock the Settings page.
const LDAP_ENV_KEYS = [
	'LDAP_ENABLED',
	'LDAP_URL',
	'LDAP_START_TLS',
	'LDAP_BIND_DN',
	'LDAP_BIND_PASSWORD',
	'LDAP_SEARCH_BASE',
	'LDAP_SEARCH_FILTER',
	'LDAP_USERNAME_ATTRIBUTE',
	'LDAP_EMAIL_ATTRIBUTE',
	'LDAP_NAME_ATTRIBUTE',
	'LDAP_GROUPS_ATTRIBUTE',
	'LDAP_GROUP_SEARCH_BASE',
	'LDAP_GROUP_SEARCH_FILTER',
	'LDAP_TIMEOUT_MS',
	'LDAP_LOGIN_MAX_FAILURES',
	'LDAP_TLS_REJECT_UNAUTHORIZED',
	'LDAP_TLS_CA_FILE',
	'LDAP_DEFAULT_ROLE',
	...LDAP_ROLES.map((role) => `LDAP_ROLE_${role.toUpperCase()}_GROUPS`),
];

const hasLdapEnv = (): boolean => LDAP_ENV_KEYS.some((key) => (process.env[key] ?? '').trim() !== '');
