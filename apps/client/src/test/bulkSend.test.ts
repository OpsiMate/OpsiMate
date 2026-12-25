import { describe, expect, test } from 'vitest';
import { AlertSeverity, AlertStatus, type Action, type Alert } from '@OpsiMate/shared';
import { bulkSendActionsFor, snapshotBulkSend } from '@/components/Alerts/AlertsSelectionBar/bulkSend';

const timestamp = new Date(0).toISOString();

const makeAlert = (id: string, alertName: string, tags: Record<string, string> = {}): Alert => ({
	id,
	alertName,
	alertUrl: `https://example.com/alerts/${id}`,
	status: AlertStatus.FIRING,
	severity: AlertSeverity.CRITICAL,
	type: 'Custom',
	tags,
	startsAt: timestamp,
	updatedAt: timestamp,
	createdAt: timestamp,
	isSilenced: false,
});

const prodDiskAction: Action = {
	id: 7,
	name: 'Notify prod on-call',
	type: 'slack',
	config: { webhookUrl: 'https://hooks.slack.com/services/example', channel: '#ops' },
	labelMatchers: [{ key: 'env', value: 'prod' }],
	nameContains: 'Disk',
	createdAt: timestamp,
	updatedAt: timestamp,
};

describe('bulkSendActionsFor', () => {
	test('matches the loaded rows rather than the objects captured when rows were ticked', () => {
		const ticked = makeAlert('disk-1', 'Disk full');
		const loaded = makeAlert('disk-1', 'Disk full', { env: 'prod' });

		expect(bulkSendActionsFor([prodDiskAction], [ticked], new Map([['disk-1', loaded]]))).toEqual([prodDiskAction]);
	});

	test('stops offering an action whose matcher the loaded row no longer passes', () => {
		const ticked = makeAlert('disk-1', 'Disk full', { env: 'prod' });
		const loaded = makeAlert('disk-1', 'Disk full', { env: 'dev' });

		expect(bulkSendActionsFor([prodDiskAction], [ticked], new Map([['disk-1', loaded]]))).toEqual([]);
	});

	test('keeps a ticked row that is no longer loaded', () => {
		const ticked = makeAlert('disk-1', 'Disk full', { env: 'prod' });

		expect(bulkSendActionsFor([prodDiskAction], [ticked], new Map())).toEqual([prodDiskAction]);
	});
});

describe('snapshotBulkSend', () => {
	test('captures the loaded row details for the whole send', () => {
		const ticked = makeAlert('disk-1', 'Disk full');
		const loaded = makeAlert('disk-1', 'Disk full on /var', { env: 'prod' });

		const snapshot = snapshotBulkSend(prodDiskAction, [ticked], new Map([['disk-1', loaded]]));

		expect(snapshot.action).toBe(prodDiskAction);
		expect(snapshot.alerts).toEqual([loaded]);
	});
});
