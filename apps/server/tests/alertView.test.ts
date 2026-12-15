import { describe, expect, test } from 'vitest';
import {
	Alert,
	AlertFix,
	AlertSeverity,
	AlertStatus,
	getAlertPrimaryTag,
	getTagKeyColumnId,
	getTagKeyValue,
	hasAlertTags,
	isAutoFixed,
} from '@OpsiMate/shared';

const makeAlert = (tags: Alert['tags']): Alert => ({
	id: 'test-alert',
	type: 'Custom',
	status: AlertStatus.FIRING,
	severity: AlertSeverity.WARNING,
	createdAt: '2026-10-01T10:00:00.000Z',
	startsAt: '2026-10-01T10:00:00.000Z',
	updatedAt: '2026-10-01T10:00:00.000Z',
	alertUrl: '',
	alertName: 'CPU high',
	isSilenced: false,
	isMuted: false,
	tags,
});

// Alert requires tags, but the view helpers also handle payloads missing the property.
const withoutTags = (): Alert => {
	const alert = makeAlert({});
	Reflect.deleteProperty(alert, 'tags');
	return alert;
};

describe('hasAlertTags', () => {
	test('returns false for missing or empty tags', () => {
		expect(hasAlertTags(withoutTags())).toBe(false);
		expect(hasAlertTags(makeAlert({}))).toBe(false);
	});

	test('ignores internal tags and empty values', () => {
		expect(hasAlertTags(makeAlert({ severity: 'critical', fix: 'auto' }))).toBe(false);
		expect(hasAlertTags(makeAlert({ site: '' }))).toBe(false);
	});

	test('recognizes a visible tag', () => {
		expect(hasAlertTags(makeAlert({ site: 'west' }))).toBe(true);
	});
});

describe('getAlertPrimaryTag', () => {
	test('returns undefined when there is no visible tag', () => {
		expect(getAlertPrimaryTag(withoutTags())).toBeUndefined();
		expect(getAlertPrimaryTag(makeAlert({}))).toBeUndefined();
		expect(getAlertPrimaryTag(makeAlert({ severity: 'warning', fix: 'manual' }))).toBeUndefined();
	});

	test('returns the value of a single tag', () => {
		expect(getAlertPrimaryTag(makeAlert({ site: 'west' }))).toBe('west');
	});

	test('returns the first nonempty visible value in object entry order', () => {
		const alert = makeAlert({ severity: 'warning', fix: 'auto', team: '', site: 'west', env: 'dev' });
		expect(getAlertPrimaryTag(alert)).toBe('west');
	});
});

describe('getTagKeyValue', () => {
	const siteColumn = getTagKeyColumnId('site');

	test('reads the requested tag even when it is not the primary tag', () => {
		expect(getTagKeyValue(makeAlert({ env: 'dev', site: 'west' }), siteColumn)).toBe('west');
	});

	test('returns an empty string for a missing key or tags property', () => {
		expect(getTagKeyValue(makeAlert({ env: 'dev' }), siteColumn)).toBe('');
		expect(getTagKeyValue(withoutTags(), siteColumn)).toBe('');
	});

	test('ignores a bare key or an unrelated column', () => {
		const alert = makeAlert({ site: 'west' });
		expect(getTagKeyValue(alert, 'site')).toBe('');
		expect(getTagKeyValue(alert, 'severity')).toBe('');
	});
});

describe('isAutoFixed', () => {
	test('distinguishes automatic and manual fixes', () => {
		expect(isAutoFixed(makeAlert({ fix: AlertFix.AUTO }))).toBe(true);
		expect(isAutoFixed(makeAlert({ fix: AlertFix.MANUAL }))).toBe(false);
	});

	test('normalizes the fix tag before classifying it', () => {
		expect(isAutoFixed(makeAlert({ fix: ' Automatic ' }))).toBe(true);
	});

	test('returns false for an unknown or missing fix', () => {
		expect(isAutoFixed(makeAlert({ fix: 'unknown' }))).toBe(false);
		expect(isAutoFixed(makeAlert({}))).toBe(false);
		expect(isAutoFixed(withoutTags())).toBe(false);
	});
});
