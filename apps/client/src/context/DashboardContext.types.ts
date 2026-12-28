import type * as React from 'react';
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
	// Advanced filter in the alertExpression grammar; '' when none. ANDed with filters
	// and query by every list-shaped request, and saved with the dashboard.
	expression: string;
	timeRange: TimeRange;
}

export interface DashboardContextType {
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
