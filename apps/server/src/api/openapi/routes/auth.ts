import {
	LoginSchema,
	RegisterSchema,
	Role,
	SessionSettings,
	UpdateSessionSettingsSchema,
	User,
} from '@OpsiMate/shared';
import { z } from 'zod';
import { ApiRouteDoc, errors, okEnvelope } from '../registry';

const UserResponseSchema: z.ZodType<User> = z
	.object({
		id: z.string(),
		username: z.string().describe('The login name; unique, lowercase'),
		email: z.string().nullable().describe('Contact address, null when the account has none'),
		fullName: z.string(),
		role: z.enum(Role),
		createdAt: z.string(),
		phoneNumber: z.string().nullable().optional(),
		authSource: z.enum(['local', 'ldap']).optional().describe('ldap = signs in through the company directory'),
	})
	.meta({ id: 'User' });

const SignedInSchema = z.object({
	success: z.literal(true),
	data: UserResponseSchema,
	token: z
		.string()
		.describe(
			'JWT — send it as `Authorization: Bearer <token>`. Valid for the configured session length (7h by default; see GET /users/session-settings).'
		),
});

const SessionSettingsSchema: z.ZodType<SessionSettings> = z
	.object({
		sessionTtl: z
			.string()
			.describe('How long a login lasts, as written: "7h", "45m", "2d", or a number of seconds as a string'),
		sessionTtlSeconds: z.number().int().describe('The same, in seconds'),
		source: z
			.enum(['default', 'database', 'config'])
			.describe(
				'config = pinned by config.yml auth.session_ttl or AUTH_SESSION_TTL (read-only here); database = set through this API / the Settings page; default = neither, 7h'
			),
		updatedAt: z.string().nullable().describe('When it was last saved through the API, null otherwise'),
	})
	.meta({ id: 'SessionSettings' });

export const authRoutes: ApiRouteDoc[] = [
	{
		method: 'post',
		path: '/api/v1/users/login',
		tag: 'Authentication',
		summary: 'Sign in',
		description:
			'Returns a JWT for the `Authorization: Bearer` header. `identifier` is a username or an email (`email` is ' +
			'the same field under its old name). Local accounts are checked against their password; when directory ' +
			'(LDAP) login is enabled, other identities are checked against the directory.',
		auth: 'public',
		body: LoginSchema,
		responses: {
			200: { description: 'Signed in', schema: SignedInSchema },
			400: errors.validation,
			401: { description: 'Invalid username or password', schema: errors.unauthorized.schema },
			403: {
				description: 'Directory account not in any group allowed to use OpsiMate',
				schema: errors.forbidden.schema,
			},
			429: {
				description: 'Too many failed directory logins for this email; try again later',
				schema: errors.server.schema,
			},
			503: { description: 'The directory (LDAP) is unreachable', schema: errors.server.schema },
		},
	},
	{
		method: 'post',
		path: '/api/v1/users/register',
		tag: 'Authentication',
		summary: 'Create the first admin',
		description: 'Only works while the instance has no users; afterwards admins create users.',
		auth: 'public',
		body: RegisterSchema,
		responses: {
			201: { description: 'Admin created and signed in', schema: SignedInSchema },
			400: errors.validation,
			403: { description: 'Registration is closed (users already exist)', schema: errors.forbidden.schema },
		},
	},
	{
		method: 'get',
		path: '/api/v1/users/session-settings',
		tag: 'Authentication',
		summary: 'How long a login lasts',
		description:
			'The session length new login tokens are issued with. Resolution, highest first: `AUTH_SESSION_TTL`, ' +
			'`auth.session_ttl` in config.yml, the value saved here, 7h (one shift). Tokens already issued keep their length.',
		auth: 'admin',
		responses: {
			200: { description: 'OK', schema: okEnvelope(SessionSettingsSchema) },
			401: errors.unauthorized,
			403: errors.forbidden,
		},
	},
	{
		method: 'put',
		path: '/api/v1/users/session-settings',
		tag: 'Authentication',
		summary: 'Set how long a login lasts',
		description:
			'`sessionTtl` is `<number><s|m|h|d>` (`45m`, `7h`, `2d`) or a number of seconds; up to 9 digits. Applies to ' +
			'the next login and is recorded in the audit log (resource type `SESSION`). Refused with 409 when the ' +
			'deployment pins the value in config.yml / `AUTH_SESSION_TTL`.',
		auth: 'admin',
		body: UpdateSessionSettingsSchema,
		responses: {
			200: { description: 'Saved, normalised', schema: okEnvelope(SessionSettingsSchema) },
			400: { description: 'Not a session length (or invalid request)', schema: errors.validation.schema },
			401: errors.unauthorized,
			403: errors.forbidden,
			409: { description: 'Pinned by the server configuration; change it there', schema: errors.server.schema },
		},
	},
	{
		method: 'get',
		path: '/api/v1/users/exists',
		tag: 'Authentication',
		summary: 'Whether any user exists',
		description: 'Lets a fresh instance show "create the first admin" instead of the login page.',
		auth: 'public',
		responses: {
			200: { description: 'OK', schema: z.object({ success: z.literal(true), exists: z.boolean() }) },
		},
	},
];
