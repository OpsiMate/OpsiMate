import { validateJsonTemplate } from './jsonTemplate';
import { z } from 'zod';
import {
	ALERT_EXPRESSION_MAX_LENGTH,
	alertExpressionTransportProblem,
	parseAlertExpression,
} from './alerts/alertExpression';
import { IntegrationType, Role, SecretType, RetentionResource, DASHBOARD_TYPES, ALERT_CALLBACK_EVENTS } from './types';

export const CreateIntegrationSchema = z.object({
	name: z.string().min(1),
	type: z.nativeEnum(IntegrationType),
	externalUrl: z.string().url(),
	credentials: z
		.object({
			apiKey: z
				.string()
				.refine((val) => !/\s/.test(val), { message: 'API key cannot contain spaces' })
				.optional(),
			appKey: z
				.string()
				.refine((val) => !/\s/.test(val), { message: 'Application key cannot contain spaces' })
				.optional(),
		})
		.passthrough(),
});

export type Integration = z.infer<typeof CreateIntegrationSchema> & {
	id: number;
	createdAt: string;
};

export type IntegrationResponse = Omit<Integration, 'credentials'>;

export const IntegrationTagsquerySchema = z.object({
	tags: z.union([z.string(), z.array(z.string())]),
});

export const TagSchema = z.object({
	name: z.string().min(1, 'Tag name is required').max(50, 'Tag name must be less than 50 characters'),
	color: z.string().regex(/^#[0-9A-F]{6}$/i, 'Color must be a valid hex color'),
});

export const CreateTagSchema = TagSchema;

export const UpdateTagSchema = TagSchema.partial().extend({
	id: z.number(),
});

export const positiveIntegerIdSchema = z.coerce.number().int().positive();

export const TagIdSchema = z.object({
	tagId: positiveIntegerIdSchema,
});

export const CustomFieldIdSchema = z.object({
	id: positiveIntegerIdSchema,
});

export const RoleSchema = z.nativeEnum(Role);

// The login name. Lowercase letters, digits, dot, underscore and hyphen — what directories
// hand out (idanl, j.smith, svc-deploy) — 2 to 64 characters, stored lowercased so IdanL
// and idanl are one account. No "@": that is how a login field tells a username from an
// email.
export const USERNAME_MIN_LENGTH = 2;
export const USERNAME_MAX_LENGTH = 64;
// The hyphen is escaped so the same source serves as an HTML `pattern`, which browsers
// compile with the `v` flag and silently drop when it does not compile.
export const USERNAME_PATTERN = new RegExp(`^[a-z0-9._\\-]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}$`);
export const USERNAME_HTML_PATTERN = USERNAME_PATTERN.source;
export const USERNAME_RULES = `${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} characters: lowercase letters, digits, dot, underscore or hyphen`;
export const UsernameSchema = z
	.string()
	.trim()
	.toLowerCase()
	.regex(USERNAME_PATTERN, { message: `Username must be ${USERNAME_RULES}` });

// A name from outside (a directory's uid or sAMAccountName) as a username: lowercased,
// anything the pattern does not allow folded to "-", padded when too short.
export const foldUsername = (raw: string): string => {
	const folded = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]/g, '-')
		.slice(0, USERNAME_MAX_LENGTH);
	return folded.length >= USERNAME_MIN_LENGTH ? folded : `user-${folded}`.slice(0, USERNAME_MAX_LENGTH);
};

// The username an email suggests: its local part, folded. For callers that only sent an
// address, and for the migration that gives every existing account a username.
export const usernameFromEmail = (email: string): string => foldUsername(email.trim().split('@')[0] ?? '');

// The n-th variant of a derived username: the name itself, then name2, name3, ... The
// suffix always fits — a 64-character name is shortened to make room, so the variants
// are distinct and a search for a free one terminates.
export const usernameVariant = (base: string, n: number): string => {
	if (n <= 1) return base.slice(0, USERNAME_MAX_LENGTH);
	const suffix = String(n);
	return `${base.slice(0, USERNAME_MAX_LENGTH - suffix.length)}${suffix}`;
};

// A contact address that may be absent: "" and null both mean none.
export const OptionalEmailSchema = z.preprocess(
	(value) => (typeof value === 'string' && value.trim() === '' ? null : value),
	z.string().trim().email().nullable().optional()
);

// Username first; a caller that sends only an email (older clients, scripts) still works:
// the server takes the address's local part as the username.
const identityFields = {
	username: UsernameSchema.optional(),
	email: OptionalEmailSchema,
};
const hasAnIdentity = (val: { username?: string; email?: string | null }): boolean =>
	val.username !== undefined || (val.email !== undefined && val.email !== null);
const IDENTITY_REQUIRED = 'A username (or an email) is required';

export const CreateUserSchema = z
	.object({
		...identityFields,
		fullName: z.string().min(1),
		password: z
			.string()
			.min(6)
			.refine((val) => !/\s/.test(val), {
				message: 'Password must not contain spaces',
			}),
		role: RoleSchema,
	})
	.refine(hasAnIdentity, { message: IDENTITY_REQUIRED, path: ['username'] });

// The account to change: by username, or by email for older callers.
export const UpdateUserRoleSchema = z
	.object({
		username: UsernameSchema.optional(),
		email: z.string().trim().email().optional(),
		newRole: RoleSchema,
	})
	.refine(hasAnIdentity, { message: IDENTITY_REQUIRED, path: ['username'] });

export const RegisterSchema = z
	.object({
		...identityFields,
		fullName: z.string().min(1),
		password: z
			.string()
			.min(6)
			.refine((val) => !/\s/.test(val), {
				message: 'Password must not contain spaces',
			}),
	})
	.refine(hasAnIdentity, { message: IDENTITY_REQUIRED, path: ['username'] });

// Login only checks that a password was sent: strength rules belong to setting a
// password, not to presenting one — and directory (LDAP) passwords follow the
// directory's own rules (they may be shorter, or contain spaces).
export const LoginSchema = z
	.object({
		// Username or email in one field; "@" tells them apart. A bare name is a username
		// and only that.
		identifier: z.string().trim().min(1).max(320).optional(),
		// The field under its old name, for clients that still send `email`. Here a bare
		// name may also be completed with the installation's (deprecated) default login
		// domain, as it always was; which applies is the server's call.
		email: z.string().trim().min(1).max(320).optional(),
		// No maximum: none of the password-setting paths has one, so a cap here could
		// lock out a password that was accepted when set. express.json's body limit
		// (100kb) already bounds the request.
		password: z.string().min(1),
	})
	.refine((val) => val.identifier !== undefined || val.email !== undefined, {
		message: 'A username or email is required',
		path: ['identifier'],
	});

// What a login request names, whichever field it used.
export const loginIdentifierOf = (login: { identifier?: string; email?: string }): string =>
	login.identifier ?? login.email ?? '';

export const UpdateProfileSchema = z.object({
	fullName: z.string().min(1, 'Full name is required'),
	// Optional contact number; an empty string clears it. Formatting characters are
	// allowed, but the number must contain 7-15 digits (E.164 range) to be callable.
	phoneNumber: z
		.string()
		.trim()
		.max(30, 'Phone number is too long')
		.regex(/^\+?[\d\s()-]+$/, 'Invalid phone number')
		.refine((val) => {
			const digits = val.replace(/\D/g, '');
			return digits.length >= 7 && digits.length <= 15;
		}, 'Invalid phone number')
		.or(z.literal(''))
		.optional(),
	newPassword: z
		.string()
		.min(6, 'Password must be at least 6 characters')
		.refine((val) => !/\s/.test(val), {
			message: 'Password must not contain spaces',
		})
		.optional(),
});

export const CreateSecretsMetadataSchema = z.object({
	displayName: z.string().min(1, 'Secret name is required'),
	secretType: z.nativeEnum(SecretType).optional().default(SecretType.SSH),
});

export const UpdateSecretsMetadataSchema = z.object({
	displayName: z.string().min(1, 'Secret name is required').optional(),
	secretType: z.nativeEnum(SecretType).optional(),
});

export const ForgotPasswordSchema = z.object({
	email: z.string().email('Invalid email format'),
});

export const ValidateResetTokenSchema = z.object({
	token: z.string().min(1, 'Token is required'),
});

export const ResetPasswordSchema = z.object({
	token: z.string().min(1, 'Token is required'),
	newPassword: z
		.string()
		.min(8, 'Password must be at least 8 characters')
		.refine((val) => !/\s/.test(val), {
			message: 'Password must not contain spaces',
		}),
});

export const AdminResetPasswordSchema = ResetPasswordSchema.pick({ newPassword: true });

export const AdminUpdateUserSchema = z
	.object({
		fullName: z.string().min(1).optional(),
		username: UsernameSchema.optional(),
		// null clears the address.
		email: OptionalEmailSchema,
		role: RoleSchema.optional(),
	})
	.refine(
		(val) =>
			val.fullName !== undefined ||
			val.username !== undefined ||
			val.email !== undefined ||
			val.role !== undefined,
		{
			message: 'At least one field (fullName, username, email, or role) must be provided',
		}
	);

export const CreateDashboardSchema = z.object({
	name: z.string().trim().min(1, 'Name is required').max(200),
	type: z.enum(DASHBOARD_TYPES),
	description: z.string().max(1000).optional(),
	filters: z.record(z.string(), z.unknown()),
	visibleColumns: z.array(z.string()),
	columnOrder: z.array(z.string()).optional(),
	// Positive finite px per column id; a map that could carry 0/NaN would render
	// invisible columns on every load of the saved view.
	columnWidths: z.record(z.string(), z.number().positive().finite()).optional(),
	// Alerts toolbar toggles. This schema validates BOTH create and update (the controller
	// reuses it), so adding them here is enough for edits to keep them.
	splitByAssignment: z.boolean().optional(),
	severityColors: z.boolean().optional(),
	query: z.string().max(10000),
	// A saved expression must parse: a dashboard that opens to a syntax error would show
	// an unconstrained list under a filter it claims to apply.
	expression: z
		.string()
		.max(ALERT_EXPRESSION_MAX_LENGTH)
		.refine((value) => value.trim() === '' || parseAlertExpression(value).ok, {
			message: 'expression must be a valid advanced filter',
		})
		// New saves also respect the transport cap; reads of older dashboards do not re-check it.
		.refine((value) => value.trim() === '' || alertExpressionTransportProblem(value) === null, {
			message: 'expression is too long to send once URL-encoded',
		})
		.optional(),
	groupBy: z.array(z.string()),
	timeRange: z
		.object({
			from: z.string().datetime({ offset: true }).nullable(),
			to: z.string().datetime({ offset: true }).nullable(),
			preset: z.string().max(50).nullable(),
		})
		.optional(),
});

export const DashboardIdSchema = z.object({
	dashboardId: positiveIntegerIdSchema,
});

export const DashboardTagSchema = z.object({
	dashboardId: z.number(),
	tagId: z.number(),
});

// Longest alert comment (and resolve/silence note, which is stored as a comment) in characters.
export const ALERT_COMMENT_MAX_LENGTH = 5000;

export const CreateCommentSchema = z.object({
	comment: z.string().min(1, 'Comment cannot be empty').max(ALERT_COMMENT_MAX_LENGTH, 'Comment is too long'),
});

export const UpdateCommentSchema = z.object({
	comment: z.string().min(1, 'Comment cannot be empty').max(ALERT_COMMENT_MAX_LENGTH, 'Comment is too long'),
});

// "exists" needs no value (the tag just has to be present); the other operators do.
const labelMatcherSchema = z
	.object({
		key: z.string().min(1, 'Label key is required').max(200),
		value: z.string().max(500),
		op: z.enum(['equals', 'contains', 'exists']).optional(),
	})
	.refine((matcher) => matcher.op === 'exists' || matcher.value.length > 0, {
		message: 'Label value is required',
		path: ['value'],
	});

const timeOfDayRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

const mutePolicyScheduleSchema = z
	.object({
		daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1, 'Select at least one day of week').max(7),
		startTime: z.string().regex(timeOfDayRegex, 'Start time must be HH:MM (24h)'),
		endTime: z.string().regex(timeOfDayRegex, 'End time must be HH:MM (24h)'),
	})
	.refine((s) => s.endTime > s.startTime, {
		message: 'End time must be after start time',
		path: ['endTime'],
	});

const mutePolicyTimeRefinement = (data: { startsAt?: string | null; endsAt?: string | null }) => {
	if (data.startsAt && data.endsAt) {
		return new Date(data.endsAt).getTime() > new Date(data.startsAt).getTime();
	}
	return true;
};

// OR groups: array of AND-groups, each a non-empty matcher list.
const labelMatcherGroupsSchema = z.array(z.array(labelMatcherSchema).min(1).max(20)).max(20);

const mutePolicyMatchersRefinement = (data: {
	nameContains?: string | null;
	nameContainsAny?: string[] | null;
	labelMatchers?: unknown[];
	labelMatcherGroups?: unknown[];
	matchAll?: boolean;
}) => {
	if (data.matchAll) return true;
	const hasName =
		(!!data.nameContains && data.nameContains.trim().length > 0) ||
		(data.nameContainsAny ?? []).some((n) => (n ?? '').trim().length > 0);
	const hasMatchers = Array.isArray(data.labelMatchers) && data.labelMatchers.length > 0;
	const hasGroups = Array.isArray(data.labelMatcherGroups) && data.labelMatcherGroups.length > 0;
	return hasName || hasMatchers || hasGroups;
};

const mutePolicyScheduleExclusivityRefinement = (data: {
	startsAt?: string | null;
	endsAt?: string | null;
	schedule?: unknown;
}) => {
	if (!data.schedule) return true;
	return !data.startsAt && !data.endsAt;
};

export const CreateMutePolicySchema = z
	.object({
		name: z.string().min(1, 'Name is required').max(200),
		nameContains: z.string().max(500).optional().nullable(),
		// Name substrings ORed together; supersedes nameContains when present.
		nameContainsAny: z.array(z.string().min(1).max(500)).max(20).optional().nullable(),
		labelMatchers: z.array(labelMatcherSchema).max(20).optional().default([]),
		labelMatcherGroups: labelMatcherGroupsSchema.optional(),
		matchAll: z.boolean().optional().default(false),
		startsAt: z.string().datetime({ offset: true }).optional().nullable(),
		endsAt: z.string().datetime({ offset: true }).optional().nullable(),
		schedule: mutePolicyScheduleSchema.optional().nullable(),
		reason: z.string().max(1000).optional().nullable(),
	})
	.refine(mutePolicyTimeRefinement, { message: 'End time must be after start time', path: ['endsAt'] })
	.refine(mutePolicyMatchersRefinement, {
		message: 'Provide at least a name match, one label matcher, or enable match-all',
		path: ['nameContains'],
	})
	.refine(mutePolicyScheduleExclusivityRefinement, {
		message: 'A recurring schedule cannot be combined with a one-time window',
		path: ['schedule'],
	});

export const UpdateMutePolicySchema = z
	.object({
		name: z.string().min(1).max(200).optional(),
		nameContains: z.string().max(500).optional().nullable(),
		// Name substrings ORed together; supersedes nameContains when present.
		nameContainsAny: z.array(z.string().min(1).max(500)).max(20).optional().nullable(),
		labelMatchers: z.array(labelMatcherSchema).max(20).optional(),
		labelMatcherGroups: labelMatcherGroupsSchema.optional(),
		matchAll: z.boolean().optional(),
		startsAt: z.string().datetime({ offset: true }).optional().nullable(),
		endsAt: z.string().datetime({ offset: true }).optional().nullable(),
		schedule: mutePolicyScheduleSchema.optional().nullable(),
		reason: z.string().max(1000).optional().nullable(),
	})
	.refine(mutePolicyTimeRefinement, { message: 'End time must be after start time', path: ['endsAt'] })
	.refine(mutePolicyScheduleExclusivityRefinement, {
		message: 'A recurring schedule cannot be combined with a one-time window',
		path: ['schedule'],
	});

export const MutePolicyIdSchema = z.object({
	mutePolicyId: positiveIntegerIdSchema,
});

// ---------------------------------------------------------------------------
// Incidents
// ---------------------------------------------------------------------------

// Distinct ids: duplicates would inflate counts and write duplicate history events.
const distinctAlertIds = (alertIds: string[]): boolean => new Set(alertIds).size === alertIds.length;

export const CreateIncidentSchema = z.object({
	// Optional on the wire: the server defaults to "Incident #<id>" so the create
	// dialog can be skipped through without typing.
	name: z.string().trim().max(200).optional(),
	description: z.string().trim().max(2000).optional(),
	// One alert is enough: an incident can start from a single alert and grow later.
	alertIds: z
		.array(z.string().min(1))
		.min(1, 'An incident needs at least one alert')
		.refine(distinctAlertIds, 'Duplicate alert ids'),
});

export const UpdateIncidentSchema = z
	.object({
		name: z.string().trim().min(1).max(200).optional(),
		description: z.string().trim().max(2000).nullable().optional(),
	})
	.refine((data) => data.name !== undefined || data.description !== undefined, {
		message: 'Nothing to update',
	});

export const IncidentAlertIdsSchema = z.object({
	alertIds: z.array(z.string().min(1)).min(1).refine(distinctAlertIds, 'Duplicate alert ids'),
});

export const IncidentIdSchema = z.object({
	// Strict positive digits, not parseInt: parseInt('12abc') is 12, silently targeting
	// an incident the caller never named, and ids start at 1 so '0' names nothing.
	incidentId: z
		.string()
		.regex(/^[1-9]\d*$/, 'Invalid incident ID')
		.transform((val) => parseInt(val, 10)),
});

// Wire payload types, inferred from the schemas so client and server cannot drift.
export type CreateIncidentPayload = z.infer<typeof CreateIncidentSchema>;
export type UpdateIncidentPayload = z.infer<typeof UpdateIncidentSchema>;

// ---- Alert enrichments ----

const enrichmentFieldSchema = z.object({
	key: z.string().min(1, 'Field key is required').max(200),
	value: z.string().min(1, 'Field value is required').max(1000),
});

// Enrichment links: url is NOT z.url() — label and url accept template placeholders
// ({{label.runbook}}, https://grafana/d/{{label.dashboard}}) resolved per-alert.
const enrichmentLinkSchema = z.object({
	label: z.string().min(1, 'Link label is required').max(200),
	icon: z.string().max(100).optional().default(''),
	url: z.string().min(1, 'Link URL is required').max(2000),
});

// At least one effect: a field to add/override, a link to add, or a summary template.
const enrichmentEffectRefinement = (data: {
	addFields?: unknown[];
	addLinks?: unknown[];
	summaryTemplate?: string | null;
}) => {
	const hasFields = Array.isArray(data.addFields) && data.addFields.length > 0;
	const hasLinks = Array.isArray(data.addLinks) && data.addLinks.length > 0;
	const hasSummary = !!data.summaryTemplate && data.summaryTemplate.trim().length > 0;
	return hasFields || hasLinks || hasSummary;
};

export const CreateAlertEnrichmentSchema = z
	.object({
		name: z.string().min(1, 'Name is required').max(200),
		nameContains: z.string().max(500).optional().nullable(),
		// Name substrings ORed together; supersedes nameContains when present.
		nameContainsAny: z.array(z.string().min(1).max(500)).max(20).optional().nullable(),
		labelMatchers: z.array(labelMatcherSchema).max(20).optional().default([]),
		labelMatcherGroups: labelMatcherGroupsSchema.optional(),
		matchAll: z.boolean().optional().default(false),
		addFields: z.array(enrichmentFieldSchema).max(20).optional().default([]),
		addLinks: z.array(enrichmentLinkSchema).max(20).optional().default([]),
		summaryTemplate: z.string().max(5000).optional().nullable(),
		priority: z.number().int().min(0).max(1000).optional().default(0),
	})
	.refine(mutePolicyMatchersRefinement, {
		message: 'Provide at least a name match, one label matcher, or enable match-all',
		path: ['nameContains'],
	})
	.refine(enrichmentEffectRefinement, {
		message: 'Provide at least one field to add, a link to add, or a summary template',
		path: ['addFields'],
	});

// Partial update: effect refinement is not enforced here because omitted fields mean
// "leave unchanged" (the client form always submits the full validated shape anyway).
export const UpdateAlertEnrichmentSchema = z.object({
	name: z.string().min(1).max(200).optional(),
	nameContains: z.string().max(500).optional().nullable(),
	// Name substrings ORed together; supersedes nameContains when present.
	nameContainsAny: z.array(z.string().min(1).max(500)).max(20).optional().nullable(),
	labelMatchers: z.array(labelMatcherSchema).max(20).optional(),
	labelMatcherGroups: labelMatcherGroupsSchema.optional(),
	matchAll: z.boolean().optional(),
	addFields: z.array(enrichmentFieldSchema).max(20).optional(),
	addLinks: z.array(enrichmentLinkSchema).max(20).optional(),
	summaryTemplate: z.string().max(5000).optional().nullable(),
	priority: z.number().int().min(0).max(1000).optional(),
});

export const AlertEnrichmentIdSchema = z.object({
	enrichmentId: positiveIntegerIdSchema,
});

// ---- Actions ----

const actionNameSchema = z.string().min(1, 'Name is required').max(200);

const httpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']);

const slackActionConfigSchema = z.object({
	webhookUrl: z.string().url('A valid Slack webhook URL is required'),
	channel: z.string().max(200).optional().nullable(),
	messageTemplate: z.string().max(5000).optional().nullable(),
});

const teamsActionConfigSchema = z.object({
	webhookUrl: z.string().url('A valid Teams webhook URL is required'),
	titleTemplate: z.string().max(500).optional().nullable(),
	messageTemplate: z.string().max(5000).optional().nullable(),
});

const jiraActionConfigSchema = z.object({
	baseUrl: z.string().url('A valid Jira base URL is required'),
	email: z.string().email('A valid email is required'),
	apiToken: z.string().min(1, 'API token is required').max(500),
	projectKey: z.string().min(1, 'Project key is required').max(50),
	issueType: z.string().min(1, 'Issue type is required').max(100),
	summaryTemplate: z.string().max(1000).optional().nullable(),
	descriptionTemplate: z.string().max(5000).optional().nullable(),
});

const httpActionConfigSchema = z
	.object({
		url: z.string().url('A valid URL is required'),
		method: httpMethodSchema,
		headers: z.record(z.string(), z.string()).optional().nullable(),
		bodyTemplate: z.string().max(10000).optional().nullable(),
		bodyFormat: z.enum(['json', 'text']).optional().nullable(),
		editableFields: z
			.array(
				z.object({
					// A JSON Pointer into the body ("/labels/site", "/tags/0").
					path: z.string().trim().min(1).max(200).regex(/^\//, 'A field path starts with "/"'),
					label: z.string().trim().max(100).optional().nullable(),
					multiline: z.boolean().optional().nullable(),
				})
			)
			.max(50)
			.optional()
			.nullable(),
		fireAndForget: z.boolean().optional().nullable(),
	})
	// A JSON body must be JSON (with its placeholders read as strings): a missing comma is
	// caught here, at save, not on the first alert.
	.superRefine((cfg, ctx) => {
		if (cfg.bodyFormat !== 'json' || !cfg.bodyTemplate?.trim()) return;
		const problem = validateJsonTemplate(cfg.bodyTemplate);
		if (problem) {
			ctx.addIssue({ code: 'custom', path: ['bodyTemplate'], message: `Body is not valid JSON: ${problem}` });
		}
	});

// Optional alert filter shared by every action type. Empty = applies to all alerts.
const actionMatchFields = {
	nameContains: z.string().max(500).optional().nullable(),
	// Name substrings ORed together; supersedes nameContains when present.
	nameContainsAny: z.array(z.string().min(1).max(500)).max(20).optional().nullable(),
	labelMatchers: z.array(labelMatcherSchema).max(20).optional().default([]),
	labelMatcherGroups: labelMatcherGroupsSchema.optional(),
};

export const CreateActionSchema = z.discriminatedUnion('type', [
	z.object({
		...actionMatchFields,
		name: actionNameSchema,
		type: z.literal('slack'),
		config: slackActionConfigSchema,
	}),
	z.object({
		...actionMatchFields,
		name: actionNameSchema,
		type: z.literal('teams'),
		config: teamsActionConfigSchema,
	}),
	z.object({ ...actionMatchFields, name: actionNameSchema, type: z.literal('jira'), config: jiraActionConfigSchema }),
	z.object({ ...actionMatchFields, name: actionNameSchema, type: z.literal('http'), config: httpActionConfigSchema }),
]);

// Actions are replaced wholesale on edit, so update validates the same full shape as create.
export const UpdateActionSchema = CreateActionSchema;

export const ActionIdSchema = z.object({
	actionId: positiveIntegerIdSchema,
});

// ---- Alert callbacks ----
const alertCallbackEventSchema = z.enum(ALERT_CALLBACK_EVENTS);

// Only http(s) can be delivered to; z.url() alone would also save ftp:// or file://.
const alertCallbackUrlSchema = z
	.string()
	.trim()
	.url('A valid URL is required')
	.max(2000)
	.refine((url) => /^https?:\/\//i.test(url), { message: 'URL must start with http:// or https://' });

// Header names as HTTP allows them, values without control characters: a value with a
// newline could never be sent (fetch rejects it), so refuse it up front.
const alertCallbackHeadersSchema = z
	.record(
		z.string().regex(/^[A-Za-z0-9-]{1,200}$/, 'Header names may only contain letters, digits and dashes'),
		z
			.string()
			.max(4000)
			// eslint-disable-next-line no-control-regex
			.refine((value) => !/[\x00-\x1f\x7f]/.test(value), {
				message: 'Header values cannot contain control characters',
			})
	)
	.optional()
	.nullable();

// The fields an edit may carry, with no defaults: a partial update must leave what it
// does not mention alone (zod's .partial() keeps .default(), which would reset `enabled`
// to false on every rename).
const alertCallbackFields = {
	name: z.string().trim().min(1, 'Name is required').max(100),
	url: alertCallbackUrlSchema,
	method: z.enum(['POST', 'PUT']),
	headers: alertCallbackHeadersSchema,
	bodyTemplate: z.string().max(10000).optional().nullable(),
	events: z
		.array(alertCallbackEventSchema)
		.min(1, 'Pick at least one event')
		.max(ALERT_CALLBACK_EVENTS.length)
		.refine((events) => new Set(events).size === events.length, { message: 'Events must be unique' }),
	enabled: z.boolean(),
	// Omitted on create: the server generates one. Sent on update to rotate it.
	secret: z.string().trim().min(8, 'Secret must be at least 8 characters').max(200).optional(),
};

export const CreateAlertCallbackSchema = z.object({
	...alertCallbackFields,
	method: alertCallbackFields.method.default('POST'),
	// Opt-in: omitted means off.
	enabled: alertCallbackFields.enabled.default(false),
});

// Edits send only what changed (the list's on/off switch sends { enabled } alone).
export const UpdateAlertCallbackSchema = z.object(alertCallbackFields).partial();

// Sends one sample request with the given configuration — saved or not. With no secret
// typed, `callbackId` signs the request with the saved secret of that callback (the page
// never sees it after creation).
export const TestAlertCallbackSchema = z.object({
	url: alertCallbackFields.url,
	method: alertCallbackFields.method.default('POST'),
	headers: alertCallbackFields.headers,
	bodyTemplate: alertCallbackFields.bodyTemplate,
	secret: alertCallbackFields.secret,
	callbackId: positiveIntegerIdSchema.optional(),
});

export const AlertCallbackIdSchema = z.object({
	callbackId: positiveIntegerIdSchema,
});

// Body for running an action against a specific alert. Lenient on BOTH axes: extra
// alert fields pass through, and every known field tolerates null — real alerts carry
// nulls (custom alerts have type: null, many have no URL), and the executor already
// maps null/undefined to '' when building the template context. A strict field here
// turns "preview an ordinary alert" into a 400.
const alertContextSchema = z
	.object({
		id: z.string().nullish(),
		alertName: z.string().nullish(),
		status: z.string().nullish(),
		type: z.string().nullish(),
		summary: z.string().nullish(),
		startsAt: z.string().nullish(),
		updatedAt: z.string().nullish(),
		createdAt: z.string().nullish(),
		alertUrl: z.string().nullish(),
		runbookUrl: z.string().nullish(),
		tags: z.record(z.string(), z.string()).nullish(),
	})
	.passthrough();

// Who is looking: lets {{startsAt.display}} and friends render in the sender's own time
// zone and locale, as the alerts table did for them.
export const ActionViewerSchema = z
	.object({
		timeZone: z.string().trim().max(100).optional().nullable(),
		locale: z.string().trim().max(35).optional().nullable(),
	})
	.optional()
	.nullable();

export const PreviewActionSchema = z.object({
	alert: alertContextSchema,
	viewer: ActionViewerSchema,
});

const actionOverridesSchema = z.object({
	message: z.string().max(10000).optional(),
	title: z.string().max(1000).optional(),
	summary: z.string().max(1000).optional(),
	description: z.string().max(10000).optional(),
	body: z.string().max(20000).optional(),
});

export const RunActionSchema = z.object({
	alert: alertContextSchema,
	overrides: actionOverridesSchema.optional(),
	viewer: ActionViewerSchema,
});

export const UpdateRetentionPolicySchema = z
	.object({
		enabled: z.boolean().optional(),
		// 1 day .. 10 years
		retentionDays: z.number().int().min(1).max(3650).optional(),
	})
	.refine((v) => v.enabled !== undefined || v.retentionDays !== undefined, {
		message: 'Provide enabled and/or retentionDays',
	});

export const UpdateRetentionConfigSchema = z
	.object({
		// 1 hour .. 30 days
		cleanupIntervalHours: z.number().int().min(1).max(720).optional(),
		vacuumAfterCleanup: z.boolean().optional(),
	})
	.refine((v) => v.cleanupIntervalHours !== undefined || v.vacuumAfterCleanup !== undefined, {
		message: 'Provide cleanupIntervalHours and/or vacuumAfterCleanup',
	});
export type RetentionPolicyUpdate = z.infer<typeof UpdateRetentionPolicySchema>;
export type RetentionConfigUpdate = z.infer<typeof UpdateRetentionConfigSchema>;

export const UpdateDailyResetSettingsSchema = z
	.object({
		// Hour of day, server-local time, shared by every target.
		hour: z.number().int().min(0).max(23).optional(),
		silences: z.object({ enabled: z.boolean() }).optional(),
		comments: z.object({ enabled: z.boolean() }).optional(),
	})
	.refine((v) => v.hour !== undefined || v.silences !== undefined || v.comments !== undefined, {
		message: 'Provide hour and/or a target to enable or disable',
	});

const LdapGroupListSchema = z.array(z.string().trim().min(1).max(1000)).max(200);

// Settings page -> server. Every field optional (partial update). Values are checked for
// shape here; whether the whole config is complete enough to enable is the server's call.
export const UpdateLdapSettingsSchema = z
	.object({
		enabled: z.boolean().optional(),
		url: z
			.string()
			.trim()
			.max(500)
			.refine(
				(v) => v === '' || /^ldaps?:\/\/[^\s/]+/i.test(v),
				'Expected ldap://host[:port] or ldaps://host[:port]'
			)
			.optional(),
		startTls: z.boolean().optional(),
		bindDn: z.string().trim().max(1000).optional(),
		// Not trimmed (a password may legitimately start or end with a space), but a
		// whitespace-only value is almost certainly a mistake.
		bindPassword: z
			.string()
			.max(1024)
			.refine((v) => v.trim().length > 0, 'Password cannot be blank')
			.nullable()
			.optional(),
		searchBase: z.string().trim().max(1000).optional(),
		searchFilter: z
			.string()
			.trim()
			.max(1000)
			.refine(
				(v) => v === '' || v.includes('{{login}}') || v.includes('{{email}}'),
				'The search filter must contain {{login}}'
			)
			.optional(),
		usernameAttribute: z.string().trim().max(100).optional(),
		emailAttribute: z.string().trim().max(100).optional(),
		nameAttribute: z.string().trim().max(100).optional(),
		groupsAttribute: z.string().trim().max(100).optional(),
		groupSearchBase: z.string().trim().max(1000).optional(),
		groupSearchFilter: z
			.string()
			.trim()
			.max(1000)
			.refine((v) => v === '' || v.includes('{{dn}}'), 'The group search filter must contain {{dn}}')
			.optional(),
		roleMapping: z
			.object({
				admin: LdapGroupListSchema,
				editor: LdapGroupListSchema,
				operation: LdapGroupListSchema,
				viewer: LdapGroupListSchema,
			})
			.optional(),
		defaultRole: z.nativeEnum(Role).nullable().optional(),
		timeoutMs: z.number().int().min(500).max(60_000).optional(),
		loginMaxFailures: z.number().int().min(0).max(1000).optional(),
		tlsRejectUnauthorized: z.boolean().optional(),
		tlsCaCert: z
			.string()
			.trim()
			.max(64_000)
			.refine((v) => v === '' || v.includes('-----BEGIN CERTIFICATE-----'), 'Expected a PEM certificate')
			.optional(),
	})
	.strict();

export const LdapTestRequestSchema = z
	.object({
		// A username or an email to look up; `email` is the same field under its old name.
		login: z.string().trim().min(1).max(320).optional(),
		email: z.string().trim().email().optional(),
		// Unsaved edits to test with (see LdapTestRequest). Same shape as a save, so the
		// page gets the same field-level errors from a test as it would from a save.
		settings: UpdateLdapSettingsSchema.optional(),
	})
	.strict();

// AI (BYOK) configuration update. apiKey: string replaces the stored key, null deletes
// it, absent keeps it. Region/model shapes are validated loosely on purpose — AWS adds
// regions and model ids faster than any hardcoded list stays correct.
export const UpdateAiConfigSchema = z
	.object({
		region: z
			.string()
			.trim()
			.min(1)
			.max(40)
			.regex(/^[a-z0-9-]+$/, 'Expected an AWS region like us-east-1')
			.optional(),
		modelId: z.string().trim().min(1).max(200).optional(),
		baseUrl: z.string().trim().max(500).optional(),
		// Don't trim the key itself (a real key never has surrounding space), but reject a
		// value that is only whitespace — otherwise it encrypts to a non-null "key" that
		// enables AI while sending an invalid bearer token.
		apiKey: z
			.string()
			.max(4096)
			.refine((value) => value.trim().length > 0, 'API key cannot be blank')
			.nullable()
			.optional(),
		enabled: z.boolean().optional(),
	})
	.refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' });

export const AiFilterQuerySchema = z.object({
	query: z.string().trim().min(2).max(400),
});

// "Bring your own" root cause, pushed by an external system (authenticated with the
// API token) after it learns the alertId from the ingest response. Callback URLs are
// hit server-side when an operator rates the analysis; they may point at internal
// hosts (self-hosted reality) but are validated against the metadata/link-local range
// before use. Content is capped so a webhook can't bloat the DB.
export const UpsertRootCauseSchema = z.object({
	content: z.string().min(1).max(65536),
	feedbackUpUrl: z.string().url().max(2048).optional(),
	feedbackDownUrl: z.string().url().max(2048).optional(),
});

export const ROOT_CAUSE_RATING_COMMENT_MAX = 2000;

export const RateRootCauseSchema = z.object({
	rating: z.enum(['up', 'down']),
	// "What went wrong?" — only meaningful with 'down'; the server drops it for 'up'.
	comment: z.string().trim().max(ROOT_CAUSE_RATING_COMMENT_MAX).optional(),
});

export const RetentionResourceParamSchema = z.object({
	resourceType: z.nativeEnum(RetentionResource),
});

export const OncallTeamSchema = z.object({
	name: z.string().trim().min(1, 'Team name is required').max(100),
	// Days between rotation shifts; 0 or null keeps the order fixed.
	rotationIntervalDays: z.number().int().min(0).max(365).nullable().optional(),
});

export const OncallTeamMembersSchema = z.object({
	// Ordered list — the base call priority (before rotation) follows this order.
	userIds: z
		.array(z.coerce.number().int().positive())
		.max(50)
		.refine((ids) => new Set(ids).size === ids.length, 'Each user may appear only once'),
});
