import { Alert, AlertSeverity } from '@OpsiMate/shared';
import {
	SEVERITY_LABELS,
	SEVERITY_RANK,
	SEVERITY_ROW_CLASSES,
	SEVERITY_TEXT_CLASSES,
	getAlertSeverity,
} from '@/components/Alerts/utils/severity.utils';
import { describe, expect, test } from 'vitest';
import { buildAlert } from './fixtures/alert';

describe('getAlertSeverity', () => {
	test('prefers explicit severity over severity and priority tags', () => {
		const alert = buildAlert({
			severity: AlertSeverity.INFO,
			tags: { severity: 'critical', priority: 'P1' },
		});

		expect(getAlertSeverity(alert)).toBe(AlertSeverity.INFO);
	});

	test('falls back from the severity tag to the priority tag, then the default', () => {
		// severity is omitted on these alerts so the tag fallback chain is what runs.
		expect(
			getAlertSeverity(buildAlert({ severity: undefined, tags: { severity: 'critical', priority: 'P5' } }))
		).toBe(AlertSeverity.CRITICAL);
		expect(getAlertSeverity(buildAlert({ severity: undefined, tags: { priority: 'P1' } }))).toBe(
			AlertSeverity.CRITICAL
		);
		expect(getAlertSeverity(buildAlert({ severity: undefined, tags: {} }))).toBe(AlertSeverity.WARNING);
		// Deliberately invalid shape (every field, including tags, missing): the function
		// must tolerate it, which is the point of this assertion.
		expect(getAlertSeverity({} as unknown as Alert)).toBe(AlertSeverity.WARNING);
	});
});

describe('severity display helpers', () => {
	test('ranks critical above warning above info', () => {
		expect(SEVERITY_RANK[AlertSeverity.EMERGENCY]).toBeGreaterThan(SEVERITY_RANK[AlertSeverity.CRITICAL]);
		expect(SEVERITY_RANK[AlertSeverity.CRITICAL]).toBeGreaterThan(SEVERITY_RANK[AlertSeverity.WARNING]);
		expect(SEVERITY_RANK[AlertSeverity.WARNING]).toBeGreaterThan(SEVERITY_RANK[AlertSeverity.INFO]);
	});

	test('defines every exported map for every severity', () => {
		for (const severity of Object.values(AlertSeverity)) {
			expect(Object.prototype.hasOwnProperty.call(SEVERITY_RANK, severity)).toBe(true);
			expect(Object.prototype.hasOwnProperty.call(SEVERITY_LABELS, severity)).toBe(true);
			expect(Object.prototype.hasOwnProperty.call(SEVERITY_ROW_CLASSES, severity)).toBe(true);
			expect(Object.prototype.hasOwnProperty.call(SEVERITY_TEXT_CLASSES, severity)).toBe(true);
		}
	});
});
