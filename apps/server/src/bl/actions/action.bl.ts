import {
	Action,
	Alert,
	AlertCallbackActor,
	AlertHistoryEventType,
	ActionOverrides,
	ActionPreview,
	ActionTestResult,
	AuditActionType,
	AuditResourceType,
	Logger,
	User,
	ViewerFormatting,
} from '@OpsiMate/shared';
import { ActionRepository, CreateActionInput, UpdateActionInput } from '../../dal/actionRepository';
import { actionsRunTotal } from '../../metrics';
import { AlertHistoryRepository } from '../../dal/alertHistoryRepository';
import { AuditBL } from '../audit/audit.bl';
import { API_TOKEN_ACTOR_ID, API_TOKEN_ACTOR_NAME, toAuditActor } from '../audit/auditActor';
import { CallbackDispatcher } from '../callbacks/callbackDispatcher';
import {
	AlertContextInput,
	buildAlertContext,
	buildSampleContext,
	executeAction,
	ExecutableAction,
	previewAction,
	sendsWithoutWaiting,
} from './actionExecutor';

const logger = new Logger('bl/actions/action.bl');

// How a run on an alert went: `sent` is a "don't wait" HTTP action whose request went out.
type ActionRunOutcome = 'success' | 'sent' | 'error';

// The alert timeline's text for a run. The run's result message is left out on purpose:
// it can carry the receiver's response body, and anyone who can see the alert reads this.
const describeActionRun = (actionName: string, outcome: ActionRunOutcome): string => {
	switch (outcome) {
		case 'error':
			return `Action "${actionName}" failed`;
		case 'sent':
			return `Sent action "${actionName}" (not waiting for a response)`;
		default:
			return `Ran action "${actionName}"`;
	}
};

// Lets a run fire the `action_run` callback with the alert as stored (the run request
// only carries the fields the templates need).
export interface ActionCallbackHooks {
	dispatcher: CallbackDispatcher;
	lookupAlert: (alertId: string) => Promise<Alert | null>;
}

export class ActionBL {
	constructor(
		private actionRepo: ActionRepository,
		private auditBL: AuditBL,
		private alertHistoryRepo?: AlertHistoryRepository,
		private callbacks?: ActionCallbackHooks
	) {}

	async test(data: ExecutableAction, viewer?: ViewerFormatting | null): Promise<ActionTestResult> {
		return executeAction(data, buildSampleContext(viewer));
	}

	previewForAlert(action: Action, alert: AlertContextInput, viewer?: ViewerFormatting | null): ActionPreview {
		return previewAction(
			{ name: action.name, type: action.type, config: action.config },
			buildAlertContext(alert, viewer)
		);
	}

	async runOnAlert(
		action: Action,
		alert: AlertContextInput,
		overrides?: ActionOverrides,
		actorName?: string | null,
		actorId?: string | null,
		viewer?: ViewerFormatting | null
	): Promise<ActionTestResult> {
		const result = await executeAction(
			{ name: action.name, type: action.type, config: action.config },
			buildAlertContext(alert, viewer),
			overrides
		);
		// A "don't wait" HTTP action only knows its request went out, so it counts as
		// `sent` rather than claiming a `success` it never saw.
		const outcome: ActionRunOutcome = !result.ok ? 'error' : sendsWithoutWaiting(action) ? 'sent' : 'success';
		actionsRunTotal.inc({ type: action.type, outcome });

		// Audit-log the send: who ran which action against which alert, and how it went.
		// Best-effort, like the timeline entry below — the receiver already has the request.
		try {
			const parsedActorId = actorId != null ? Number(actorId) : NaN;
			await this.auditBL.logAction({
				actionType: AuditActionType.RUN,
				resourceType: AuditResourceType.ACTION,
				resourceId: String(action.id),
				userId: Number.isFinite(parsedActorId) ? parsedActorId : API_TOKEN_ACTOR_ID,
				userName: actorName ?? API_TOKEN_ACTOR_NAME,
				resourceName: action.name,
				details: `Sent to alert ${alert.id ?? alert.alertName ?? 'unknown'} (${outcome})`,
			});
		} catch (error) {
			logger.error(`Failed to record action run audit event for ${action.id}`, error);
		}

		// Record the run on the alert's history timeline (best-effort; never block the action).
		if (alert.id && this.alertHistoryRepo) {
			try {
				await this.alertHistoryRepo.recordEvent({
					alertId: alert.id,
					eventType: AlertHistoryEventType.ACTION_RUN,
					actorName,
					description: describeActionRun(action.name, outcome),
				});
			} catch {
				// Swallow: history logging must not affect the action result.
			}
		}

		// Callbacks hear about the run once it is on the timeline. Best-effort too, and
		// only the lookup is awaited: delivery itself never waits on anything.
		if (alert.id && this.callbacks?.dispatcher.wants('action_run')) {
			try {
				const stored = await this.callbacks.lookupAlert(alert.id);
				if (stored) {
					const actor: AlertCallbackActor = { id: actorId ?? null, name: actorName ?? null };
					this.callbacks.dispatcher.emit({
						event: 'action_run',
						alert: stored,
						actor,
						details: { actionName: action.name, ok: result.ok },
					});
				}
			} catch (error) {
				logger.error(`Failed to emit action_run callback for alert ${alert.id}`, error);
			}
		}

		return result;
	}

	async create(data: CreateActionInput, actor?: User | null): Promise<Action> {
		const { lastID } = await this.actionRepo.createAction(data);
		const created = await this.actionRepo.getActionById(lastID);
		if (!created) {
			throw new Error('Failed to retrieve created action');
		}
		await this.recordAuditAction(AuditActionType.CREATE, created, actor);
		return created;
	}

	async list(): Promise<Action[]> {
		return this.actionRepo.getAllActions();
	}

	async get(id: number): Promise<Action | undefined> {
		return this.actionRepo.getActionById(id);
	}

	async update(id: number, data: UpdateActionInput, actor?: User | null): Promise<Action | undefined> {
		await this.actionRepo.updateAction(id, data);
		const updated = await this.actionRepo.getActionById(id);
		if (updated) {
			await this.recordAuditAction(AuditActionType.UPDATE, updated, actor, JSON.stringify(data));
		}
		return updated;
	}

	async delete(id: number, actor?: User | null): Promise<void> {
		const existing = await this.actionRepo.getActionById(id);
		await this.actionRepo.deleteAction(id);
		if (existing) {
			await this.recordAuditAction(AuditActionType.DELETE, existing, actor);
		}
	}

	private async recordAuditAction(
		actionType: AuditActionType,
		action: Action,
		actor?: User | null,
		details?: string
	): Promise<void> {
		try {
			const auditActor = toAuditActor(actor);
			await this.auditBL.logAction({
				actionType,
				resourceType: AuditResourceType.ACTION,
				resourceId: String(action.id),
				userId: auditActor.userId,
				userName: auditActor.userName,
				resourceName: action.name,
				details,
			});
		} catch (error) {
			logger.error(`Failed to record action audit event (${actionType}) for ${action.id}`, error);
		}
	}
}
