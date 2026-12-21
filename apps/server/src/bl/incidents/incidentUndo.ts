import crypto from 'node:crypto';
import { IncidentSummary } from '@OpsiMate/shared';

export const INCIDENT_UNDO_WINDOW_MS = 15_000;
export const COMPLETED_UNDO_RETENTION_MS = 60_000;

export interface UndoAlertOrigin {
	alertId: string;
	previousIncidentId: number | null;
	claimedOwnerId: number | null;
}

export interface DissolvedIncidentSnapshot {
	id: number;
	name: string;
	description: string | null;
	createdBy: number | null;
}

export interface PendingIncidentUndo {
	token: string;
	kind: 'create' | 'add';
	targetIncidentId: number;
	targetIncidentName: string;
	targetIncidentDescription: string | null;
	alerts: UndoAlertOrigin[];
	dissolvedIncidents: Map<number, DissolvedIncidentSnapshot>;
	createdByUserId: number | null;
	expiresAtMs: number;
	completedAtMs?: number;
	status: 'pending' | 'in_progress' | 'completed';
}

export interface CreateUndoRecordInput {
	kind: 'create' | 'add';
	targetIncident: IncidentSummary;
	alerts: UndoAlertOrigin[];
	dissolvedIncidents: Map<number, DissolvedIncidentSnapshot>;
	createdByUserId: number | null;
}

export class UndoNotFoundError extends Error {
	constructor(message = 'Undo action not found or expired') {
		super(message);
		this.name = 'UndoNotFoundError';
	}
}

export class UndoExpiredError extends Error {
	constructor(message = 'Undo window has expired') {
		super(message);
		this.name = 'UndoExpiredError';
	}
}

export class UndoConflictError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'UndoConflictError';
	}
}

export class UndoForbiddenError extends Error {
	constructor(message = 'You cannot undo another user action') {
		super(message);
		this.name = 'UndoForbiddenError';
	}
}

export class IncidentUndoStore {
	private readonly records = new Map<string, PendingIncidentUndo>();

	constructor(
		private readonly windowMs: number = INCIDENT_UNDO_WINDOW_MS,
		private readonly now: () => number = () => Date.now(),
		private readonly completedRetentionMs: number = COMPLETED_UNDO_RETENTION_MS
	) {}

	private pruneExpired(currentTime: number): void {
		for (const [token, record] of this.records) {
			if (record.status === 'pending' && currentTime > record.expiresAtMs) {
				this.records.delete(token);
			} else if (
				record.status === 'completed' &&
				record.completedAtMs !== undefined &&
				currentTime > record.completedAtMs + this.completedRetentionMs
			) {
				this.records.delete(token);
			}
		}
	}

	has(token: string): boolean {
		return this.records.has(token);
	}

	register(input: CreateUndoRecordInput): string {
		const currentTime = this.now();
		this.pruneExpired(currentTime);
		const token = crypto.randomUUID();
		this.records.set(token, {
			token,
			kind: input.kind,
			targetIncidentId: input.targetIncident.id,
			targetIncidentName: input.targetIncident.name,
			targetIncidentDescription: input.targetIncident.description,
			alerts: input.alerts,
			dissolvedIncidents: input.dissolvedIncidents,
			createdByUserId: input.createdByUserId,
			expiresAtMs: currentTime + this.windowMs,
			status: 'pending',
		});
		return token;
	}

	claimForExecution(token: string, actorUserId: number | null): PendingIncidentUndo {
		const record = this.records.get(token);
		if (!record) {
			throw new UndoNotFoundError();
		}
		if (record.createdByUserId !== null && actorUserId !== null && record.createdByUserId !== actorUserId) {
			throw new UndoForbiddenError();
		}
		if (record.status === 'completed') {
			throw new UndoConflictError('This action has already been undone');
		}
		if (record.status === 'in_progress') {
			throw new UndoConflictError('Undo is already in progress');
		}
		if (this.now() > record.expiresAtMs) {
			this.records.delete(token);
			throw new UndoExpiredError();
		}
		record.status = 'in_progress';
		return record;
	}

	markCompleted(token: string): void {
		const record = this.records.get(token);
		if (record) {
			record.status = 'completed';
			record.completedAtMs = this.now();
		}
	}

	releaseFailedClaim(token: string): void {
		const record = this.records.get(token);
		if (record && record.status === 'in_progress') {
			record.status = 'pending';
		}
	}
}
