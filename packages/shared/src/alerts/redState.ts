import { Alert, AlertSeverity } from '../types';
import { getAlertSeverity } from './alertView';

// The red state: while any EMERGENCY alert is firing and not silenced or muted, the
// whole app shows it (a band, a frame, the tab title). Computed server-side over the
// active snapshot and served by GET /alerts/red-state; the playground computes the same
// thing over its mock alerts.

export interface RedStateAlert {
	id: string;
	alertName: string;
	startsAt: string;
}

export interface AlertRedState {
	active: boolean;
	// Every firing, unsilenced emergency alert; `alerts` lists the earliest few of them.
	count: number;
	alerts: RedStateAlert[];
	// When the earliest of them started, for "going on for 12 minutes".
	since: string | null;
}

export const RED_STATE_MAX_LISTED = 5;

// The advanced-filter expression the banner's Open button applies on the alerts page.
export const RED_STATE_EXPRESSION = `severity = "${AlertSeverity.EMERGENCY}"`;

// Silenced or muted emergencies do not count: silencing is the escape hatch, and a
// muted alert is one the team said not to be paged for.
const isRedStateAlert = (alert: Alert): boolean =>
	getAlertSeverity(alert) === AlertSeverity.EMERGENCY && !alert.isSilenced && !alert.isMuted;

// startsAt is nullable in storage and may carry an offset, so ordering goes by the
// parsed instant, unknown times last; an unparseable earliest time leaves `since` null
// rather than throwing on every poll.
const startMs = (alert: Alert): number => {
	const ms = alert.startsAt ? Date.parse(alert.startsAt) : Number.NaN;
	return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
};

export const computeAlertRedState = (activeAlerts: Alert[]): AlertRedState => {
	const matching = activeAlerts.filter(isRedStateAlert).sort((a, b) => startMs(a) - startMs(b));
	const earliest = matching[0];
	return {
		active: matching.length > 0,
		count: matching.length,
		alerts: matching
			.slice(0, RED_STATE_MAX_LISTED)
			.map((alert) => ({ id: alert.id, alertName: alert.alertName, startsAt: alert.startsAt ?? '' })),
		since: earliest && Number.isFinite(startMs(earliest)) ? earliest.startsAt : null,
	};
};
