import { Alert, AlertSeverity, AlertStatus } from '@OpsiMate/shared';
import { describe, expect, test } from 'vitest';
import {
	ALERTS_CSV_COLUMNS,
	alertsByIdPreferringActive,
	alertsCsvFilename,
	alertsToCsv,
	resolveSelected,
} from '@/components/Alerts/alertsCsv.utils';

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

// Assert by column NAME, not position: a new column (see `links`) shifts every index after
// it, and a positional assertion would keep passing against the wrong cell.
const cell = (row: string[], column: (typeof ALERTS_CSV_COLUMNS)[number]): string =>
	row[ALERTS_CSV_COLUMNS.indexOf(column)];

describe('alertsToCsv', () => {
	test('the header is the documented column list, and each alert becomes one record', () => {
		const rows = records(alertsToCsv([alert(), alert({ id: 'a-2', alertName: 'CPU high' })]));
		expect(rows).toHaveLength(3);
		expect(rows[0]).toEqual([...ALERTS_CSV_COLUMNS]);
		expect(cell(rows[1], 'id')).toBe('a-1');
		expect(cell(rows[1], 'type')).toBe('Custom');
		expect(cell(rows[1], 'alertName')).toBe('Disk almost full');
		expect(rows[2][0]).toBe('a-2');
	});

	test('every field is quoted, so a value with a comma or a quote cannot shift columns', () => {
		const csv = alertsToCsv([alert({ summary: 'disk 97%, inode 12%, "critical"' })]);
		const line = csv.split('\r\n')[1];
		expect(line.startsWith('"')).toBe(true);
		expect(line.endsWith('"')).toBe(true);
		const row = records(csv)[1];
		expect(row).toHaveLength(ALERTS_CSV_COLUMNS.length);
		expect(cell(row, 'summary')).toBe('disk 97%, inode 12%, "critical"');
	});

	test('an embedded newline stays inside its quoted field and does not create a record', () => {
		const csv = alertsToCsv([alert({ summary: 'first line\nsecond line' })]);
		expect(records(csv)).toHaveLength(2);
		expect(cell(records(csv)[1], 'summary')).toBe('first line\r\nsecond line');
	});

	test('a field that starts with a formula trigger gets a literal-text apostrophe', () => {
		const formula = '=HYPERLINK("http://evil","x")';
		const row = records(alertsToCsv([alert({ alertName: formula, tags: { '@cmd': 'x' } })]))[1];
		expect(cell(row, 'alertName')).toBe(`'${formula}`);
		expect(cell(row, 'tags')).toBe("'@cmd=x");
		// ...and a benign value is untouched: the guard is invisible where it is not needed.
		expect(cell(row, 'type')).toBe('Custom');
	});

	test('a value that only becomes formula-like after line-break normalization is neutralized', () => {
		// A bare LF is not a trigger; written as CRLF it starts with CR, which is. The guard
		// has to run on what the cell will contain, so the apostrophe has to appear.
		const row = records(alertsToCsv([alert({ summary: '\n=1+1' })]))[1];
		expect(cell(row, 'summary')).toBe("'\r\n=1+1");
		expect(cell(records(alertsToCsv([alert({ summary: '\r\n=1+1' })]))[1], 'summary')).toBe("'\r\n=1+1");
		// ...and a value whose line break is not leading keeps its break and its text.
		expect(cell(records(alertsToCsv([alert({ summary: 'line one\rline two' })]))[1], 'summary')).toBe(
			'line one\r\nline two'
		);
	});

	test('owner is the display name when the users list is known, the raw id otherwise', () => {
		const owned = alert({ ownerId: 'u-1' });
		const names = new Map([['u-1', 'Dana Levi']]);
		expect(cell(records(alertsToCsv([owned], { ownerNames: names }))[1], 'owner')).toBe('Dana Levi');
		expect(cell(records(alertsToCsv([owned]))[1], 'owner')).toBe('u-1');
		expect(cell(records(alertsToCsv([alert()]))[1], 'owner')).toBe('');
	});

	test('silenced carries its expiry: empty when not silenced, "forever", or the timestamp', () => {
		expect(cell(records(alertsToCsv([alert()]))[1], 'silenced')).toBe('');
		expect(cell(records(alertsToCsv([alert({ isSilenced: true })]))[1], 'silenced')).toBe('forever');
		expect(
			cell(
				records(alertsToCsv([alert({ isSilenced: true, silencedUntil: '2026-12-02T09:00:00.000Z' })]))[1],
				'silenced'
			)
		).toBe('2026-12-02T09:00:00.000Z');
	});

	test('tags flatten to "k=v; k2=v2", and an absent team or incident leaves the cell empty', () => {
		const row = records(alertsToCsv([alert({ tags: { env: 'prod', service: 'api' }, incidentId: 12 })]))[1];
		expect(cell(row, 'team')).toBe('');
		expect(cell(row, 'tags')).toBe('env=prod; service=api');
		expect(cell(row, 'incidentId')).toBe('12');
		expect(cell(records(alertsToCsv([alert({ team: 'platform' })]))[1], 'team')).toBe('platform');
	});

	test('links join as "label: url", an unlabelled link is its url, and alertUrl keeps its column', () => {
		const row = records(
			alertsToCsv([
				alert({
					alertUrl: 'https://grafana.example.com/a/1',
					links: [
						{ label: 'Runbook', url: 'https://wiki.example.com/runbooks/disk' },
						{ label: '', url: 'https://grafana.example.com/d/abc' },
					],
				}),
			])
		)[1];
		expect(cell(row, 'links')).toBe(
			'Runbook: https://wiki.example.com/runbooks/disk; https://grafana.example.com/d/abc'
		);
		// The legacy field is written too: integrations still populate it, and an alert may
		// carry one, the other, or both.
		expect(cell(row, 'alertUrl')).toBe('https://grafana.example.com/a/1');
	});

	// The column is populated from the same getAlertLinks() the details panel renders, so an
	// alert that predates `links` — every integration still writes alertUrl/runbookUrl — does
	// not export with an empty cell while the panel shows two buttons.
	test('an alert with no links collection exports its legacy source and runbook as links', () => {
		const row = records(
			alertsToCsv([
				alert({
					alertUrl: 'https://grafana.example.com/a/1',
					runbookUrl: 'https://wiki.example.com/runbooks/disk',
				}),
			])
		)[1];
		expect(cell(row, 'links')).toBe(
			'Source: https://grafana.example.com/a/1; Runbook: https://wiki.example.com/runbooks/disk'
		);
		// An alert with neither leaves the cell empty rather than writing a dangling label.
		expect(cell(records(alertsToCsv([alert({ alertUrl: '' })]))[1], 'links')).toBe('');
	});

	test('an empty view yields the header alone rather than an empty file', () => {
		expect(alertsToCsv([])).toBe([...ALERTS_CSV_COLUMNS].map((column) => `"${column}"`).join(','));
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
