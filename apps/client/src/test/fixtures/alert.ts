import { type Alert, AlertSeverity, AlertStatus } from '@OpsiMate/shared';

/**
 * Builds a complete, valid `Alert` for tests so specs never need to cast a partial
 * object to `Alert`. Every required field is filled with a harmless default and the
 * caller's `overrides` are applied on top.
 */
export const buildAlert = (overrides: Partial<Alert> = {}): Alert => ({
	id: 'alert-1',
	type: 'Grafana',
	status: AlertStatus.FIRING,
	severity: AlertSeverity.WARNING,
	tags: {},
	startsAt: new Date(0).toISOString(),
	updatedAt: new Date(0).toISOString(),
	createdAt: new Date(0).toISOString(),
	alertUrl: 'https://example.test/alert-1',
	alertName: 'alert 1',
	isSilenced: false,
	...overrides,
});
