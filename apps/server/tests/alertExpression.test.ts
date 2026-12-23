import { describe, expect, test } from 'vitest';
import {
	Alert,
	AlertExpression,
	AlertSeverity,
	AlertStatus,
	ALERT_EXPRESSION_MAX_DEPTH,
	ALERT_EXPRESSION_MAX_LENGTH,
	ALERT_EXPRESSION_MAX_NODES,
	alertExpressionEncodedBytes,
	alertExpressionTransportProblem,
	alertExpressionFields,
	applyAlertListQuery,
	compileAlertExpression,
	compileAlertExpressionText,
	computeAlertFacets,
	normalizeAlertExpressionField,
	parseAlertExpression,
	printAlertExpression,
} from '@OpsiMate/shared';

// Advanced alert filters: a boolean expression over alert fields, in the text grammar of
// alertExpression.ts. These pin the grammar (what parses, how it prints back, where it
// fails), the semantics (what matches) and the engine's use of it (list and facets), the
// way alertQueryFilters.test.ts pins the sidebar record.

const parse = (text: string): AlertExpression => {
	const result = parseAlertExpression(text);
	if (!result.ok) throw new Error(`${result.message} at ${result.position} in: ${text}`);
	return result.expression;
};

const errorOf = (text: string) => {
	const result = parseAlertExpression(text);
	if (result.ok) throw new Error(`expected a parse error for: ${text}`);
	return result;
};

// New objects per case: the shared engine memoizes field values per alert object.
let counter = 0;
const makeAlert = (overrides: Partial<Alert> = {}): Alert => ({
	id: `a-${++counter}`,
	type: 'Custom',
	status: AlertStatus.FIRING,
	severity: AlertSeverity.WARNING,
	createdAt: '2026-10-01T10:00:00.000Z',
	tags: {},
	startsAt: '2026-10-01T10:00:00.000Z',
	updatedAt: '2026-10-01T20:00:00.000Z',
	alertUrl: '',
	alertName: 'CPU high',
	isSilenced: false,
	isMuted: false,
	...overrides,
});

const matches = (text: string, alert: Alert): boolean => compileAlertExpression(parse(text))(alert, []);

describe('parseAlertExpression — the grammar', () => {
	test("the user's question: two groups, inner AND with a NOT, inner OR, joined by AND", () => {
		const text =
			'(application = shark AND site = japan AND NOT site = israel) AND (alertName contains 1234 OR alertName contains 213)';
		expect(parse(text)).toEqual({
			type: 'and',
			items: [
				{
					type: 'and',
					items: [
						{ type: 'leaf', field: 'tagKey:application', op: 'eq', value: 'shark' },
						{ type: 'leaf', field: 'tagKey:site', op: 'eq', value: 'japan' },
						{ type: 'not', item: { type: 'leaf', field: 'tagKey:site', op: 'eq', value: 'israel' } },
					],
				},
				{
					type: 'or',
					items: [
						{ type: 'leaf', field: 'alertName', op: 'contains', value: '1234' },
						{ type: 'leaf', field: 'alertName', op: 'contains', value: '213' },
					],
				},
			],
		});
	});

	test('AND binds tighter than OR, and parentheses override it', () => {
		expect(parse('a = 1 OR b = 2 AND c = 3')).toEqual({
			type: 'or',
			items: [
				{ type: 'leaf', field: 'tagKey:a', op: 'eq', value: '1' },
				{
					type: 'and',
					items: [
						{ type: 'leaf', field: 'tagKey:b', op: 'eq', value: '2' },
						{ type: 'leaf', field: 'tagKey:c', op: 'eq', value: '3' },
					],
				},
			],
		});
		expect(parse('(a = 1 OR b = 2) AND c = 3').type).toBe('and');
	});

	test('symbols are accepted alongside the words: & && | || ! == !=', () => {
		expect(parse('a = 1 & b != 2 | !c == 3')).toEqual(parse('a = 1 AND b != 2 OR NOT c = 3'));
		expect(parse('a is 1 and b is not 2 or not c equals 3')).toEqual(parse('a = 1 AND b != 2 OR NOT c = 3'));
	});

	test('word operators: contains, not contains, starts with, exists, not exists, has, ~', () => {
		expect(parse('summary contains disk').type).toBe('leaf');
		expect(parse('summary not contains disk')).toEqual({
			type: 'leaf',
			field: 'summary',
			op: 'notContains',
			value: 'disk',
		});
		expect(parse('summary does not contain disk')).toEqual(parse('summary not contains disk'));
		expect(parse('alertName starts with GCP')).toEqual({
			type: 'leaf',
			field: 'alertName',
			op: 'startsWith',
			value: 'GCP',
		});
		expect(parse('alertName startswith GCP')).toEqual(parse('alertName starts with GCP'));
		expect(parse('site exists')).toEqual({ type: 'leaf', field: 'tagKey:site', op: 'exists' });
		expect(parse('site not exists')).toEqual({ type: 'leaf', field: 'tagKey:site', op: 'notExists' });
		expect(parse('summary has disk')).toEqual(parse('summary contains disk'));
		expect(parse('summary ~ disk')).toEqual(parse('summary contains disk'));
	});

	test('quoted values and fields carry spaces, parentheses, operators and escaped quotes', () => {
		expect(parse('summary contains "disk (sda1) = full"')).toEqual({
			type: 'leaf',
			field: 'summary',
			op: 'contains',
			value: 'disk (sda1) = full',
		});
		expect(parse("owner = 'Dana Levi'").type).toBe('leaf');
		expect(parse('summary contains "say \\"hi\\""')).toMatchObject({ value: 'say "hi"' });
		expect(parse('"my tag" = x')).toEqual({ type: 'leaf', field: 'tagKey:my tag', op: 'eq', value: 'x' });
	});

	test('words are case-insensitive', () => {
		expect(parse('a = 1 and b = 2 Or NoT c CONTAINS 3')).toEqual(parse('a = 1 AND b = 2 OR NOT c contains 3'));
	});

	test('errors name the problem and where it is', () => {
		expect(errorOf('')).toMatchObject({ message: 'Expression is empty', position: 0 });
		expect(errorOf('   ')).toMatchObject({ message: 'Expression is empty' });
		expect(errorOf('(a = 1')).toMatchObject({ message: 'Missing ")"', position: 6 });
		expect(errorOf('a = 1)')).toMatchObject({ message: 'Unmatched ")"', position: 5 });
		expect(errorOf('a = ')).toMatchObject({ message: expect.stringContaining('Expected a value'), position: 4 });
		expect(errorOf('a 1')).toMatchObject({ message: expect.stringContaining('Expected an operator') });
		expect(errorOf('a = 1 b = 2')).toMatchObject({ message: 'Unexpected "b"', position: 6 });
		expect(errorOf('a = "unterminated')).toMatchObject({ message: 'Unterminated quoted value', position: 4 });
		expect(errorOf('a = 1 AND')).toMatchObject({ message: 'Expected a field name' });
		expect(errorOf('a = 1 $ b = 2')).toMatchObject({ message: 'Unexpected character "$"', position: 6 });
	});

	test('limits: length, node count and nesting depth', () => {
		expect(errorOf('a'.repeat(ALERT_EXPRESSION_MAX_LENGTH + 1))).toMatchObject({
			message: expect.stringContaining('longer than'),
		});
		// Short leaves, so the node cap trips before the length cap does.
		const many = Array.from({ length: ALERT_EXPRESSION_MAX_NODES + 1 }, () => 'a=1').join(' AND ');
		expect(errorOf(many)).toMatchObject({ message: expect.stringContaining('more than') });
		const deep = '('.repeat(ALERT_EXPRESSION_MAX_DEPTH + 1) + 'a = 1' + ')'.repeat(ALERT_EXPRESSION_MAX_DEPTH + 1);
		expect(errorOf(deep)).toMatchObject({ message: expect.stringContaining('nested deeper') });
		// At the limits, fine.
		expect(
			parse('('.repeat(ALERT_EXPRESSION_MAX_DEPTH) + 'a = 1' + ')'.repeat(ALERT_EXPRESSION_MAX_DEPTH)).type
		).toBe('leaf');
	});
});

describe('field names', () => {
	test('base fields by their canonical spellings, tags by key or with a tag prefix, bare names are tags', () => {
		expect(normalizeAlertExpressionField('alertname')).toBe('alertName');
		expect(normalizeAlertExpressionField('ALERT_NAME')).toBe('alertName');
		expect(normalizeAlertExpressionField('LastComment')).toBe('lastComment');
		// Synonyms are NOT aliases: these are the tag names alerts most often carry.
		expect(normalizeAlertExpressionField('priority')).toBe('tagKey:priority');
		expect(normalizeAlertExpressionField('source')).toBe('tagKey:source');
		expect(normalizeAlertExpressionField('name')).toBe('tagKey:name');
		expect(normalizeAlertExpressionField('tag.site')).toBe('tagKey:site');
		expect(normalizeAlertExpressionField('tags.site')).toBe('tagKey:site');
		expect(normalizeAlertExpressionField('tag:site')).toBe('tagKey:site');
		expect(normalizeAlertExpressionField('tagKey:site')).toBe('tagKey:site');
		expect(normalizeAlertExpressionField('application')).toBe('tagKey:application');
		// A tag that happens to be named like a base field is reachable with the prefix.
		expect(normalizeAlertExpressionField('tag.owner')).toBe('tagKey:owner');
	});

	test('alertExpressionFields lists each field once', () => {
		expect(alertExpressionFields(parse('a = 1 AND (b = 2 OR a = 3) AND NOT alertName contains x'))).toEqual([
			'tagKey:a',
			'tagKey:b',
			'alertName',
		]);
	});
});

describe('printAlertExpression', () => {
	test.each([
		'(application = "shark" AND site = "japan" AND NOT site = "israel") AND (alertName contains "1234" OR alertName contains "213")',
		'a = "1" OR b = "2" AND c = "3"',
		'(a = "1" OR b = "2") AND c = "3"',
		'NOT (a = "1" OR b = "2")',
		'summary contains "disk (sda1) = full"',
		'"my tag" = "x"',
		'"owner" = "team-a"',
		'"tag.site" = "prod"',
		'constructor = "x"',
		'summary contains " "',
		'site exists AND env not exists',
		'summary not contains "noise" AND alertName starts with "GCP"',
	])('round-trips: %s', (text) => {
		const once = printAlertExpression(parse(text));
		expect(once).toBe(text);
		expect(parse(once)).toEqual(parse(text));
	});

	test('prints canonically whatever the input spelling', () => {
		expect(printAlertExpression(parse('a is 1 & !b has 2'))).toBe('a = "1" AND NOT b contains "2"');
		expect(printAlertExpression(parse('severity == critical'))).toBe('severity = "critical"');
	});

	test('quotes a tag key that a bare word would read back as something else', () => {
		// A tag called "owner" is not the owner field; a tag called "tag.site" is not "site".
		expect(printAlertExpression(parse('tag.owner = x'))).toBe('"owner" = "x"');
		expect(printAlertExpression(parse('tag.tag.site = prod'))).toBe('"tag.site" = "prod"');
		expect(parse('"tag.site" = prod')).toEqual({ type: 'leaf', field: 'tagKey:tag.site', op: 'eq', value: 'prod' });
		expect(parse('"status" = blue')).toEqual({ type: 'leaf', field: 'tagKey:status', op: 'eq', value: 'blue' });
	});
});

describe('the transport cap (bytes once URL-encoded)', () => {
	test('is measured with the encoder the client uses, and is not a parse error', () => {
		// '%' is 3 bytes encoded; "'" is 3 bytes with URLSearchParams (1 with encodeURIComponent).
		const percentHeavy = `summary = "${'%'.repeat(4100)}"`;
		expect(percentHeavy.length).toBeLessThan(ALERT_EXPRESSION_MAX_LENGTH);
		expect(parseAlertExpression(percentHeavy).ok).toBe(true);
		expect(alertExpressionTransportProblem(percentHeavy)).toMatch(
			/too long to send: \d+ bytes once URL-encoded, the limit is 12000/
		);
		expect(alertExpressionEncodedBytes(`a = "'"`)).toBe(
			new URLSearchParams([['e', `a = "'"`]]).toString().length - 2
		);
		expect(alertExpressionTransportProblem(`summary = "${'%'.repeat(3000)}"`)).toBeNull();
		// A saved expression over the cap still parses (and so still loads and filters):
		// the cap is for new text.
		const cjk = `summary = "${'漢'.repeat(1500)}"`;
		expect(parseAlertExpression(cjk).ok).toBe(true);
		expect(alertExpressionTransportProblem(cjk)).not.toBeNull();
	});
});

describe('column-backed evaluation', () => {
	test('answers the same past the retained-column cap as under it, on the same array', () => {
		// 40 distinct tag fields exceed the 32 columns the engine keeps per array; the
		// ones past the cap are built per request. Results must not depend on which.
		const alerts = Array.from({ length: 50 }, (_, i) =>
			makeAlert({
				id: `a${i}`,
				tags: Object.fromEntries(
					Array.from({ length: 40 }, (_, k) => [`k${k}`, i % (k + 2) === 0 ? 'hit' : 'miss'])
				),
			})
		);
		const text = Array.from({ length: 40 }, (_, k) => `k${k} = hit`).join(' OR ');
		const expected = alerts.filter((alert) => Object.values(alert.tags ?? {}).includes('hit')).length;
		const first = applyAlertListQuery(alerts, [], { filters: {}, expression: text }).total;
		const second = applyAlertListQuery(alerts, [], { filters: {}, expression: text }).total;
		const reversed = applyAlertListQuery(alerts, [], {
			filters: {},
			expression: Array.from({ length: 40 }, (_, k) => `k${39 - k} = hit`).join(' OR '),
		}).total;
		expect(first).toBe(expected);
		expect(second).toBe(expected);
		expect(reversed).toBe(expected);
		expect(computeAlertFacets(alerts, {}, ['severity'], [], undefined, text).facets.severity).toEqual(
			computeAlertFacets(
				alerts.filter((alert) => Object.values(alert.tags ?? {}).includes('hit')),
				{},
				['severity'],
				[]
			).facets.severity
		);
	});
});

describe('names that collide with Object.prototype', () => {
	test('are tag keys like any other, never inherited properties', () => {
		expect(parse('constructor = x')).toEqual({ type: 'leaf', field: 'tagKey:constructor', op: 'eq', value: 'x' });
		expect(parse('site = constructor').type).toBe('leaf');
		expect(parse('__proto__ exists')).toEqual({ type: 'leaf', field: 'tagKey:__proto__', op: 'exists' });
	});

	test('a missing tag with such a name is missing, not Object.constructor', () => {
		const alert = makeAlert({ tags: {} });
		expect(matches('tag.constructor exists', alert)).toBe(false);
		expect(matches('toString not exists', alert)).toBe(true);
		expect(matches('constructor = x', makeAlert({ tags: { constructor: 'x' } }))).toBe(true);
	});
});

describe('matching', () => {
	test('a quoted value keeps its spaces', () => {
		expect(matches('summary contains " "', makeAlert({ summary: 'disk' }))).toBe(false);
		expect(matches('summary contains " "', makeAlert({ summary: 'disk full' }))).toBe(true);
		expect(matches('summary = "disk "', makeAlert({ summary: 'disk ' }))).toBe(true);
		expect(matches('summary = "disk "', makeAlert({ summary: 'disk' }))).toBe(false);
	});

	const alert = makeAlert({
		alertName: 'GCP Cloud Build Pipeline Failure - US-East 1234',
		summary: 'Build <b>failed</b> on main',
		severity: AlertSeverity.CRITICAL,
		tags: { application: 'shark', site: 'japan', env: '' },
		lastComment: 'looking into it',
	});

	test('equality and contains are case-insensitive and read the display values', () => {
		expect(matches('severity = critical', alert)).toBe(true);
		expect(matches('severity = CRITICAL', alert)).toBe(true);
		expect(matches('severity = warning', alert)).toBe(false);
		expect(matches('status = firing', alert)).toBe(true);
		expect(matches('type = custom', alert)).toBe(true);
		expect(matches('owner = unassigned', alert)).toBe(true);
		expect(matches('alertName contains "us-east"', alert)).toBe(true);
		expect(matches('alertName starts with gcp', alert)).toBe(true);
		expect(matches('summary contains failed', alert)).toBe(true);
		expect(matches('lastComment contains looking', alert)).toBe(true);
	});

	test('tags: eq / neq / exists; an empty or missing tag does not exist', () => {
		expect(matches('application = shark', alert)).toBe(true);
		expect(matches('application != shark', alert)).toBe(false);
		expect(matches('site != israel', alert)).toBe(true);
		expect(matches('site exists', alert)).toBe(true);
		expect(matches('env exists', alert)).toBe(false);
		expect(matches('region exists', alert)).toBe(false);
		expect(matches('region not exists', alert)).toBe(true);
		// A missing tag is "not equal" and "not contains" anything.
		expect(matches('region != x', alert)).toBe(true);
		expect(matches('region not contains x', alert)).toBe(true);
		expect(matches('region = x', alert)).toBe(false);
	});

	test('status follows the sidebar: Silenced wins over Muted wins over the lifecycle', () => {
		expect(matches('status = silenced', makeAlert({ isSilenced: true, isMuted: true }))).toBe(true);
		expect(matches('status = muted', makeAlert({ isMuted: true }))).toBe(true);
		expect(matches('status = resolved', makeAlert({ status: AlertStatus.RESOLVED }))).toBe(true);
	});

	test("the user's question, end to end", () => {
		const q =
			'(application = shark AND site = japan AND NOT site = israel) AND (alertName contains 1234 OR alertName contains 213)';
		expect(matches(q, alert)).toBe(true);
		expect(matches(q, makeAlert({ ...alert, tags: { application: 'shark', site: 'israel' } }))).toBe(false);
		expect(matches(q, makeAlert({ ...alert, alertName: 'Disk full' }))).toBe(false);
		expect(matches(q, makeAlert({ ...alert, alertName: 'Node 213 down' }))).toBe(true);
	});

	test('an unparseable text constrains nothing', () => {
		expect(compileAlertExpressionText('a = ')).toBeNull();
		expect(compileAlertExpressionText('')).toBeNull();
		expect(compileAlertExpressionText(undefined)).toBeNull();
	});
});

describe('in the engine', () => {
	const alerts = [
		makeAlert({ alertName: 'Node 1234 down', tags: { application: 'shark', site: 'japan' } }),
		makeAlert({ alertName: 'Node 1234 down', tags: { application: 'shark', site: 'israel' } }),
		makeAlert({ alertName: 'Node 213 slow', tags: { application: 'shark', site: 'japan' } }),
		makeAlert({ alertName: 'Disk full', tags: { application: 'shark', site: 'japan' } }),
		makeAlert({ alertName: 'Node 1234 down', tags: { application: 'whale', site: 'japan' } }),
	];
	const q =
		'(application = shark AND site = japan AND NOT site = israel) AND (alertName contains 1234 OR alertName contains 213)';

	test('applyAlertListQuery ANDs the expression with filters and search', () => {
		expect(applyAlertListQuery(alerts, [], { expression: q }).items.map((a) => a.alertName)).toEqual([
			'Node 1234 down',
			'Node 213 slow',
		]);
		expect(applyAlertListQuery(alerts, [], { expression: q, search: 'slow' }).total).toBe(1);
		expect(applyAlertListQuery(alerts, [], { expression: q, filters: { 'tagKey:site': ['israel'] } }).total).toBe(
			0
		);
		// Unparseable: the page is unconstrained rather than empty.
		expect(applyAlertListQuery(alerts, [], { expression: 'a = ' }).total).toBe(alerts.length);
	});

	test('computeAlertFacets counts under the expression, for every field', () => {
		const facets = computeAlertFacets(alerts, {}, ['alertName', 'tagKey:site'], [], undefined, q);
		expect(facets.facets['alertName']).toEqual({ 'Node 1234 down': 1, 'Node 213 slow': 1 });
		expect(facets.facets['tagKey:site']).toEqual({ japan: 2 });
		// The total is the window's, as before: the expression is a filter, not the dataset.
		expect(facets.total).toBe(alerts.length);
	});
});
