import { getAtPath, setAtPath } from '@/lib/jsonFields';
import { pluralize } from '@/lib/text';
import {
	Action,
	ActionOverrides,
	ActionPreview,
	Alert,
	HttpActionConfig,
	criteriaMatchesAlert,
} from '@OpsiMate/shared';

export interface BulkActionOption {
	action: Action;
	matchingCount: number;
}

export interface BulkSendFields {
	message: string;
	title: string;
	summary: string;
	description: string;
	body: string;
}

export interface BulkSendProgress {
	completed: number;
	total: number;
}

export interface BulkSendFailure {
	alertId: string;
	alertName: string;
	reason: string;
}

export interface BulkSendSummary {
	sent: number;
	total: number;
	failures: BulkSendFailure[];
}

export interface BulkSendToastPayload {
	title: string;
	description: string;
	variant?: 'destructive';
}

export interface BulkSendAvailabilityParams {
	isPlayground: boolean;
	allMatchingSelected: boolean;
	selectedCount: number;
}

export interface EditedHttpField {
	path: string;
	value: unknown;
}

const MAX_LISTED_FAILURES = 5;

// Bulk action sends dispatch over the loaded selection snapshot, so keep them hidden
// while an armed "all matching" query scope is active: equal counts do not prove that
// the loaded selection matches the server's full query membership.
export const canOfferBulkSend = ({
	isPlayground,
	allMatchingSelected,
	selectedCount,
}: BulkSendAvailabilityParams): boolean => !isPlayground && !allMatchingSelected && selectedCount > 0;

export const httpConfigOf = (action: Action | null): HttpActionConfig | null =>
	action?.type === 'http' ? (action.config as HttpActionConfig) : null;

// An action is offered on an alert when the shared matcher says so (see
// criteriaMatchesAlert in @OpsiMate/shared): name substrings OR together, label groups
// OR together, and the two AND. Unlike mute policies and enrichments, an action with NO
// criteria is offered everywhere — that is the "applies to all alerts" case.
export const actionMatchesAlert = (action: Action, alert: Alert): boolean =>
	criteriaMatchesAlert(action, alert, { emptyCriteriaMatches: true });

export const matchingAlertsForAction = (action: Action, alerts: Alert[]): Alert[] =>
	alerts.filter((alert) => actionMatchesAlert(action, alert));

export const availableActionsForSelection = (actions: Action[], selectedAlerts: Alert[]): BulkActionOption[] => {
	if (selectedAlerts.length === 0) return [];
	const options: BulkActionOption[] = [];
	for (const action of actions) {
		const matchingCount = matchingAlertsForAction(action, selectedAlerts).length;
		if (matchingCount > 0) {
			options.push({ action, matchingCount });
		}
	}
	return options;
};

// A chosen field whose variable this alert has no value for ({{label.priority}} with no
// such tag) renders as that placeholder, literally. The sender is about to type it in,
// so it starts empty rather than making them delete the braces first.
const clearUnresolvedFields = (body: string, action: Action): string => {
	const fields = httpConfigOf(action)?.editableFields ?? [];
	if (fields.length === 0) return body;
	let parsed: unknown;
	try {
		parsed = JSON.parse(body) as unknown;
	} catch {
		return body;
	}
	let changed = false;
	for (const field of fields) {
		const value = getAtPath(parsed, field.path);
		if (typeof value === 'string' && /^\{\{\s*[\w.]+\s*\}\}$/.test(value)) {
			parsed = setAtPath(parsed, field.path, '');
			changed = true;
		}
	}
	return changed ? JSON.stringify(parsed, null, 2) : body;
};

export const initialFieldsFromPreview = (preview: ActionPreview, action: Action): BulkSendFields => {
	const empty: BulkSendFields = {
		message: '',
		title: '',
		summary: '',
		description: '',
		body: '',
	};
	switch (preview.type) {
		case 'slack':
			return { ...empty, message: preview.message };
		case 'teams':
			return { ...empty, title: preview.title, message: preview.message };
		case 'jira':
			return { ...empty, summary: preview.summary, description: preview.description };
		case 'http':
			return { ...empty, body: clearUnresolvedFields(preview.body, action) };
	}
};

// Omit unchanged fields so the server renders each alert's own template values.
// HTTP bodies are always built per alert because the server replaces them verbatim.
export const buildSharedActionOverrides = (
	preview: ActionPreview,
	initial: BulkSendFields,
	current: BulkSendFields
): Omit<ActionOverrides, 'body'> => {
	switch (preview.type) {
		case 'slack':
			return current.message !== initial.message ? { message: current.message } : {};
		case 'teams': {
			const overrides: ActionOverrides = {};
			if (current.title !== initial.title) overrides.title = current.title;
			if (current.message !== initial.message) overrides.message = current.message;
			return overrides;
		}
		case 'jira': {
			const overrides: ActionOverrides = {};
			if (current.summary !== initial.summary) overrides.summary = current.summary;
			if (current.description !== initial.description) overrides.description = current.description;
			return overrides;
		}
		case 'http':
			return {};
	}
};

const parseEditableBody = (body: string): object => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body) as unknown;
	} catch {
		throw new Error('Could not apply edited fields because rendered HTTP body is not valid JSON');
	}
	if (parsed === null || typeof parsed !== 'object') {
		throw new Error('Bulk HTTP edits require a JSON object or array.');
	}
	return parsed;
};

// A child edit also changes its serialized parent, which would copy untouched siblings.
// JSON Pointer escapes slashes in keys as ~1, so only a literal slash starts a new segment.
const hasOverlappingPaths = (paths: string[]): boolean =>
	paths.some((path, i) => paths.some((parent, j) => i !== j && (path === parent || path.startsWith(`${parent}/`))));

// Validate edits before sending to any alert. An untouched body always uses the server template.
export const extractEditedHttpFields = (
	action: Action,
	initialBody: string,
	currentBody: string
): EditedHttpField[] => {
	if (initialBody === currentBody) return [];
	const fields = httpConfigOf(action)?.editableFields ?? [];
	if (fields.length === 0) {
		throw new Error('Cannot apply bulk HTTP edits because this action has no editable fields.');
	}
	if (hasOverlappingPaths(fields.map((field) => field.path))) {
		throw new Error(
			'Cannot apply bulk HTTP edits because editable field paths overlap. Remove the edits or send alerts individually.'
		);
	}
	const initialParsed = parseEditableBody(initialBody);
	const currentParsed = parseEditableBody(currentBody);
	const edits: EditedHttpField[] = [];
	for (const field of fields) {
		const before = getAtPath(initialParsed, field.path);
		const after = getAtPath(currentParsed, field.path);
		if (JSON.stringify(before) !== JSON.stringify(after)) {
			edits.push({ path: field.path, value: after });
		}
	}
	return edits;
};

export const applyEditedHttpFields = (targetBody: string, edits: EditedHttpField[]): string => {
	if (edits.length === 0) return targetBody;
	let parsed: unknown = parseEditableBody(targetBody);
	for (const edit of edits) {
		parsed = setAtPath(parsed, edit.path, edit.value);
	}
	return JSON.stringify(parsed, null, 2);
};

export const formatBulkSendSummaryToast = (actionName: string, summary: BulkSendSummary): BulkSendToastPayload => {
	const title = `Sent ${summary.sent} of ${summary.total}`;
	if (summary.failures.length === 0) {
		return {
			title,
			description: `${actionName} delivered to ${summary.sent} ${pluralize(summary.sent, 'alert')}.`,
		};
	}
	const shown = summary.failures
		.slice(0, MAX_LISTED_FAILURES)
		.map((failure) => `${failure.alertName}: ${failure.reason}`);
	const remaining = summary.failures.length - shown.length;
	const suffix = remaining > 0 ? ` (+${remaining} more)` : '';
	return {
		title,
		description: `${actionName} failed for ${summary.failures.length} ${pluralize(summary.failures.length, 'alert')}: ${shown.join('; ')}${suffix}`,
		variant: 'destructive',
	};
};
