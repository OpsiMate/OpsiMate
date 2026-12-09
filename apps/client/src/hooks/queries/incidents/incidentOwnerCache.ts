import { QueryClient } from '@tanstack/react-query';
import { updateAlertsInCache } from '../alerts/alertListCache';
import { applyOwnerMovesToSummaries, ownerMovesBetween } from '../alerts/ownerSummaryCache';
import { queryKeys } from '../queryKeys';

interface OwnerTransfer {
	from: number | null;
	to: number | null;
}

interface OptimisticMemberOwner {
	before: string | null | undefined;
	after: string;
}

type MemberOwnerChanges = Map<string, OptimisticMemberOwner>;

interface MemberOwnerRewrite {
	incidentId: number;
	memberIds: ReadonlySet<string>;
	previous: { active: MemberOwnerChanges; resolved: MemberOwnerChanges };
	confirmedTransfer?: OwnerTransfer;
	pendingTransfers: OwnerTransfer[];
}

const transferOwner = (ownerId: string | null | undefined, { from, to }: OwnerTransfer) =>
	to !== null && from !== to && (ownerId ?? null) === (from === null ? null : String(from)) ? String(to) : ownerId;

export const rewriteMemberOwners = (
	queryClient: QueryClient,
	{ incidentId, memberIds, previous, confirmedTransfer, pendingTransfers }: MemberOwnerRewrite
) => {
	const activeAlertIds = new Set<string>();
	const rewrite = (prefix: typeof queryKeys.alerts | typeof queryKeys.resolvedAlerts, prior: MemberOwnerChanges) => {
		const active = prefix === queryKeys.alerts;
		const changes: MemberOwnerChanges = new Map();
		const update = updateAlertsInCache(new Set([...memberIds, ...prior.keys()]), (alert) => {
			if (active) activeAlertIds.add(alert.id);
			const priorChange = prior.get(alert.id);
			// Replay queued transfers from confirmed owners. Restore only our own owner writes
			// so a failed request cannot undo unrelated changes to the alert.
			const before = priorChange && alert.ownerId === priorChange.after ? priorChange.before : alert.ownerId;
			const isMember = memberIds.has(alert.id) && alert.incidentId === incidentId;
			if (!isMember || (!active && activeAlertIds.has(alert.id))) {
				return before === alert.ownerId ? alert : { ...alert, ownerId: before };
			}
			const confirmed = confirmedTransfer ? transferOwner(before, confirmedTransfer) : before;
			const after = pendingTransfers.reduce(transferOwner, confirmed);
			if (after != null && after !== confirmed) changes.set(alert.id, { before: confirmed, after });
			return after === alert.ownerId ? alert : { ...alert, ownerId: after };
		});
		const snapshot = active ? queryClient.getQueriesData({ queryKey: prefix }) : [];
		queryClient.setQueriesData({ queryKey: prefix }, update);
		if (active) applyOwnerMovesToSummaries(queryClient, ownerMovesBetween(snapshot, update));
		return changes;
	};

	return {
		active: rewrite(queryKeys.alerts, previous.active),
		resolved: rewrite(queryKeys.resolvedAlerts, previous.resolved),
	};
};
