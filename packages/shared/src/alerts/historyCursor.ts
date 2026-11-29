// The history drawer's page cursor. A page ends at some instant; the next page starts
// strictly before that instant, except that entries AT the instant which the previous
// page did not return are included first. `skip` counts how many entries at `before`
// earlier pages already returned, so a run of same-millisecond entries (a flapping
// alert's trigger rows, or two events written in one tick) is never lost at a page
// boundary. Opaque to clients: base64url over JSON.
export interface AlertHistoryCursor {
	// ISO date of the oldest entry the previous page returned.
	before: string;
	// How many entries at exactly `before` the previous pages already returned.
	skip: number;
}

const toBase64Url = (text: string): string => {
	if (typeof Buffer !== 'undefined') return Buffer.from(text, 'utf8').toString('base64url');
	return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (text: string): string => {
	if (typeof Buffer !== 'undefined') return Buffer.from(text, 'base64url').toString('utf8');
	const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
	return atob(padded);
};

export const encodeAlertHistoryCursor = (cursor: AlertHistoryCursor): string =>
	toBase64Url(JSON.stringify({ b: cursor.before, s: cursor.skip }));

// null for anything that is not a cursor this build wrote (callers answer 400).
export const decodeAlertHistoryCursor = (text: string): AlertHistoryCursor | null => {
	try {
		const parsed = JSON.parse(fromBase64Url(text)) as { b?: unknown; s?: unknown };
		if (typeof parsed.b !== 'string' || Number.isNaN(Date.parse(parsed.b))) return null;
		if (typeof parsed.s !== 'number' || !Number.isInteger(parsed.s) || parsed.s < 0) return null;
		return { before: parsed.b, skip: parsed.s };
	} catch {
		return null;
	}
};
