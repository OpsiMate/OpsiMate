import {
	AlertFacetsResult,
	buildVocabulary,
	knownFilterValues,
	sanitizeExpression,
	sanitizeFilters,
	validateFilters,
} from '@OpsiMate/shared';
import { describe, expect, test } from 'vitest';

// The filter vocabulary shared by the AI filter-from-text feature (drops what it cannot
// validate) and the MCP tools (rejects it, naming what would be accepted).

const facets: AlertFacetsResult = {
	facets: {
		status: { Firing: 3 },
		severity: { Critical: 1, Warning: 2 },
		type: { Custom: 3 },
		alertName: { 'DB down': 1, 'Disk full': 2 },
		owner: { Unassigned: 2, 'Idan L': 1 },
		'tagKey:env': { prod: 2, staging: 1 },
	},
	total: 3,
	silencedTotal: 0,
	tagKeys: [{ key: 'env', label: 'Env', values: ['prod', 'staging'] }],
};

describe('validateFilters', () => {
	test('canonicalises casing and keeps "!field" exclusions on the same vocabulary', () => {
		const result = validateFilters({ severity: ['critical', 'WARNING'], '!status': ['firing'] }, facets);
		expect(result).toEqual({ ok: true, filters: { severity: ['Critical', 'Warning'], '!status': ['Firing'] } });
	});

	test('fixed values validate even when no alert carries them right now', () => {
		expect(validateFilters({ status: ['Resolved', 'Silenced'] }, facets)).toEqual({
			ok: true,
			filters: { status: ['Resolved', 'Silenced'] },
		});
		// "Unassigned" is what an unowned alert presents, whatever the facets say.
		expect(
			validateFilters({ owner: ['unassigned'] }, { ...facets, facets: { ...facets.facets, owner: {} } })
		).toEqual({ ok: true, filters: { owner: ['Unassigned'] } });
	});

	test('an unknown value is rejected with the known values listed', () => {
		const result = validateFilters({ severity: ['Blocker'] }, facets);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.problems).toHaveLength(1);
		expect(result.problems[0]).toContain('"Blocker"');
		expect(result.problems[0]).toContain('"Critical"');
		expect(result.problems[0]).toContain('"Info"');
	});

	test('an unknown field is rejected with the known fields and tag fields listed', () => {
		const result = validateFilters({ priority: ['P1'] }, facets);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.problems[0]).toContain('"priority"');
		expect(result.problems[0]).toContain('severity');
		expect(result.problems[0]).toContain('tagKey:env');
	});

	test('every problem is reported, not just the first', () => {
		const result = validateFilters({ priority: ['P1'], severity: ['Blocker'], status: ['Firing'] }, facets);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.problems).toHaveLength(2);
	});

	test('alertName and tag values are free text and pass through untouched', () => {
		const filters = { alertName: ['anything'], 'tagKey:env': ['PROD', 'nowhere'], '!tagKey:region': ['eu'] };
		expect(validateFilters(filters, facets)).toEqual({ ok: true, filters });
	});

	test('values are deduplicated after canonicalisation', () => {
		expect(validateFilters({ severity: ['critical', 'Critical'] }, facets)).toEqual({
			ok: true,
			filters: { severity: ['Critical'] },
		});
	});
});

describe('sanitizeFilters (the AI feature keeps dropping silently)', () => {
	test('drops unknown fields and values, keeps the canonical rest', () => {
		expect(
			sanitizeFilters(
				{
					severity: ['critical', 'Blocker'],
					priority: ['P1'],
					alertName: ['x'],
					'tagKey:env': ['PROD'],
					bad: 'no',
				},
				facets
			)
		).toEqual({ severity: ['Critical'], 'tagKey:env': ['prod'] });
	});

	test('the vocabulary carries the fixed values and skips alertName', () => {
		const vocabulary = buildVocabulary(facets);
		expect(vocabulary.status).toEqual(['Firing', 'Muted', 'Silenced', 'Resolved']);
		expect(vocabulary.severity).toEqual(['Emergency', 'Critical', 'Warning', 'Info']);
		expect(vocabulary['tagKey:env']).toEqual(['prod', 'staging']);
		expect(vocabulary.alertName).toBeUndefined();
	});
});

describe('knownFilterValues', () => {
	const emptyFacets: AlertFacetsResult = { facets: {}, total: 0, silencedTotal: 0, tagKeys: [] };

	test('a field with static values only returns the static enum', () => {
		expect(knownFilterValues('status', emptyFacets)).toEqual(['Firing', 'Muted', 'Silenced', 'Resolved']);
		expect(knownFilterValues('severity', emptyFacets)).toEqual(['Emergency', 'Critical', 'Warning', 'Info']);
	});

	test('a field whose values come only from facets returns the facet values', () => {
		expect(knownFilterValues('type', facets)).toEqual(['Custom']);
		expect(knownFilterValues('tagKey:env', facets)).toEqual(['prod', 'staging']);
	});

	test('a field with both returns each value once, static values first', () => {
		const severityFacets: AlertFacetsResult = {
			...facets,
			facets: { ...facets.facets, severity: { Warning: 2, Critical: 1, Custom: 3 } },
		};
		// Static values come first in enum order, duplicates are dropped, and the
		// facet-only Custom value is retained after them.
		expect(knownFilterValues('severity', severityFacets)).toEqual([
			'Emergency',
			'Critical',
			'Warning',
			'Info',
			'Custom',
		]);
		expect(knownFilterValues('status', facets)).toEqual(['Firing', 'Muted', 'Silenced', 'Resolved']);
	});

	test('an unknown field has no known values', () => {
		expect(knownFilterValues('priority', facets)).toEqual([]);
		expect(knownFilterValues('priority', emptyFacets)).toEqual([]);
	});
});

describe("sanitizeExpression (the AI feature's advanced filter)", () => {
	test('returns the canonical text of an expression that names only known fields', () => {
		expect(sanitizeExpression('(env = prod OR env = staging) AND NOT alertName contains "noise"', facets)).toBe(
			'(env = "prod" OR env = "staging") AND NOT alertName contains "noise"'
		);
	});

	test('canonicalises fixed-vocabulary values and tag key casing', () => {
		expect(sanitizeExpression('severity = critical AND ENV != Prod AND owner = "idan l"', facets)).toBe(
			'severity = "Critical" AND env != "Prod" AND owner = "Idan L"'
		);
	});

	test('leaves contains / starts with values alone', () => {
		expect(sanitizeExpression('severity contains crit', facets)).toBe('severity contains "crit"');
	});

	test('drops the whole expression when it names a tag no alert carries', () => {
		expect(sanitizeExpression('env = prod AND region = eu', facets)).toBeUndefined();
	});

	test('drops an expression whose canonical form would exceed the caps', () => {
		// 199 leaves of 23 characters parse (4577 < 5000) but print past the cap (+8 each).
		const text = Array.from({ length: 199 }, () => 'env=abcdefghijklmnopqr').join('&');
		expect(text.length).toBeLessThan(5000);
		expect(sanitizeExpression(text, facets)).toBeUndefined();
	});

	test('drops an expression that parses but is too long to send once URL-encoded', () => {
		expect(sanitizeExpression(`alertName = "${'漢'.repeat(1500)}"`, facets)).toBeUndefined();
	});

	test('drops what does not parse, and anything that is not a string', () => {
		expect(sanitizeExpression('env = (', facets)).toBeUndefined();
		expect(sanitizeExpression('   ', facets)).toBeUndefined();
		expect(sanitizeExpression(42, facets)).toBeUndefined();
		expect(sanitizeExpression(undefined, facets)).toBeUndefined();
	});
});
