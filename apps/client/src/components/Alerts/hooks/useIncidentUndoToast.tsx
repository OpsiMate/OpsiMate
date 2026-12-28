import { ToastAction } from '@/components/ui/toast';
import { useUndoIncidentAction } from '@/hooks/queries/incidents';
import { useToast } from '@/hooks/use-toast';
import { UndoIncidentResult } from '@OpsiMate/shared';
import { MouseEvent, MutableRefObject, useEffect, useRef } from 'react';

export const INCIDENT_UNDO_DURATION_MS = 10_000;

export interface ShowIncidentUndoToastOptions {
	title: string;
	description: string;
	undoToken?: string;
	onUndone?: (result: UndoIncidentResult) => void;
}

interface UndoExecutionContext {
	undoToken: string;
	onUndone?: (result: UndoIncidentResult) => void;
	mutateUndo: (token: string) => Promise<UndoIncidentResult>;
	toast: ReturnType<typeof useToast>['toast'];
	undoInFlightRef: MutableRefObject<boolean>;
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : 'Unknown error');

const undoActionButton = (onClick?: (e: MouseEvent<HTMLButtonElement>) => void, disabled = false) => (
	<ToastAction altText="Undo" onClick={onClick} disabled={disabled}>
		Undo
	</ToastAction>
);

const executeUndoAction = async ({
	undoToken,
	onUndone,
	mutateUndo,
	toast,
	undoInFlightRef,
}: UndoExecutionContext) => {
	try {
		const result = await mutateUndo(undoToken);
		onUndone?.(result);
		toast({
			title: 'Action undone',
			description: result.dissolved
				? 'Incident dissolved and alerts restored'
				: 'Alerts restored to previous location',
		});
	} catch (err) {
		toast({ title: 'Failed to undo', description: errorMessage(err), variant: 'destructive' });
	} finally {
		undoInFlightRef.current = false;
	}
};

export const useIncidentUndoToast = () => {
	const { toast } = useToast();
	const undoMutation = useUndoIncidentAction();
	const activeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const undoInFlightRef = useRef(false);

	const clearActiveTimer = () => {
		if (activeTimerRef.current !== null) {
			clearTimeout(activeTimerRef.current);
			activeTimerRef.current = null;
		}
	};

	useEffect(() => clearActiveTimer, []);

	const showUndoToast = ({ title, description, undoToken, onUndone }: ShowIncidentUndoToastOptions) => {
		clearActiveTimer();
		if (!undoToken) {
			toast({ title, description });
			return;
		}
		let closed = false;
		const onUndoClick = (e: MouseEvent<HTMLButtonElement>) => {
			e.preventDefault();
			if (closed || undoInFlightRef.current) return;
			closed = true;
			undoInFlightRef.current = true;
			clearActiveTimer();
			handle.update({ id: handle.id, title, description, action: undoActionButton(undefined, true) });
			void executeUndoAction({
				undoToken,
				onUndone,
				mutateUndo: undoMutation.mutateAsync,
				toast,
				undoInFlightRef,
			});
		};
		const handle = toast({
			title,
			description,
			duration: INCIDENT_UNDO_DURATION_MS,
			action: undoActionButton(onUndoClick),
		});
		activeTimerRef.current = setTimeout(() => {
			if (closed) return;
			closed = true;
			activeTimerRef.current = null;
			handle.update({ id: handle.id, title, description, action: undefined });
			handle.dismiss();
		}, INCIDENT_UNDO_DURATION_MS);
	};

	return { showUndoToast };
};
