import { actionHandlers } from './actions';
import { aiHandlers } from './ai';
import { alertCommentHandlers } from './alert-comments';
import { alertHandlers } from './alerts';
import { auditHandlers } from './audit';
import { callbackHandlers } from './callbacks';
import { customFieldHandlers } from './custom-fields';
import { dashboardHandlers } from './dashboards';
import { enrichmentHandlers } from './enrichments';
import { integrationHandlers } from './integrations';
import { ldapHandlers } from './ldap';
import { mutePolicyHandlers } from './mute-policies';
import { oncallHandlers } from './oncall';
import { secretHandlers } from './secrets';
import { tagHandlers } from './tags';
import { userHandlers } from './users';
import { savedViewHandlers } from './views';

export const handlers = [
	...aiHandlers,
	...ldapHandlers,
	...alertHandlers,
	...alertCommentHandlers,
	...tagHandlers,
	...integrationHandlers,
	...dashboardHandlers,
	...savedViewHandlers,
	...userHandlers,
	...oncallHandlers,
	...auditHandlers,
	...secretHandlers,
	...customFieldHandlers,
	...mutePolicyHandlers,
	...actionHandlers,
	...callbackHandlers,
	...enrichmentHandlers,
];
