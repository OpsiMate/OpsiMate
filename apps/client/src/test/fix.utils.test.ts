import { describe, expect, test } from 'vitest';
import { Alert, AlertFix, normalizeAlertFix } from '@OpsiMate/shared';
import { getAlertFix } from '@/components/Alerts/utils/fix.utils';
import { buildAlert } from './fixtures/alert';

describe('normalizeAlertFix', () => {
	test('recognizes manual synonyms', () => {
		for (const v of ['manual', 'Manual Fix', 'MANUALFIX', 'manual_fix', 'manual-fix']) {
			expect(normalizeAlertFix(v)).toBe(AlertFix.MANUAL);
		}
	});

	test('recognizes auto synonyms', () => {
		for (const v of ['auto', 'Auto Fix', 'autofix', 'AUTOMATIC', 'automated', 'auto_fix']) {
			expect(normalizeAlertFix(v)).toBe(AlertFix.AUTO);
		}
	});

	test('unknown or missing values are null — no default, unlike severity', () => {
		expect(normalizeAlertFix('sometimes')).toBeNull();
		expect(normalizeAlertFix('')).toBeNull();
		expect(normalizeAlertFix(undefined)).toBeNull();
		expect(normalizeAlertFix(null)).toBeNull();
	});

	test('prototype keys in user-controlled input do not resolve', () => {
		expect(normalizeAlertFix('constructor')).toBeNull();
		expect(normalizeAlertFix('__proto__')).toBeNull();
	});
});

describe('getAlertFix', () => {
	test('reads the fix tag; absent tag is null', () => {
		expect(getAlertFix(buildAlert({ tags: { fix: 'manual' } }))).toBe(AlertFix.MANUAL);
		expect(getAlertFix(buildAlert({ tags: { fix: 'auto' } }))).toBe(AlertFix.AUTO);
		expect(getAlertFix(buildAlert({ tags: {} }))).toBeNull();
		// Deliberately invalid shape (tags missing entirely): getAlertFix must tolerate it,
		// which is the point of this assertion.
		expect(getAlertFix({} as unknown as Alert)).toBeNull();
	});
});
