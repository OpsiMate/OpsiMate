import {
	ALERT_EXPRESSION_BASE_FIELDS,
	AlertExpression,
	AlertExpressionOp,
	getTagKeyColumnId,
	isTagKeyColumn,
	parseAlertExpression,
	printAlertExpression,
	printAlertExpressionField,
} from '@OpsiMate/shared';

// The rule builder's model: the expression AST with ids (for React keys and edits) and
// room for a half-typed rule. The builder edits this; the text tab and the saved value
// are the printed expression, so what the builder shows and what runs are one thing.

export interface BuilderRule {
	kind: 'rule';
	id: string;
	not: boolean;
	field: string;
	op: AlertExpressionOp;
	value: string;
}

export interface BuilderGroup {
	kind: 'group';
	id: string;
	not: boolean;
	// How the group's items combine.
	join: 'and' | 'or';
	items: BuilderNode[];
}

export type BuilderNode = BuilderRule | BuilderGroup;

let nextId = 0;
export const builderId = (): string => `b${++nextId}`;

export const newRule = (field = 'alertName'): BuilderRule => ({
	kind: 'rule',
	id: builderId(),
	not: false,
	field,
	op: 'contains',
	value: '',
});

export const newGroup = (join: 'and' | 'or' = 'and', items: BuilderNode[] = [newRule()]): BuilderGroup => ({
	kind: 'group',
	id: builderId(),
	not: false,
	join,
	items,
});

export const OPERATOR_OPTIONS: Array<{ op: AlertExpressionOp; label: string; takesValue: boolean }> = [
	{ op: 'eq', label: 'is', takesValue: true },
	{ op: 'neq', label: 'is not', takesValue: true },
	{ op: 'contains', label: 'contains', takesValue: true },
	{ op: 'notContains', label: 'does not contain', takesValue: true },
	{ op: 'startsWith', label: 'starts with', takesValue: true },
	{ op: 'exists', label: 'exists', takesValue: false },
	{ op: 'notExists', label: 'does not exist', takesValue: false },
];

export const operatorTakesValue = (op: AlertExpressionOp): boolean =>
	OPERATOR_OPTIONS.find((option) => option.op === op)?.takesValue ?? true;

export const BASE_FIELD_LABELS: Record<(typeof ALERT_EXPRESSION_BASE_FIELDS)[number], string> = {
	alertName: 'Alert name',
	summary: 'Summary',
	status: 'Status',
	severity: 'Severity',
	type: 'Type',
	owner: 'Owner',
	lastComment: 'Last comment',
};

export interface FieldOption {
	value: string;
	label: string;
	group: 'Fields' | 'Tags';
}

// The fields the pickers offer: every base field, then the tag keys the current alerts
// carry (and any tag the expression already names, so an old saved tag stays selectable).
export const fieldOptions = (tagKeys: string[], inUse: string[] = []): FieldOption[] => {
	const base: FieldOption[] = ALERT_EXPRESSION_BASE_FIELDS.map((field) => ({
		value: field,
		label: BASE_FIELD_LABELS[field],
		group: 'Fields',
	}));
	const tags = new Set(tagKeys);
	for (const field of inUse) {
		const key = isTagKeyColumn(field) ? field.slice('tagKey:'.length).trim() : '';
		if (key !== '') tags.add(key);
	}
	const tagOptions: FieldOption[] = [...tags]
		.sort((a, b) => a.localeCompare(b))
		.map((key) => ({ value: getTagKeyColumnId(key), label: key, group: 'Tags' }));
	return [...base, ...tagOptions];
};

export const fieldLabel = (field: string): string =>
	(BASE_FIELD_LABELS as Record<string, string>)[field] ?? printAlertExpressionField(field);

// ---------- AST <-> builder ----------

// A leaf becomes a rule; a NOT around a leaf becomes the rule's NOT; a NOT around a
// group becomes the group's NOT; AND/OR become groups. The root is always a group, so
// a single rule reads as a one-item AND group.
const toBuilderNode = (node: AlertExpression, not = false): BuilderNode => {
	switch (node.type) {
		case 'not':
			return toBuilderNode(node.item, !not);
		case 'leaf':
			return { kind: 'rule', id: builderId(), not, field: node.field, op: node.op, value: node.value ?? '' };
		case 'and':
		case 'or':
			return {
				kind: 'group',
				id: builderId(),
				not,
				join: node.type,
				items: node.items.map((item) => toBuilderNode(item)),
			};
	}
};

export const expressionToBuilder = (expression: AlertExpression): BuilderGroup => {
	const node = toBuilderNode(expression);
	if (node.kind === 'group' && !node.not) return node;
	return { kind: 'group', id: builderId(), not: false, join: 'and', items: [node] };
};

export const textToBuilder = (text: string): BuilderGroup => {
	const parsed = parseAlertExpression(text);
	return parsed.ok ? expressionToBuilder(parsed.expression) : newGroup();
};

// A rule is complete when it has a field (a tag field needs its key: "Other tag…" with
// nothing typed is not one) and, for operators that take one, a value. The value is
// taken exactly as written — spaces included, a lone space included: the engine treats
// them as significant, so the builder must not quietly trim what the text tab accepted.
const hasField = (field: string): boolean =>
	isTagKeyColumn(field) ? field.slice('tagKey:'.length).trim() !== '' : field.trim() !== '';

export const isRuleComplete = (rule: BuilderRule): boolean =>
	hasField(rule.field) && (!operatorTakesValue(rule.op) || rule.value !== '');

// Builder -> AST, dropping incomplete rules and empty groups; null when nothing is left.
const toExpression = (node: BuilderNode): AlertExpression | null => {
	if (node.kind === 'rule') {
		if (!isRuleComplete(node)) return null;
		const leaf: AlertExpression = operatorTakesValue(node.op)
			? { type: 'leaf', field: node.field, op: node.op, value: node.value }
			: { type: 'leaf', field: node.field, op: node.op };
		return node.not ? { type: 'not', item: leaf } : leaf;
	}
	const items = node.items.map(toExpression).filter((item): item is AlertExpression => item !== null);
	if (items.length === 0) return null;
	const inner: AlertExpression = items.length === 1 ? items[0] : { type: node.join, items };
	return node.not ? { type: 'not', item: inner } : inner;
};

export const builderToExpression = (root: BuilderGroup): AlertExpression | null => toExpression(root);

export const builderToText = (root: BuilderGroup): string => {
	const expression = builderToExpression(root);
	return expression ? printAlertExpression(expression) : '';
};

// Rules the builder holds that will not make it into the expression.
export const incompleteRuleCount = (node: BuilderNode): number =>
	node.kind === 'rule'
		? isRuleComplete(node)
			? 0
			: 1
		: node.items.reduce((n, item) => n + incompleteRuleCount(item), 0);

// ---------- immutable edits by id ----------

const mapNode = (node: BuilderNode, id: string, update: (node: BuilderNode) => BuilderNode): BuilderNode => {
	if (node.id === id) return update(node);
	if (node.kind === 'group') return { ...node, items: node.items.map((item) => mapNode(item, id, update)) };
	return node;
};

export const updateNode = (root: BuilderGroup, id: string, update: (node: BuilderNode) => BuilderNode): BuilderGroup =>
	mapNode(root, id, update) as BuilderGroup;

export const removeNode = (root: BuilderGroup, id: string): BuilderGroup => {
	const prune = (node: BuilderGroup): BuilderGroup => ({
		...node,
		items: node.items.filter((item) => item.id !== id).map((item) => (item.kind === 'group' ? prune(item) : item)),
	});
	return prune(root);
};

export const appendToGroup = (root: BuilderGroup, groupId: string, item: BuilderNode): BuilderGroup =>
	updateNode(root, groupId, (node) => (node.kind === 'group' ? { ...node, items: [...node.items, item] } : node));

// ---------- summaries ----------

const countLeaves = (node: AlertExpression): number => {
	if (node.type === 'leaf') return 1;
	if (node.type === 'not') return countLeaves(node.item);
	return node.items.reduce((n, item) => n + countLeaves(item), 0);
};

// "3 conditions" — for the chip and the sidebar row, where the full text would not fit.
export const describeExpressionText = (text: string): string => {
	const parsed = parseAlertExpression(text);
	if (!parsed.ok) return 'Advanced filter';
	const n = countLeaves(parsed.expression);
	return `${n} condition${n === 1 ? '' : 's'}`;
};
