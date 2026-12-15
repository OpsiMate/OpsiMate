import { Alert } from '@OpsiMate/shared';
import { stripHtml } from '@/components/shared';
import { extractTagKeyFromColumnId, isTagKeyColumn } from '@/types';
import { formatDate } from './AlertsTable.utils';
import { isResizableColumn } from './AlertsTable.constants';
import { MAX_MANUAL_WIDTH_PX, MIN_MANUAL_WIDTH_PX } from './hooks/useColumnResize';
import {
	BADGE_CHROME_PX,
	CELL_PADDING_PX,
	HEADER_CHROME_PX,
	MAX_ALERT_NAME_PX,
	MAX_TAG_PX,
	measureText,
} from './hooks/useContentColumnWidths';

// "Fit columns to content": one width per resizable column, wide enough for its widest
// loaded value (header label included), no wider. The result is an ordinary manual
// width map — it shows the Save icon, saves with the dashboard, and "Reset column
// widths" undoes it — so the user keeps every dial they already have.
//
// Measured, not rendered: the header and every virtualized row are separate layout-fixed
// tables, and only the rows on screen exist in the DOM. So each column's widest value is
// measured off-DOM with the same canvas measurer the automatic sizing uses, with the
// cell's chrome added back (padding, badge, avatar) and the font the cell renders in.

export interface FitColumnWidthsOptions {
	alerts: Alert[];
	// The columns to fit, in any order; non-resizable ones (icons, select, actions) are skipped.
	columns: string[];
	columnLabels: Record<string, string>;
	// Owner ids -> names, for the Owner column (alerts carry ids only).
	users?: { id: string; fullName: string }[];
	// Summary is the table's flexible column: pinning it brings back the filler gap at the
	// right edge, so it is fitted only when asked for by itself (double-click on its handle).
	includeSummary?: boolean;
	// Injectable for tests (jsdom has no canvas): (text, font) -> px.
	measure?: (text: string, font: string) => number;
}

// Widest value plus chrome, but never wider than this: one absurdly long value should not
// claim half the screen — beyond the cap the cell truncates and the tooltip has the rest.
const MAX_TEXT_PX = 480;
// The Owner cell is a PersonPicker button: 20px avatar, 6px gap, 8px padding each side.
const OWNER_CHROME_PX = 20 + 6 + 16;
// Text cells (alertName, summary, lastComment) render text-sm; dates, the owner picker
// and the header labels render text-xs.
const ROW_FONT_SIZE = 14;
const SMALL_FONT_SIZE = 12;
const UNASSIGNED = 'Unassigned';

const fontFor = (sizePx: number): string => {
	const family = (typeof document !== 'undefined' && getComputedStyle(document.body).fontFamily) || 'sans-serif';
	// Unread rows render font-black (900); a column sized for the regular weight would
	// truncate exactly the rows that must stand out.
	return `900 ${sizePx}px ${family}`;
};

const widest = (values: Iterable<string>, font: string, measure: (t: string, f: string) => number): number => {
	let max = 0;
	for (const value of values) {
		if (value) max = Math.max(max, measure(value, font));
	}
	return max;
};

interface ColumnFit {
	// The values the column renders, one per alert.
	values: (alert: Alert) => string;
	chrome: number;
	cap: number;
	font: string;
}

const columnFit = (
	column: string,
	users: { id: string; fullName: string }[],
	rowFont: string,
	smallFont: string
): ColumnFit | null => {
	if (column === 'alertName') {
		return { values: (a) => a.alertName ?? '', chrome: CELL_PADDING_PX, cap: MAX_ALERT_NAME_PX, font: rowFont };
	}
	if (column === 'summary') {
		// The cell renders the summary with its markup stripped (AlertSummaryColumn).
		return {
			values: (a) => (a.summary ? stripHtml(a.summary) : ''),
			chrome: CELL_PADDING_PX,
			cap: MAX_TEXT_PX,
			font: rowFont,
		};
	}
	if (column === 'lastComment') {
		return { values: (a) => a.lastComment ?? '-', chrome: CELL_PADDING_PX, cap: MAX_TEXT_PX, font: rowFont };
	}
	if (column === 'startsAt') {
		return { values: (a) => formatDate(a.startsAt), chrome: CELL_PADDING_PX, cap: MAX_TEXT_PX, font: smallFont };
	}
	if (column === 'updatedAt') {
		return { values: (a) => formatDate(a.updatedAt), chrome: CELL_PADDING_PX, cap: MAX_TEXT_PX, font: smallFont };
	}
	if (column === 'owner') {
		const names = new Map(users.map((u) => [u.id, u.fullName]));
		return {
			values: (a) => (a.ownerId && names.get(a.ownerId)) || UNASSIGNED,
			chrome: CELL_PADDING_PX + OWNER_CHROME_PX,
			cap: MAX_TEXT_PX,
			font: smallFont,
		};
	}
	if (isTagKeyColumn(column)) {
		// Badges render text-xs, but the badge chrome constant was calibrated against the
		// automatic sizing's 14px measurement; measuring the same way keeps Fit and the
		// automatic width in agreement (and errs wide, never truncating).
		const tagKey = extractTagKeyFromColumnId(column);
		return {
			values: (a) => (tagKey && a.tags?.[tagKey]) || '',
			chrome: CELL_PADDING_PX + BADGE_CHROME_PX,
			cap: MAX_TAG_PX,
			font: rowFont,
		};
	}
	return null;
};

export const fitColumnWidths = ({
	alerts,
	columns,
	columnLabels,
	users = [],
	includeSummary = false,
	measure = measureText,
}: FitColumnWidthsOptions): Record<string, number> => {
	const rowFont = fontFor(ROW_FONT_SIZE);
	const smallFont = fontFor(SMALL_FONT_SIZE);
	const widths: Record<string, number> = {};
	for (const column of columns) {
		if (!isResizableColumn(column)) continue;
		if (column === 'summary' && !includeSummary) continue;
		const fit = columnFit(column, users, rowFont, smallFont);
		if (!fit) continue;
		// Header labels render text-xs next to the sort icon.
		const header = measure(columnLabels[column] ?? column, smallFont) + HEADER_CHROME_PX;
		const content = widest(alerts.map(fit.values), fit.font, measure) + fit.chrome;
		const wanted = Math.min(Math.max(header, content), fit.cap);
		widths[column] = Math.round(Math.min(Math.max(wanted, MIN_MANUAL_WIDTH_PX), MAX_MANUAL_WIDTH_PX));
	}
	return widths;
};
