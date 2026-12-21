import { AlertHistoryEventType, AlertStatus, AUTO_FIX_RESOLVE_REFUSED, isAutoFixed } from '@OpsiMate/shared';
import { HttpResponse } from 'msw';
import { getPlaygroundUser, playgroundState, randomId } from '../state';
import { nowIso, PLAYGROUND_ACTOR, pushAlertEvent, recordOwnerEvent } from './shared';

// The playground's single-alert mutations, shared by the per-alert routes and the bulk
// route so both paths change state identically (mirrors the server, where the bulk
// endpoint loops the same single-alert methods the individual routes use). Each returns
// the mutated alert (or true for pure side-effects), null/false when the id is unknown.

export const silencePlaygroundAlert = (alertId: string, silencedUntil: string | null, comment?: string) => {
	const alert = playgroundState.alerts.find((a) => a.id === alertId);
	if (!alert) return null;
	// silencedUntil is always overwritten so re-silencing restarts the timer; the
	// optional note becomes a regular comment.
	const silenceComment = typeof comment === 'string' ? comment.trim() : '';
	alert.isSilenced = true;
	alert.silencedUntil = silencedUntil;
	alert.updatedAt = nowIso();
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.SILENCED,
		actorName: PLAYGROUND_ACTOR,
		description: alert.silencedUntil ? `Alert silenced until ${alert.silencedUntil}` : 'Alert silenced',
	});
	// The silencer takes ownership of the alert (mirrors the server).
	alert.ownerId = getPlaygroundUser().id;
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.OWNER_ASSIGNED,
		actorName: PLAYGROUND_ACTOR,
		description: `Assigned to ${PLAYGROUND_ACTOR}`,
	});
	if (silenceComment) {
		playgroundState.alertComments.push({
			id: `comment-${randomId()}`,
			alertId,
			userId: getPlaygroundUser().id,
			comment: silenceComment,
			createdAt: nowIso(),
			updatedAt: nowIso(),
		});
	}
	return alert;
};

export const unsilencePlaygroundAlert = (alertId: string) => {
	const alert = playgroundState.alerts.find((a) => a.id === alertId);
	if (!alert) return null;
	alert.isSilenced = false;
	alert.silencedUntil = null;
	alert.updatedAt = nowIso();
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.UNSILENCED,
		actorName: PLAYGROUND_ACTOR,
		description: 'Alert unsilenced',
	});
	return alert;
};

export const assignPlaygroundAlertOwner = (alertId: string, ownerId: string | null) => {
	const alert = playgroundState.alerts.find((a) => a.id === alertId);
	if (!alert) return null;
	alert.ownerId = ownerId;
	alert.updatedAt = nowIso();
	pushAlertEvent(alertId, recordOwnerEvent(ownerId));
	return alert;
};

// The playground's user is a person: like the server, it refuses to resolve an alert its
// source fixes on its own — the whole request, 409, naming the alerts.
export const autoFixRefusal = (alertIds: string[]) => {
	const ids = new Set(alertIds);
	const autoFixed = playgroundState.alerts.filter((a) => ids.has(a.id) && isAutoFixed(a)).map((a) => a.id);
	if (autoFixed.length === 0) return null;
	return HttpResponse.json(
		{ success: false, error: AUTO_FIX_RESOLVE_REFUSED, autoFixedAlertIds: autoFixed },
		{ status: 409 }
	);
};

export const resolvePlaygroundAlert = (alertId: string, comment?: string): boolean => {
	const alertIndex = playgroundState.alerts.findIndex((a) => a.id === alertId);
	if (alertIndex === -1) return false;
	const resolveComment = typeof comment === 'string' ? comment.trim() : '';
	const alert = { ...playgroundState.alerts[alertIndex] };
	// Resolving pins the status and clears silence — an alert is either silenced or
	// resolved, never both.
	alert.status = AlertStatus.RESOLVED;
	alert.isSilenced = false;
	alert.silencedUntil = null;
	alert.updatedAt = nowIso();
	// The resolver takes ownership of the alert (mirrors the server).
	alert.ownerId = getPlaygroundUser().id;
	playgroundState.alerts.splice(alertIndex, 1);
	playgroundState.resolvedAlerts.unshift(alert);
	// The playground "Resolve" action is always a manual resolve by the playground user.
	pushAlertEvent(alertId, {
		date: nowIso(),
		eventType: AlertHistoryEventType.RESOLVED,
		actorName: PLAYGROUND_ACTOR,
		description: 'Alert resolved manually',
	});
	if (resolveComment) {
		playgroundState.alertComments.push({
			id: `comment-${randomId()}`,
			alertId,
			userId: getPlaygroundUser().id,
			comment: resolveComment,
			createdAt: nowIso(),
			updatedAt: nowIso(),
		});
	}
	return true;
};

export const commentPlaygroundAlert = (alertId: string, comment: string): boolean => {
	if (!playgroundState.alerts.some((a) => a.id === alertId)) return false;
	playgroundState.alertComments.push({
		id: `comment-${randomId()}`,
		alertId,
		userId: getPlaygroundUser().id,
		comment,
		createdAt: nowIso(),
		updatedAt: nowIso(),
	});
	return true;
};
