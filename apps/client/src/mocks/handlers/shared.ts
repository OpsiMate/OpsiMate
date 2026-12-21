import { AlertHistoryData, AlertHistoryEventType } from '@OpsiMate/shared';
import { getPlaygroundUser, playgroundState } from '../state';

export const API_BASE = '*/api/v1';

export const nowIso = () => new Date().toISOString();

export const PLAYGROUND_ACTOR = getPlaygroundUser().fullName;
export const SECONDARY_ACTOR = 'Dana Cohen';

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Appends a live event to an alert's history (newest first).
export const pushAlertEvent = (alertId: string, event: AlertHistoryData): void => {
	if (!playgroundState.alertHistoryEvents[alertId]) {
		playgroundState.alertHistoryEvents[alertId] = [];
	}
	playgroundState.alertHistoryEvents[alertId].unshift(event);
};

export const ownerNameById = (ownerId: string | null): string => {
	if (!ownerId) return 'someone';
	return playgroundState.users.find((u) => u.id === ownerId)?.fullName ?? `user #${ownerId}`;
};

export const recordOwnerEvent = (ownerId: string | null): AlertHistoryData => ({
	date: nowIso(),
	eventType: ownerId ? AlertHistoryEventType.OWNER_ASSIGNED : AlertHistoryEventType.OWNER_UNASSIGNED,
	actorName: PLAYGROUND_ACTOR,
	description: ownerId ? `Assigned to ${ownerNameById(ownerId)}` : 'Owner removed',
});

export const isPlaygroundModeFromEnv = (): boolean => {
	if (typeof window === 'undefined') return false;
	return import.meta.env.VITE_PLAYGROUND_MODE === 'true';
};

export const shouldBlockWriteOperation = (): boolean => {
	return isPlaygroundModeFromEnv();
};
