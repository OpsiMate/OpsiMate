import { Action, Alert } from '@OpsiMate/shared';
import { actionMatchesAlert } from '@/lib/actions';
import { resolveSelected } from '../alertsCsv.utils';

// What a "Send to…" click works on: the selection resolved against the rows loaded now
// (polling replaces the selected objects), captured at the click and kept for the whole
// dialog so a refetch halfway through the run cannot swap an alert's details.
export interface BulkSendRequest {
	action: Action;
	alerts: Alert[];
}

// The actions offered on the selection bar: the ones whose matcher accepts at least one
// of the selected alerts, matched on the current rows rather than the objects captured
// when the rows were ticked.
export const bulkSendActionsFor = (actions: Action[], selected: Alert[], loadedById: Map<string, Alert>): Action[] => {
	const resolved = resolveSelected(selected, loadedById);
	return actions.filter((action) => resolved.some((alert) => actionMatchesAlert(action, alert)));
};

export const snapshotBulkSend = (
	action: Action,
	selected: Alert[],
	loadedById: Map<string, Alert>
): BulkSendRequest => ({ action, alerts: resolveSelected(selected, loadedById) });
