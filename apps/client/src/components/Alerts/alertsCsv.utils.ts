import {
	Alert,
	FIX_LABELS,
	getAlertFix,
	getAlertSeverity,
	getIntegrationLabel,
	resolveAlertIntegration,
	SEVERITY_LABELS,
} from '@OpsiMate/shared';
import { stripHtml } from '@/components/shared';
import { csvField } from '@/lib/csv';
import { extractTagKeyFromColumnId, isTagKeyColumn } from '@/types';
import { getStatusIndicator } from './StatusBadge/StatusBadge.utils';

// CSV export of the alerts table — the table, not the alert model: the columns the user
// has visible, in the order they sit on screen, with the text each cell shows. Hidden
// columns stay out of the file and a tag the table shows as its own column is its own
// column here too; nothing is added that the screen does not have. The serializer is
// pure so it can be tested byte-for-byte; the click-the-link plumbing lives in the
// component, the same split the alert-history export uses.

export interface AlertsCsvOptions {
	// The table's data columns, in display order (no select / actions column). Required:
	// the file mirrors the table, so it has no column list of its own.
	columns: string[];
	// Column id -> header label, as the table header shows it (tag columns included).
	columnLabels: Record<string, string>;
	// Owner id -> display name. An id the map does not know is written as the id, so an
	// export is never blank where the dashboard shows a name.
	ownerNames?: Map<string, string>;
}

// Rendered by the row but not data: the tick box and the actions menu.
const NON_DATA_COLUMNS = new Set(['select', 'actions']);

// The text a cell shows for a column, as the row renders it: labels for the icon columns
// (type, severity, fix, status), markup stripped from the summary, the owner's name or
// "Unassigned", a tag column's value. A placeholder the row draws for "nothing" ("-") is
// not data and is left empty.
//
// Dates are the one deliberate departure from the screen: the cells show the viewer's
// locale and timezone with no zone marker ("12/01/2026, 10:00:00" — 1 December or 12
// January, and in whose timezone?), which a file opened on another machine, or by a
// spreadsheet, cannot read back. They are written as the ISO timestamps the API carries,
// which every spreadsheet parses and no reader can misorder. The same for a silence's
// expiry inside the status label.
export const alertCellText = (alert: Alert, column: string, ownerNames?: Map<string, string>): string => {
	switch (column) {
		case 'type':
			return getIntegrationLabel(resolveAlertIntegration(alert));
		case 'alertName':
			return alert.alertName ?? '';
		case 'severity':
			return SEVERITY_LABELS[getAlertSeverity(alert)];
		case 'fix': {
			const fix = getAlertFix(alert);
			return fix ? FIX_LABELS[fix] : '';
		}
		case 'status':
			return alert.isSilenced && alert.silencedUntil
				? `Silenced until ${alert.silencedUntil}`
				: getStatusIndicator(alert).label;
		case 'summary':
			return alert.summary ? stripHtml(alert.summary) : '';
		case 'lastComment':
			return alert.lastComment ?? '';
		case 'owner':
			if (!alert.ownerId) return 'Unassigned';
			return ownerNames?.get(alert.ownerId) ?? alert.ownerId;
		case 'startsAt':
			return alert.startsAt;
		case 'updatedAt':
			return alert.updatedAt;
		default: {
			if (isTagKeyColumn(column)) {
				const key = extractTagKeyFromColumnId(column);
				return (key && alert.tags?.[key]) || '';
			}
			return '';
		}
	}
};

// A selection holds the objects it was ticked from, and a refetch replaces those objects:
// an owner or a summary edited since then would otherwise be written as it was when it was
// ticked. Each selected id is mapped onto the row loaded now; an id that is no longer
// loaded keeps its stored object, because the user ticked that row and dropping it from
// the file silently would be worse than carrying a slightly old copy.
export const resolveSelected = (selected: Alert[], loadedById: Map<string, Alert>): Alert[] =>
	selected.map((alert) => loadedById.get(alert.id) ?? alert);

// The same id can sit in both lists for a while after a re-fire: the active poll lands
// first and the slower resolved poll still holds the old copy. An export should carry the
// row the table is showing, so the active list is inserted last and wins the collision -
// the same precedence the details panel applies. Not used for `alertsById` generally: the
// places that read that map keep their own ordering.
export const alertsByIdPreferringActive = (active: Alert[], resolved: Alert[]): Map<string, Alert> =>
	new Map([...resolved, ...active].map((alert) => [alert.id, alert]));

export const alertsToCsv = (alerts: Alert[], options: AlertsCsvOptions): string => {
	const columns = options.columns.filter((column) => !NON_DATA_COLUMNS.has(column));
	// A tag column the page has no label for (a saved view whose tag key is no longer among
	// the loaded alerts) is headed by its key, as the table heads it — never by the column id.
	// `||`, not `??`: a tag key of separators only ("_") formats to an empty label, and the
	// table falls back to the key there too.
	const labelOf = (column: string): string =>
		options.columnLabels[column] || (isTagKeyColumn(column) ? extractTagKeyFromColumnId(column) || column : column);
	const header = columns.map((column) => csvField(labelOf(column))).join(',');
	const rows = alerts.map((alert) =>
		columns.map((column) => csvField(alertCellText(alert, column, options.ownerNames))).join(',')
	);
	return [header, ...rows].join('\r\n');
};

// "alert-export-view-183-2026-12-07-17-04-05.csv" — the scope and the row count are in the
// name because several exports land in the same download folder and the timestamp is the
// only other thing telling them apart. Characters Windows forbids in a name (":") are
// replaced, so the same name works everywhere.
export const alertsCsvFilename = (count: number, scope: 'view' | 'selected', now: Date = new Date()): string => {
	const stamp = now.toISOString().slice(0, 19).replace(/[T:]/g, '-');
	return `alert-export-${scope}-${count}-${stamp}.csv`;
};
