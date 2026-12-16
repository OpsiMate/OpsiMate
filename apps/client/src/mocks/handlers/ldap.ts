import { LdapSettings, LdapTestRequestSchema, UpdateLdapSettingsSchema } from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { API_BASE, nowIso } from './shared';

const ldapSettingsState: LdapSettings = {
	source: 'database',
	enabled: false,
	problems: [],
	url: '',
	startTls: false,
	bindDn: '',
	hasBindPassword: false,
	searchBase: '',
	searchFilter: '(|(uid={{login}})(mail={{login}}))',
	usernameAttribute: 'uid',
	emailAttribute: 'mail',
	nameAttribute: 'displayName',
	groupsAttribute: 'memberOf',
	groupSearchBase: '',
	groupSearchFilter: '(member={{dn}})',
	roleMapping: { admin: [], editor: [], operation: [], viewer: [] },
	defaultRole: null,
	timeoutMs: 5000,
	loginMaxFailures: 5,
	tlsRejectUnauthorized: true,
	tlsCaCert: '',
	updatedAt: null,
};

export const ldapHandlers = [
	// ==================== LDAP ====================
	// The playground has no directory: settings persist in memory and the test explains that.
	http.get(`${API_BASE}/ldap/settings`, () => {
		return HttpResponse.json({ success: true, data: ldapSettingsState });
	}),

	// Validated like the server does, so the page's field-level errors can be seen here.
	http.put(`${API_BASE}/ldap/settings`, async ({ request }) => {
		const parsed = UpdateLdapSettingsSchema.safeParse(await request.json().catch(() => ({})));
		if (!parsed.success) {
			return HttpResponse.json(
				{ success: false, error: 'Validation error', details: parsed.error.issues },
				{ status: 400 }
			);
		}
		const { bindPassword, ...rest } = parsed.data;
		Object.assign(ldapSettingsState, rest);
		if (bindPassword !== undefined) ldapSettingsState.hasBindPassword = bindPassword !== null;
		ldapSettingsState.updatedAt = nowIso();
		return HttpResponse.json({ success: true, data: ldapSettingsState });
	}),

	http.post(`${API_BASE}/ldap/test`, async ({ request }) => {
		const parsed = LdapTestRequestSchema.safeParse(await request.json().catch(() => ({})));
		if (!parsed.success) {
			return HttpResponse.json(
				{ success: false, error: 'Validation error', details: parsed.error.issues },
				{ status: 400 }
			);
		}
		// Unsaved edits are tested as the server would: laid over what is stored.
		const tested = { ...ldapSettingsState, ...parsed.data.settings };
		const step =
			!tested.url || !tested.searchBase
				? { step: 'connect', ok: false, message: 'Enter a server URL and a search base first.' }
				: { step: 'connect', ok: false, message: 'The playground has no directory server to connect to.' };
		return HttpResponse.json({ success: true, data: { ok: false, latencyMs: 0, steps: [step], user: null } });
	}),
];
