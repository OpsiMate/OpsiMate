import { describe, expect, it } from 'vitest';
import { AlertSeverity, normalizeAlertSeverity } from '@OpsiMate/shared';

describe('normalizeAlertSeverity', () => {
	it.each([
		['emergency', AlertSeverity.EMERGENCY],
		['FATAL', AlertSeverity.EMERGENCY],
		['p0', AlertSeverity.EMERGENCY],
		['sev0', AlertSeverity.EMERGENCY],
		['crit', AlertSeverity.CRITICAL],
		['P1', AlertSeverity.CRITICAL],
		// An integration's ordinary top level stays critical; only the explicit words above
		// reach emergency (which puts the whole app in a red state).
		[' disaster ', AlertSeverity.CRITICAL],
		['high', AlertSeverity.CRITICAL],
		['warn', AlertSeverity.WARNING],
		['average', AlertSeverity.WARNING],
		['ok', AlertSeverity.INFO],
		['P5', AlertSeverity.INFO],
	])('maps %s to %s', (value, expected) => {
		expect(normalizeAlertSeverity(value)).toBe(expected);
	});

	it.each([undefined, null, '', 'unknown', '__proto__', 'constructor', 'toString'])('falls back for %s', (value) => {
		expect(normalizeAlertSeverity(value)).toBe(AlertSeverity.WARNING);
	});

	it('ignores case and surrounding whitespace', () => {
		expect(normalizeAlertSeverity('  CRIT ')).toBe(AlertSeverity.CRITICAL);
	});
});
