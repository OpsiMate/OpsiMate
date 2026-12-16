// RFC 4180 serialization shared by every CSV the client downloads (the alerts table and an
// alert's history timeline). It lives in one place on purpose: the formula guard is a
// safety measure, and two copies of it drift — the one that drifts is the one nobody
// re-reads, and the export that keeps it is the one that ends up executing a cell.

// Spreadsheets execute cells that begin with a formula trigger even when the field is
// properly quoted, and most of what these exports carry is user-typed or externally
// sourced text (alert names, summaries, tags, actor names, comments). The standard
// neutralization is a leading apostrophe, which spreadsheets read as "literal text".
export const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

export const neutralizeFormula = (value: string): string => (FORMULA_TRIGGER.test(value) ? `'${value}` : value);

// Line breaks are normalized BEFORE the guard runs, so the guard sees exactly the
// characters the cell will carry. A value starting with LF is not a trigger on its own,
// but written as CRLF the cell begins with CR — which is — and an importer that strips
// leading control characters would then evaluate a following "=".
export const normalizeLineBreaks = (value: string): string => value.replace(/\r\n|\r|\n/g, '\r\n');

// Quote every field, double any quotes inside, and normalize embedded line breaks to CRLF
// so a multi-line value stays one record for strict parsers.
export const csvField = (value: string): string =>
	`"${neutralizeFormula(normalizeLineBreaks(value)).replace(/"/g, '""')}"`;

export const csvRecord = (values: readonly string[]): string => values.map(csvField).join(',');

// CRLF record separator per RFC 4180 (embedded breaks are normalized to CRLF too, but stay
// inside their quotes).
export const toCsv = (header: readonly string[], rows: readonly (readonly string[])[]): string =>
	[csvRecord(header), ...rows.map(csvRecord)].join('\r\n');
