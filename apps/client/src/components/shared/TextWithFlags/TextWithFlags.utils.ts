const REGIONAL_INDICATOR_A = 0x1f1e6;
const FLAG_PAIR = /\p{Regional_Indicator}{2}/gu;
// The same test without the global flag (a global regex keeps lastIndex between calls),
// shared so the hot path — every tag cell — allocates nothing.
const HAS_FLAG_PAIR = /\p{Regional_Indicator}{2}/u;

// Vite emits one asset per flag (?no-inline: never a data URI in the bundle, which would
// add ~400 KB for flags most pages never show) and this module holds only their URLs; a
// flag's SVG is fetched the first time it is shown. The node_modules path is relative to
// this file so the glob survives pnpm's symlinked layout. Only the two-letter country
// files: the package also ships subdivision flags (GB-ENG, ES-CT) no emoji pair spells.
const FLAG_URLS = import.meta.glob<string>('../../../../node_modules/country-flag-icons/3x2/[A-Z][A-Z].svg', {
	query: '?no-inline',
	import: 'default',
	eager: true,
});

const flagUrlByCode = new Map<string, string>();
for (const [path, url] of Object.entries(FLAG_URLS)) {
	const code = path.match(/\/([A-Z]{2})\.svg$/)?.[1];
	if (code) flagUrlByCode.set(code, url);
}

// The ISO 3166-1 alpha-2 code a regional-indicator pair spells: 🇮🇱 -> "IL".
export const flagEmojiToCode = (emoji: string): string =>
	[...emoji].map((char) => String.fromCharCode((char.codePointAt(0) ?? 0) - REGIONAL_INDICATOR_A + 65)).join('');

export const flagUrlFor = (code: string): string | undefined => flagUrlByCode.get(code.toUpperCase());

// How many flags the bundle knows. Exposed for the test that guards the glob: if the
// node_modules layout ever stops matching, the build still succeeds — with zero flags.
export const bundledFlagCount = (): number => flagUrlByCode.size;

export type TextSegment = { type: 'text'; text: string } | { type: 'flag'; emoji: string; code: string };

// Split text into plain runs and flag pairs, in order. "IL 🇮🇱" -> [text "IL ", flag IL].
export const splitFlags = (text: string): TextSegment[] => {
	const segments: TextSegment[] = [];
	let last = 0;
	for (const match of text.matchAll(FLAG_PAIR)) {
		const index = match.index ?? 0;
		if (index > last) segments.push({ type: 'text', text: text.slice(last, index) });
		segments.push({ type: 'flag', emoji: match[0], code: flagEmojiToCode(match[0]) });
		last = index + match[0].length;
	}
	if (last < text.length) segments.push({ type: 'text', text: text.slice(last) });
	return segments;
};

export const containsFlag = (text: string): boolean => HAS_FLAG_PAIR.test(text);
