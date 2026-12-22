import { Alert, AlertFix, AlertSeverity, AlertStatus } from '@OpsiMate/shared';
import { describe, expect, test } from 'vitest';
import {
	alertCellText,
	alertsByIdPreferringActive,
	alertsCsvFilename,
	alertsToCsv,
	resolveSelected,
} from '@/components/Alerts/alertsCsv.utils';
import { COLUMN_LABELS } from '@/components/Alerts/AlertsTable/AlertsTable.constants';
import { getTagKeyColumnId } from '@/types';

const alert = (overrides: Partial<Alert> = {}): Alert =>
	({
		id: 'a-1',
		type: 'Custom',
		status: AlertStatus.FIRING,
		severity: AlertSeverity.CRITICAL,
		tags: {},
		startsAt: '2026-12-01T10:00:00.000Z',
		updatedAt: '2026-12-01T10:05:00.000Z',
		alertUrl: 'https://grafana.example.com/a/1',
		alertName: 'Disk almost full',
		summary: '/dev/sda1 at 97%',
		createdAt: '2026-12-01T10:00:00.000Z',
		isSilenced: false,
		...overrides,
	}) as Alert;

// A quoting-aware parse is the only way to prove a value holding a comma, a quote or a
// newline survived: comparing raw strings would pass even if a field had shifted columns.
// CRLF inside quotes is content; CRLF outside them ends a record.
const records = (csv: string): string[][] => {
	const out: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	for (let i = 0; i < csv.length; i++) {
		const char = csv[i];
		if (quoted) {
			if (char === '"' && csv[i + 1] === '"') {
				field += '"';
				i++;
			} else if (char === '"') {
				quoted = false;
			} else {
				field += char;
			}
		} else if (char === '"') {
			quoted = true;
		} else if (char === ',') {
			row.push(field);
			field = '';
		} else if (char === '\r' && csv[i + 1] === '\n') {
			row.push(field);
			out.push(row);
			row = [];
			field = '';
			i++;
		} else {
			field += char;
		}
	}
	if (field !== '' || row.length > 0) {
		row.push(field);
		out.push(row);
	}
	return out;
};

// The file mirrors the table: these tests export with a column list and labels the way
// the page does, and assert by column NAME, never position.
const SITE = getTagKeyColumnId('site');
const LABELS: Record<string, string> = { ...COLUMN_LABELS, [SITE]: 'site' };
const DEFAULT_COLUMNS = ['type', 'severity', 'status', 'alertName', 'summary', 'owner', 'startsAt'];

const exportWith = (alerts: Alert[], columns: string[] = DEFAULT_COLUMNS, ownerNames?: Map<string, string>) =>
	alertsToCsv(alerts, { columns, columnLabels: LABELS, ownerNames });

const cell = (rows: string[][], rowIndex: number, column: string): string => {
	const index = rows[0].indexOf(LABELS[column] ?? column);
	if (index < 0) throw new Error(`column ${column} is not in the file`);
	return rows[rowIndex][index];
};

describe('alertsToCsv mirrors the table', () => {
	test('the header is the visible columns, in table order, with the table labels', () => {
		const rows = records(exportWith([alert()], ['alertName', 'owner', 'status']));
		expect(rows[0]).toEqual(['Alert Name', 'Owner', 'Status']);
		expect(rows).toHaveLength(2);
	});

	test('a hidden column is not in the file, and the select/actions columns never are', () => {
		const rows = records(exportWith([alert()], ['select', 'alertName', 'actions']));
		expect(rows[0]).toEqual(['Alert Name']);
		expect(rows[1]).toEqual(['Disk almost full']);
	});

	test('a tag shown as its own column is its own column, under the tag key', () => {
		const rows = records(
			exportWith([alert({ tags: { site: 'west', env: 'prod' } }), alert({ id: 'a-2' })], ['alertName', SITE])
		);
		expect(rows[0]).toEqual(['Alert Name', 'site']);
		expect(cell(rows, 1, SITE)).toBe('west');
		expect(cell(rows, 2, SITE)).toBe('');
	});

	test('a tag column the page has no label for is headed by its key, as the table heads it', () => {
		const rows = records(
			alertsToCsv([alert({ tags: { region: 'eu' } })], {
				columns: ['alertName', getTagKeyColumnId('region')],
				columnLabels: COLUMN_LABELS,
			})
		);
		expect(rows[0]).toEqual(['Alert Name', 'region']);
		expect(rows[1]).toEqual(['Disk almost full', 'eu']);
	});

	test('an empty label (a tag key of separators only) falls back to the key, as the table does', () => {
		const underscore = getTagKeyColumnId('_');
		const rows = records(
			alertsToCsv([alert({ tags: { _: 'x' } })], {
				columns: ['alertName', underscore],
				columnLabels: { ...COLUMN_LABELS, [underscore]: '' },
			})
		);
		expect(rows[0]).toEqual(['Alert Name', '_']);
		expect(rows[1]).toEqual(['Disk almost full', 'x']);
	});

	test('icon columns are written as the label the badge shows', () => {
		const row = records(
			exportWith(
				[alert({ type: 'Grafana', severity: AlertSeverity.WARNING, tags: { fix: AlertFix.AUTO } })],
				['type', 'severity', 'fix', 'status']
			)
		);
		expect(row[1]).toEqual(['Grafana', 'Warning', 'Auto fix', 'Firing']);
		// No fix classification: the row draws a dash, the file leaves the cell empty.
		expect(alertCellText(alert(), 'fix')).toBe('');
	});

	test('status follows the badge: silenced wins over muted, and carries its expiry as an ISO timestamp', () => {
		const silencedUntil = '2026-12-02T09:00:00.000Z';
		expect(alertCellText(alert({ isSilenced: true, silencedUntil }), 'status')).toBe(
			'Silenced until 2026-12-02T09:00:00.000Z'
		);
		expect(alertCellText(alert({ isSilenced: true }), 'status')).toBe('Silenced');
		expect(alertCellText(alert({ isMuted: true }), 'status')).toBe('Muted');
		expect(alertCellText(alert({ status: AlertStatus.RESOLVED }), 'status')).toBe('Resolved');
	});

	test('summary is written with its markup stripped, as the cell shows it', () => {
		expect(alertCellText(alert({ summary: '<b>disk</b> at <i>97%</i>' }), 'summary')).toBe('disk at 97%');
		expect(alertCellText(alert({ summary: undefined }), 'summary')).toBe('');
	});

	test('owner is the display name, the raw id when the users list does not know it, and Unassigned otherwise', () => {
		const owned = alert({ ownerId: 'u-1' });
		expect(alertCellText(owned, 'owner', new Map([['u-1', 'Dana Levi']]))).toBe('Dana Levi');
		expect(alertCellText(owned, 'owner')).toBe('u-1');
		expect(alertCellText(alert(), 'owner')).toBe('Unassigned');
	});

	test('dates are ISO timestamps — unambiguous on any machine — not the locale display the cell shows', () => {
		expect(alertCellText(alert({ startsAt: '2026-12-01T10:00:00.000Z' }), 'startsAt')).toBe(
			'2026-12-01T10:00:00.000Z'
		);
		expect(alertCellText(alert({ updatedAt: '2026-12-01T10:05:00.000Z' }), 'updatedAt')).toBe(
			'2026-12-01T10:05:00.000Z'
		);
	});

	test('last comment is the text, empty when there is none (the row draws a dash)', () => {
		expect(alertCellText(alert({ lastComment: 'looking into it' }), 'lastComment')).toBe('looking into it');
		expect(alertCellText(alert(), 'lastComment')).toBe('');
	});

	test('every field is quoted, so a value with a comma or a quote cannot shift columns', () => {
		const csv = exportWith([alert({ summary: 'disk 97%, inode 12%, "critical"' })]);
		const line = csv.split('\r\n')[1];
		expect(line.startsWith('"')).toBe(true);
		expect(line.endsWith('"')).toBe(true);
		const rows = records(csv);
		expect(rows[1]).toHaveLength(DEFAULT_COLUMNS.length);
		expect(cell(rows, 1, 'summary')).toBe('disk 97%, inode 12%, "critical"');
	});

	test('an embedded newline stays inside its quoted field and does not create a record', () => {
		const rows = records(exportWith([alert({ summary: 'first line\nsecond line' })]));
		expect(rows).toHaveLength(2);
		expect(cell(rows, 1, 'summary')).toBe('first line\r\nsecond line');
	});

	test('a field that starts with a formula trigger gets a literal-text apostrophe', () => {
		const formula = '=HYPERLINK("http://evil","x")';
		const rows = records(
			exportWith([alert({ alertName: formula, tags: { site: '@cmd' } })], ['alertName', SITE, 'type'])
		);
		expect(cell(rows, 1, 'alertName')).toBe(`'${formula}`);
		expect(cell(rows, 1, SITE)).toBe("'@cmd");
		// ...and a benign value is untouched: the guard is invisible where it is not needed.
		expect(cell(rows, 1, 'type')).toBe('Custom');
	});

	test('a value that only becomes formula-like after line-break normalization is neutralized', () => {
		// A bare LF is not a trigger; written as CRLF it starts with CR, which is. The guard
		// has to run on what the cell will contain, so the apostrophe has to appear.
		expect(cell(records(exportWith([alert({ summary: '\n=1+1' })])), 1, 'summary')).toBe("'\r\n=1+1");
		expect(cell(records(exportWith([alert({ summary: '\r\n=1+1' })])), 1, 'summary')).toBe("'\r\n=1+1");
		// ...and a value whose line break is not leading keeps its break and its text.
		expect(cell(records(exportWith([alert({ summary: 'line one\rline two' })])), 1, 'summary')).toBe(
			'line one\r\nline two'
		);
	});

	test('an empty view yields the header alone rather than an empty file', () => {
		expect(exportWith([], ['alertName', 'owner'])).toBe('"Alert Name","Owner"');
	});
});

describe('alertsByIdPreferringActive', () => {
	test('an id in both lists resolves to the active row, not the stale resolved copy', () => {
		const active = alert({ id: 'a-1', status: AlertStatus.FIRING, summary: 'firing again' });
		const staleResolved = alert({ id: 'a-1', status: AlertStatus.RESOLVED, summary: 'old copy' });
		const byId = alertsByIdPreferringActive([active], [staleResolved]);
		expect(byId.get('a-1')?.status).toBe(AlertStatus.FIRING);
		expect(resolveSelected([staleResolved], byId)[0].summary).toBe('firing again');
	});

	test('a resolved-only row is still found, so resolving an alert does not drop it', () => {
		const byId = alertsByIdPreferringActive([], [alert({ id: 'a-2', status: AlertStatus.RESOLVED })]);
		expect(byId.get('a-2')?.status).toBe(AlertStatus.RESOLVED);
	});
});

describe('resolveSelected', () => {
	test('a selected row is written with the values it has now, not the ones it was ticked with', () => {
		const ticked = alert({ id: 'a-1', summary: 'old summary' });
		const loaded = new Map([['a-1', alert({ id: 'a-1', summary: 'new summary' })]]);
		expect(resolveSelected([ticked], loaded)[0].summary).toBe('new summary');
	});

	test('a selected row that is no longer loaded keeps its stored copy instead of vanishing', () => {
		const ticked = alert({ id: 'a-9', alertName: 'Long gone' });
		const resolved = resolveSelected([ticked, alert({ id: 'a-1' })], new Map([['a-1', alert({ id: 'a-1' })]]));
		expect(resolved).toHaveLength(2);
		expect(resolved[0].alertName).toBe('Long gone');
	});

	test('order follows the selection, so the file reads in the order the rows were ticked', () => {
		const rows = resolveSelected([alert({ id: 'a-3' }), alert({ id: 'a-1' })], new Map());
		expect(rows.map((row) => row.id)).toEqual(['a-3', 'a-1']);
	});
});

describe('alertsCsvFilename', () => {
	test('names the scope, the row count and a filesystem-safe timestamp', () => {
		const now = new Date('2026-12-07T19:05:09.000Z');
		expect(alertsCsvFilename(42, 'view', now)).toBe('alert-export-view-42-2026-12-07-19-05-09.csv');
		expect(alertsCsvFilename(3, 'selected', now)).toBe('alert-export-selected-3-2026-12-07-19-05-09.csv');
	});
});
