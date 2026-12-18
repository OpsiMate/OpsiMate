import { describe, expect, test } from 'vitest';
import { csvField, csvRecord, normalizeLineBreaks, neutralizeFormula, toCsv } from '@/lib/csv';

// The shared helper is the single place the formula guard lives, so it gets its own tests:
// the two exports (alerts table, history timeline) are covered by their own suites, but a
// regression here would reach a downloaded file in both of them.

describe('csvField', () => {
	test('quotes every field, doubles embedded quotes and keeps comma-bearing values in one cell', () => {
		expect(csvField('plain')).toBe('"plain"');
		expect(csvField('a,b')).toBe('"a,b"');
		expect(csvField('said "hi"')).toBe('"said ""hi"""');
		expect(csvField('')).toBe('""');
	});

	test('normalizes line breaks to CRLF before the guard decides, so a leading LF is neutralized', () => {
		// A bare LF is not a formula trigger, but the cell it becomes starts with CR, which is.
		expect(normalizeLineBreaks('\n=1+1')).toBe('\r\n=1+1');
		expect(csvField('\n=1+1')).toBe('"\'\r\n=1+1"');
		expect(csvField('\r\n=1+1')).toBe('"\'\r\n=1+1"');
		// A break that is not leading keeps the text intact and gets no apostrophe.
		expect(csvField('one\rtwo')).toBe('"one\r\ntwo"');
	});

	test('a value starting with any formula trigger gets the literal-text apostrophe', () => {
		for (const trigger of ['=', '+', '-', '@', '\t', '\r']) {
			expect(neutralizeFormula(`${trigger}RISK`)).toBe(`'${trigger}RISK`);
		}
		expect(neutralizeFormula('safe')).toBe('safe');
	});
});

describe('csvRecord and toCsv', () => {
	test('a record joins its fields; a file is the header plus one line per row, CRLF-separated', () => {
		expect(csvRecord(['a', 'b'])).toBe('"a","b"');
		expect(toCsv(['x', 'y'], [['1', '2']])).toBe('"x","y"\r\n"1","2"');
	});

	test('a header alone is a valid, non-empty file', () => {
		expect(toCsv(['only'], [])).toBe('"only"');
	});
});
