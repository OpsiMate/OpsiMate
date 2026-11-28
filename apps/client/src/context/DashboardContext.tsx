import React, { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
	clearStorage,
	createFreshState,
	dashboardsDiffer,
	loadBaselineFromStorage,
	loadFromStorage,
	saveBaselineToStorage,
	saveToStorage,
	DEFAULT_TIME_RANGE,
} from './DashboardContext.utils';

import type { DashboardType } from '@OpsiMate/shared';

// Re-exported from the time filter's own types rather than redeclared: the two copies
// had already drifted (the context's was missing 'last2m'), which made the dashboard's
// TimeRange structurally incompatible with the table's and produced type errors at
// every hand-off between them.
export type { QuickPreset } from '@/components/Alerts/AlertsTable/TimeFilter/TimeFilter.types';
import type { QuickPreset } from '@/components/Alerts/AlertsTable/TimeFilter/TimeFilter.types';

export interface TimeRange {
	from: Date | null;
	to: Date | null;
	preset: QuickPreset | 'custom' | null;
}

export interface DashboardState {
	id: string | null;
	name: string;
	type: DashboardType;
	description: string;
	visibleColumns: string[];
	filters: Record<string, string[]>;
	columnOrder: string[];
	// Manually-resized column widths (px by column id); empty means every column
	// keeps automatic sizing. A manual width wins until the user resets it.
	columnWidths: Record<string, number>;
	// Alerts toolbar toggles. Definite booleans here (the toolbar needs an on/off), unlike
	// the API's optional fields — the "never configured" case is resolved when a dashboard
	// is loaded or a draft is read from storage, not carried through the UI.
	splitByAssignment: boolean;
	severityColors: boolean;
	groupBy: string[];
	query: string;
	timeRange: TimeRange;
}

interface DashboardContextType {
	dashboardState: DashboardState;
	setDashboardState: React.Dispatch<React.SetStateAction<DashboardState>>;
	isDirty: boolean;
	initialState: DashboardState;
	setInitialState: (state: DashboardState) => void;
	updateDashboardField: <K extends keyof DashboardState>(field: K, value: DashboardState[K]) => void;
	resetDashboard: () => void;
	// The open dashboard was just saved. `assigned` carries what the save itself set (the id
	// of a newly created dashboard), applied to both the draft and the saved version.
	markAsClean: (assigned?: Partial<DashboardState>) => void;
	showUnsavedChangesDialog: boolean;
	setShowUnsavedChangesDialog: (show: boolean) => void;
	pendingNavigation: (() => void) | null;
	setPendingNavigation: (fn: (() => void) | null) => void;
	confirmNavigation: () => void;
	cancelNavigation: () => void;
}

const defaultState: DashboardState = {
	id: null,
	name: '',
	type: 'alerts',
	description: '',
	visibleColumns: [],
	filters: {},
	columnOrder: [],
	columnWidths: {},
	splitByAssignment: false,
	severityColors: false,
	groupBy: [],
	query: '',
	timeRange: DEFAULT_TIME_RANGE,
};

const DashboardContext = createContext<DashboardContextType | undefined>(undefined);

// What a page load starts from: the stored draft, and the saved version it is compared
// against. A baseline stored for a different dashboard (or none at all — a draft from
// before the baseline was stored) is ignored, and the draft then reads as saved.
const loadStartingPoint = () => {
	const draft = loadFromStorage(defaultState);
	const stored = loadBaselineFromStorage(defaultState);
	const baseline = stored && stored.id === draft.id ? stored : null;
	return {
		draft,
		baseline: baseline ?? structuredClone(draft),
		// An edit made before the reload is still an unsaved change after it.
		dirty: baseline !== null && dashboardsDiffer(draft, baseline),
	};
};

export const DashboardProvider = ({ children }: { children: ReactNode }) => {
	const [startingPoint] = useState(loadStartingPoint);
	const [dashboardState, setDashboardState] = useState<DashboardState>(startingPoint.draft);
	const [initialState, setInitialStateState] = useState<DashboardState>(startingPoint.baseline);
	const [hasUserMadeChanges, setHasUserMadeChanges] = useState(startingPoint.dirty);
	const [showUnsavedChangesDialog, setShowUnsavedChangesDialog] = useState(false);
	const [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null);
	const isDirtyRef = useRef(false);

	useEffect(() => {
		saveToStorage(dashboardState);
	}, [dashboardState]);

	useEffect(() => {
		saveBaselineToStorage(initialState);
	}, [initialState]);

	const setInitialState = useCallback((state: DashboardState) => {
		// structuredClone (not JSON round-trip) so timeRange's Date objects survive
		// the deep copy — JSON.stringify would turn them into strings and break the
		// time filter comparisons in useAlertsFiltering.
		setInitialStateState(structuredClone(state));
		setDashboardState(structuredClone(state));
		setHasUserMadeChanges(false);
	}, []);

	const isDirty = useMemo(
		() => hasUserMadeChanges && dashboardsDiffer(dashboardState, initialState),
		[dashboardState, initialState, hasUserMadeChanges]
	);

	const updateDashboardField = useCallback(<K extends keyof DashboardState>(field: K, value: DashboardState[K]) => {
		const userEditableFields: (keyof DashboardState)[] = [
			'name',
			'description',
			'groupBy',
			'filters',
			'visibleColumns',
			'columnOrder',
			'columnWidths',
			'query',
			'timeRange',
			'splitByAssignment',
			'severityColors',
		];
		if (userEditableFields.includes(field)) {
			setHasUserMadeChanges(true);
		}
		setDashboardState((prev) => ({ ...prev, [field]: value }));
	}, []);

	const resetDashboard = useCallback(() => {
		// Same fresh-draft state a first visit gets, so starting a new dashboard doesn't
		// drop the legacy severity-colors preference that startup honours. One object for
		// both slots keeps them equal, so the new dashboard isn't born dirty.
		const fresh = createFreshState(defaultState);
		setDashboardState(fresh);
		setInitialStateState(fresh);
		setHasUserMadeChanges(false);
		clearStorage();
	}, []);

	const markAsClean = useCallback(
		(assigned: Partial<DashboardState> = {}) => {
			// The id of a just-created dashboard goes in here rather than through
			// updateDashboardField first: this callback's dashboardState is still the one
			// from before that update, so the saved version would keep id null while the
			// draft got the new id — and after a reload a baseline with another id is
			// ignored, which made the first edit after the first save look saved.
			setInitialStateState(structuredClone({ ...dashboardState, ...assigned }));
			setDashboardState((current) => ({ ...current, ...assigned }));
			setHasUserMadeChanges(false);
		},
		[dashboardState]
	);

	const confirmNavigation = useCallback(() => {
		if (pendingNavigation) {
			setHasUserMadeChanges(false);
			pendingNavigation();
			setPendingNavigation(null);
		}
		setShowUnsavedChangesDialog(false);
	}, [pendingNavigation]);

	const cancelNavigation = useCallback(() => {
		setPendingNavigation(null);
		setShowUnsavedChangesDialog(false);
	}, []);

	return (
		<DashboardContext.Provider
			value={{
				dashboardState,
				setDashboardState,
				isDirty,
				initialState,
				setInitialState,
				updateDashboardField,
				resetDashboard,
				markAsClean,
				showUnsavedChangesDialog,
				setShowUnsavedChangesDialog,
				pendingNavigation,
				setPendingNavigation,
				confirmNavigation,
				cancelNavigation,
			}}
		>
			{children}
		</DashboardContext.Provider>
	);
};

export const useDashboard = () => {
	const context = useContext(DashboardContext);
	if (context === undefined) {
		throw new Error('useDashboard must be used within a DashboardProvider');
	}
	return context;
};
