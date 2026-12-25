import { Action, ActionOverrides, ActionPreview, HttpActionConfig } from '@OpsiMate/shared';
import { getAtPath, setAtPath } from '@/lib/jsonFields';

export const httpConfigOf = (action: Action | null): HttpActionConfig | null =>
	action?.type === 'http' ? (action.config as HttpActionConfig) : null;

// A chosen field whose variable this alert has no value for ({{label.priority}} with no
// such tag) renders as that placeholder, literally. The sender is about to type it in,
// so it starts empty rather than making them delete the braces first.
export const clearUnresolvedFields = (body: string, action: Action): string => {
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

// The text fields the Send dialog edits. Only the slice that matches the action's type
// is used; the rest stay empty.
export interface ActionSendFieldValues {
	message: string;
	title: string;
	summary: string;
	description: string;
	body: string;
}

export const emptySendFieldValues = (): ActionSendFieldValues => ({
	message: '',
	title: '',
	summary: '',
	description: '',
	body: '',
});

// The starting point for the Send dialog: the preview rendered for one alert.
export const sendFieldValuesFromPreview = (preview: ActionPreview, action: Action): ActionSendFieldValues => {
	const values = emptySendFieldValues();
	switch (preview.type) {
		case 'slack':
			values.message = preview.message;
			break;
		case 'teams':
			values.title = preview.title;
			values.message = preview.message;
			break;
		case 'jira':
			values.summary = preview.summary;
			values.description = preview.description;
			break;
		case 'http':
			values.body = clearUnresolvedFields(preview.body, action);
			break;
	}
	return values;
};

// What a run sends for those fields, per action type (the single-alert dialog).
export const overridesForSendValues = (type: ActionPreview['type'], values: ActionSendFieldValues): ActionOverrides => {
	switch (type) {
		case 'slack':
			return { message: values.message };
		case 'teams':
			return { title: values.title, message: values.message };
		case 'jira':
			return { summary: values.summary, description: values.description };
		case 'http':
			return { body: values.body };
	}
};

// What a bulk send shares across alerts: only the fields the sender actually changed
// from the preview. Untouched fields stay out of the overrides so every alert renders
// its own details.
export const changedOverrides = (
	type: ActionPreview['type'],
	values: ActionSendFieldValues,
	initial: ActionSendFieldValues
): ActionOverrides => {
	switch (type) {
		case 'slack':
			return values.message !== initial.message ? { message: values.message } : {};
		case 'teams':
			return {
				...(values.title !== initial.title ? { title: values.title } : {}),
				...(values.message !== initial.message ? { message: values.message } : {}),
			};
		case 'jira':
			return {
				...(values.summary !== initial.summary ? { summary: values.summary } : {}),
				...(values.description !== initial.description ? { description: values.description } : {}),
			};
		case 'http':
			return values.body !== initial.body ? { body: values.body } : {};
	}
};
