import type { Alert } from '@OpsiMate/shared';

// CSV export of the alerts table. The serializer is pure so it can be tested
// byte-for-byte; the click-the-link plumbing lives in the component, the same split the
// alert-history export uses.

export const ALERTS_CSV_COLUMNS = [
	'id',
	'status',
	'severity',
	'type',
	'alertName',
	'summary',
	'owner',
	'team',
	'startsAt',
	'updatedAt',
	'silenced',
	'tags',
	'alertUrl',
	'incidentId',
] as const;

export interface AlertsCsvOptions {
	// Owner id -> display name. An id the map does not know is written as the id, so an
	// export is never blank where the dashboard shows a name.
	ownerNames?: Map<string, string>;
}

// Spreadsheets execute cells that begin with a formula trigger even when the field is
// quoted, and alert text comes from external sources (alert names, summaries, tags), so
// the standard neutralization is a leading apostrophe, which spreadsheets read as
// "literal text". Applied to EVERY field: benign fields never start with a trigger, so
// the guard is invisible where it is not needed.
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;
const neutralizeFormula = (value: string): string => (FORMULA_TRIGGER.test(value) ? `'${value}` : value);

// Line breaks are normalized BEFORE the guard runs, so the guard sees the same leading
// characters the cell will carry. A summary that starts with LF is not a trigger on its
// own, but after normalization the cell begins with CR - which is - and an importer that
// strips leading control characters would then evaluate a following `=`. Normalizing
// first makes exactly that value get the apostrophe.
const normalizeLineBreaks = (value: string): string => value.replace(/\r\n|\r|\n/g, '\r\n');

// RFC 4180: quote every field, double any quotes inside, and normalize embedded line
// breaks to CRLF so a multi-line summary stays one record for strict parsers.
const csvField = (value: string): string => `"${neutralizeFormula(normalizeLineBreaks(value)).replace(/"/g, '""')}"`;

const formatTags = (tags: Record<string, string> | undefined): string =>
	Object.entries(tags ?? {})
		.map(([key, value]) => `${key}=${value}`)
		.join('; ');

// A silenced alert carries its expiry; "forever" is a silenced alert with no expiry, and
// an unsilenced one leaves the cell empty. A plain yes/no would hide when the silence
// lapses, which is the one thing an export is often used to check.
const formatSilence = (alert: Alert): string => {
	if (!alert.isSilenced) return '';
	return alert.silencedUntil ?? 'forever';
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

export const alertsToCsv = (alerts: Alert[], options: AlertsCsvOptions = {}): string => {
	const ownerLabel = (alert: Alert): string => {
		if (!alert.ownerId) return '';
		return options.ownerNames?.get(alert.ownerId) ?? alert.ownerId;
	};

	const rows = alerts.map((alert) =>
		[
			alert.id,
			alert.status,
			alert.severity,
			alert.type,
			alert.alertName ?? '',
			alert.summary ?? '',
			ownerLabel(alert),
			alert.team ?? '',
			alert.startsAt,
			alert.updatedAt,
			formatSilence(alert),
			formatTags(alert.tags),
			alert.alertUrl ?? '',
			alert.incidentId == null ? '' : String(alert.incidentId),
		]
			.map(csvField)
			.join(',')
	);

	return [ALERTS_CSV_COLUMNS.map(csvField).join(','), ...rows].join('\r\n');
};

// "alert-export-view-183-2026-12-07-17-04-05.csv" — the scope and the row count are in the
// name because several exports land in the same download folder and the timestamp is the
// only other thing telling them apart. Characters Windows forbids in a name (":") are
// replaced, so the same name works everywhere.
export const alertsCsvFilename = (count: number, scope: 'view' | 'selected', now: Date = new Date()): string => {
	const stamp = now.toISOString().slice(0, 19).replace(/[T:]/g, '-');
	return `alert-export-${scope}-${count}-${stamp}.csv`;
};
