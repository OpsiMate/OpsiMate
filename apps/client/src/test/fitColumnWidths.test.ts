import { fitColumnWidths } from '@/components/Alerts/AlertsTable/fitColumnWidths';
import { MAX_MANUAL_WIDTH_PX, MIN_MANUAL_WIDTH_PX } from '@/components/Alerts/AlertsTable/hooks/useColumnResize';
import { Alert, AlertSeverity, AlertStatus } from '@OpsiMate/shared';
import { describe, expect, test } from 'vitest';

// jsdom has no canvas: 8px per character stands in for the text measurer, so widths are
// predictable (chrome constants come from the real module).
const measure = (text: string) => text.length * 8;
const CELL = 16;
const HEADER = 34;

const alert = (overrides: Partial<Alert>): Alert => ({
	id: 'a',
	type: 'Custom',
	status: AlertStatus.FIRING,
	severity: AlertSeverity.INFO,
	isSilenced: false,
	createdAt: '2026-01-05T10:00:00.000Z',
	tags: {},
	startsAt: '2026-01-05T10:00:00.000Z',
	updatedAt: '2026-01-05T10:00:00.000Z',
	alertUrl: '',
	alertName: 'short',
	...overrides,
});

const labels = { alertName: 'Alert Name', owner: 'Owner', summary: 'Summary', lastComment: 'Last Comment' };

describe('fitColumnWidths', () => {
	test('a column takes its widest loaded value plus the cell padding', () => {
		const widths = fitColumnWidths({
			alerts: [alert({ alertName: 'short' }), alert({ id: 'b', alertName: 'a much longer alert name' })],
			columns: ['alertName'],
			columnLabels: labels,
			measure,
		});
		expect(widths.alertName).toBe('a much longer alert name'.length * 8 + CELL);
	});

	test('the header label wins when every value is shorter than it', () => {
		const widths = fitColumnWidths({
			alerts: [alert({ alertName: 'x' })],
			columns: ['alertName'],
			columnLabels: labels,
			measure,
		});
		expect(widths.alertName).toBe('Alert Name'.length * 8 + HEADER);
	});

	test('icon columns, actions and select are never fitted; Summary only when asked', () => {
		const columns = ['select', 'type', 'severity', 'status', 'alertName', 'summary', 'actions'];
		const widths = fitColumnWidths({ alerts: [alert({})], columns, columnLabels: labels, measure });
		expect(Object.keys(widths)).toEqual(['alertName']);
		const withSummary = fitColumnWidths({
			alerts: [alert({ summary: 'a summary line' })],
			columns,
			columnLabels: labels,
			measure,
			includeSummary: true,
		});
		expect(Object.keys(withSummary).sort()).toEqual(['alertName', 'summary']);
	});

	test('owner names are resolved from the users list and get the picker chrome', () => {
		const widths = fitColumnWidths({
			alerts: [alert({ ownerId: '7' }), alert({ id: 'b', ownerId: null })],
			columns: ['owner'],
			columnLabels: labels,
			users: [{ id: '7', fullName: 'Alexandra Montgomery' }],
			measure,
		});
		// 'Alexandra Montgomery' (20 chars) beats 'Unassigned'; chrome = cell 16 + avatar/gap/padding 42.
		expect(widths.owner).toBe(20 * 8 + CELL + 42);
	});

	test('tag columns measure the badge, and a value longer than the cap truncates at the cap', () => {
		const widths = fitColumnWidths({
			alerts: [alert({ tags: { site: 'NY' } }), alert({ id: 'b', tags: { site: 'x'.repeat(200) } })],
			columns: ['tagKey:site'],
			columnLabels: { 'tagKey:site': 'Site' },
			measure,
		});
		expect(widths['tagKey:site']).toBe(480);
	});

	test('date columns measure the formatted date, not the ISO string', () => {
		const iso = '2024-03-09T15:04:05.000Z';
		const widths = fitColumnWidths({
			alerts: [alert({ startsAt: iso })],
			columns: ['startsAt'],
			columnLabels: { startsAt: 'Started At' },
			measure,
		});
		// Whatever the locale renders, it is shorter than the 24-char ISO string and at
		// least as wide as the header.
		expect(widths.startsAt).toBeLessThan(iso.length * 8 + CELL);
		expect(widths.startsAt).toBeGreaterThanOrEqual('Started At'.length * 8 + HEADER);
	});

	test('results stay inside the manual width bounds and are whole pixels', () => {
		const widths = fitColumnWidths({
			alerts: [alert({ lastComment: 'y'.repeat(500) }), alert({ id: 'b', alertName: '' })],
			columns: ['lastComment', 'alertName'],
			columnLabels: labels,
			measure: (text) => text.length * 2.37,
		});
		for (const w of Object.values(widths)) {
			expect(Number.isInteger(w)).toBe(true);
			expect(w).toBeGreaterThanOrEqual(MIN_MANUAL_WIDTH_PX);
			expect(w).toBeLessThanOrEqual(MAX_MANUAL_WIDTH_PX);
		}
	});

	test('dates, owner and the header are measured in the 12px font the cells render; text cells in 14px', () => {
		const seen: Record<string, Set<string>> = {};
		const spy = (text: string, font: string) => {
			(seen[text] ??= new Set()).add(font.split(' ')[1]);
			return text.length * 8;
		};
		fitColumnWidths({
			alerts: [alert({ alertName: 'Name text', ownerId: '7', startsAt: '2024-03-09T15:04:05.000Z' })],
			columns: ['alertName', 'owner', 'startsAt'],
			columnLabels: { alertName: 'Alert Name', owner: 'Owner', startsAt: 'Started At' },
			users: [{ id: '7', fullName: 'Owner Person' }],
			measure: spy,
		});
		expect(seen['Name text']).toEqual(new Set(['14px']));
		expect(seen['Owner Person']).toEqual(new Set(['12px']));
		expect(seen['Alert Name']).toEqual(new Set(['12px']));
		const dateFonts = new Set(
			Object.entries(seen)
				.filter(([t]) => /\d/.test(t) && t !== 'Name text')
				.flatMap(([, f]) => [...f])
		);
		expect(dateFonts).toEqual(new Set(['12px']));
	});

	test('a summary is measured as the cell renders it, with its markup stripped', () => {
		const widths = fitColumnWidths({
			alerts: [alert({ summary: '<p><strong>short</strong></p>' })],
			columns: ['summary'],
			columnLabels: labels,
			includeSummary: true,
			measure,
		});
		expect(widths.summary).toBe('Summary'.length * 8 + HEADER);
	});

	test('no rows: every fitted column falls back to its header width', () => {
		const widths = fitColumnWidths({ alerts: [], columns: ['alertName', 'owner'], columnLabels: labels, measure });
		expect(widths).toEqual({ alertName: 'Alert Name'.length * 8 + HEADER, owner: 'Owner'.length * 8 + HEADER });
	});
});
