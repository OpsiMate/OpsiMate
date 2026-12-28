import { describe, expect, it } from 'vitest';
import {
	BuilderGroup,
	BuilderRule,
	appendToGroup,
	builderToText,
	describeExpressionText,
	expressionToBuilder,
	fieldOptions,
	incompleteRuleCount,
	newGroup,
	newRule,
	removeNode,
	textToBuilder,
	updateNode,
} from './AdvancedFilter.utils';
import { parseAlertExpression } from '@OpsiMate/shared';

const rule = (overrides: Partial<BuilderRule>): BuilderRule => ({ ...newRule(), ...overrides });

const parsed = (text: string) => {
	const result = parseAlertExpression(text);
	if (result.ok === false) throw new Error(result.message);
	return result.expression;
};

describe('AdvancedFilter.utils', () => {
	describe('text -> builder', () => {
		it('turns a flat AND into one group of rules', () => {
			const root = textToBuilder('app = shark AND site = japan');
			expect(root.join).toBe('and');
			expect(root.items).toHaveLength(2);
			const [first, second] = root.items;
			expect(first.kind === 'rule' && first.field).toBe('tagKey:app');
			expect(first.kind === 'rule' && first.value).toBe('shark');
			expect(second.kind === 'rule' && second.field).toBe('tagKey:site');
		});

		it('keeps nesting and folds NOT into the rule or group it wraps', () => {
			const root = textToBuilder(
				'(app = shark AND site = japan AND NOT site = israel) AND (alertName contains "1234" OR alertName contains "213")'
			);
			expect(root.join).toBe('and');
			expect(root.items).toHaveLength(2);
			const [left, right] = root.items;
			expect(left.kind).toBe('group');
			if (left.kind !== 'group') return;
			expect(left.join).toBe('and');
			const negated = left.items[2];
			expect(negated.kind === 'rule' && negated.not).toBe(true);
			expect(right.kind === 'group' && right.join).toBe('or');
		});

		it('wraps a single leaf in a one-item AND group', () => {
			const root = textToBuilder('severity = critical');
			expect(root.join).toBe('and');
			expect(root.items).toHaveLength(1);
		});

		it('wraps a negated group so the root itself is never negated', () => {
			const root = expressionToBuilder(parsed('NOT (a = 1 OR b = 2)'));
			expect(root.not).toBe(false);
			expect(root.items).toHaveLength(1);
			const inner = root.items[0];
			expect(inner.kind === 'group' && inner.not).toBe(true);
		});

		it('falls back to an empty group for text that does not parse', () => {
			const root = textToBuilder('app = (');
			expect(root.items).toHaveLength(1);
			expect(incompleteRuleCount(root)).toBe(1);
		});
	});

	describe('builder -> text', () => {
		it('prints a round trip in canonical form', () => {
			const text = 'app = shark AND (alertName contains "1234" OR NOT site = israel)';
			expect(builderToText(textToBuilder(text))).toBe(
				builderToText(textToBuilder(builderToText(textToBuilder(text))))
			);
			expect(parseAlertExpression(builderToText(textToBuilder(text))).ok).toBe(true);
		});

		it('drops incomplete rules and empty groups', () => {
			const root: BuilderGroup = newGroup('and', [
				rule({ field: 'alertName', op: 'contains', value: '1234' }),
				rule({ field: 'tagKey:site', op: 'eq', value: '' }),
				newGroup('or', [rule({ field: 'owner', op: 'exists', value: '' }), newGroup('and', [])]),
			]);
			expect(builderToText(root)).toBe('alertName contains "1234" AND owner exists');
			expect(incompleteRuleCount(root)).toBe(1);
		});

		it('keeps values exactly as written, spaces included', () => {
			// `summary contains " disk "` must survive a reopen-and-apply unchanged.
			const text = 'summary contains " disk " AND alertName = " "';
			expect(builderToText(textToBuilder(text))).toBe(text);
			expect(incompleteRuleCount(textToBuilder(text))).toBe(0);
		});

		it('is empty when nothing is complete', () => {
			expect(builderToText(newGroup())).toBe('');
		});

		it('treats an "Other tag…" rule with no key typed as incomplete', () => {
			const root = newGroup('and', [
				rule({ field: 'tagKey:', op: 'eq', value: 'prod' }),
				rule({ field: 'tagKey:  ', op: 'eq', value: 'prod' }),
				rule({ field: 'tagKey:env', op: 'eq', value: 'prod' }),
			]);
			expect(incompleteRuleCount(root)).toBe(2);
			expect(builderToText(root)).toBe('env = "prod"');
		});

		it('does not need a value for exists / does not exist', () => {
			const root = newGroup('and', [rule({ field: 'tagKey:site', op: 'exists', value: '' })]);
			expect(incompleteRuleCount(root)).toBe(0);
			expect(builderToText(root)).toBe('site exists');
		});

		it('unwraps a one-item group and keeps its NOT', () => {
			const root = newGroup('and', [
				{ ...newGroup('or', [rule({ field: 'status', op: 'eq', value: 'firing' })]), not: true },
			]);
			expect(builderToText(root)).toBe('NOT status = "firing"');
		});
	});

	describe('edits by id', () => {
		it('updates, appends to and removes from nested groups', () => {
			const inner = newGroup('or', [rule({ field: 'owner', op: 'eq', value: 'a' })]);
			const root = newGroup('and', [rule({ field: 'status', op: 'eq', value: 'firing' }), inner]);
			const innerRule = inner.items[0];

			const updated = updateNode(root, innerRule.id, (node) =>
				node.kind === 'rule' ? { ...node, value: 'b' } : node
			);
			expect(builderToText(updated)).toBe('status = "firing" AND owner = "b"');

			const appended = appendToGroup(updated, inner.id, rule({ field: 'owner', op: 'eq', value: 'c' }));
			expect(builderToText(appended)).toBe('status = "firing" AND (owner = "b" OR owner = "c")');

			const removed = removeNode(appended, inner.id);
			expect(builderToText(removed)).toBe('status = "firing"');
		});
	});

	describe('field options', () => {
		it('lists base fields then sorted tag keys, including tags only the expression names', () => {
			const options = fieldOptions(['site', 'app'], ['tagKey:zone', 'alertName']);
			const tags = options.filter((option) => option.group === 'Tags').map((option) => option.label);
			expect(tags).toEqual(['app', 'site', 'zone']);
			expect(fieldOptions([], ['tagKey:']).filter((option) => option.group === 'Tags')).toEqual([]);
			expect(options[0]).toEqual({ value: 'alertName', label: 'Alert name', group: 'Fields' });
		});
	});

	describe('describeExpressionText', () => {
		it('counts conditions', () => {
			expect(describeExpressionText('a = 1')).toBe('1 condition');
			expect(describeExpressionText('a = 1 AND (b = 2 OR NOT c = 3)')).toBe('3 conditions');
		});

		it('has a generic label for text that does not parse', () => {
			expect(describeExpressionText('a = (')).toBe('Advanced filter');
		});
	});
});
