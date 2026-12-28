// JSON body templates for HTTP actions. A template like {"text": "{{summary}}"} is written
// once and filled per alert — and an alert's summary can hold quotes, backslashes or
// newlines, which plain text substitution would paste in raw and break the JSON. Here
// the template is treated as JSON, not text: placeholders are swapped for sentinels,
// the template is parsed, the values are set on the parsed structure, and the result is
// serialised again — so whatever the values contain, the output is valid JSON and the
// receiver reads back exactly the text the alert carried.
//
// A placeholder may also stand bare, outside any string ({"count": {{count}}}); it is
// quoted for parsing and, on output, inserted as a JSON value when the text is one
// (a number, true/false/null, an object or array), as a string otherwise. The value goes
// in as written: read into a JavaScript number, a 19-digit id would come out rounded.

export type HttpBodyFormat = 'json' | 'text';

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

interface Placeholder {
	key: string;
	// Appeared outside a JSON string literal, so the value may be a non-string JSON value.
	bare: boolean;
}

interface Tokenized {
	// The template with every placeholder replaced by a sentinel, bare ones quoted.
	text: string;
	sentinels: Map<string, Placeholder>;
	sentinelPattern: RegExp;
}

// Replaces placeholders with sentinels, tracking whether each sat inside a string literal.
// A tiny scanner, because the template is not yet valid JSON while it holds placeholders.
const tokenize = (template: string): Tokenized => {
	const nonce = Math.random().toString(36).slice(2, 10);
	const sentinels = new Map<string, Placeholder>();
	let text = '';
	let inString = false;
	let escaped = false;
	let index = 0;
	const placeholderAt = (at: number): RegExpExecArray | null => {
		PLACEHOLDER.lastIndex = at;
		const match = PLACEHOLDER.exec(template);
		return match && match.index === at ? match : null;
	};
	while (index < template.length) {
		const char = template[index];
		if (inString) {
			if (escaped) escaped = false;
			else if (char === '\\') escaped = true;
			else if (char === '"') inString = false;
			else {
				const match = placeholderAt(index);
				if (match) {
					const sentinel = `__ph_${nonce}_${sentinels.size}__`;
					sentinels.set(sentinel, { key: match[1], bare: false });
					text += sentinel;
					index += match[0].length;
					continue;
				}
			}
		} else if (char === '"') {
			inString = true;
		} else {
			const match = placeholderAt(index);
			if (match) {
				const sentinel = `__ph_${nonce}_${sentinels.size}__`;
				sentinels.set(sentinel, { key: match[1], bare: true });
				text += `"${sentinel}"`;
				index += match[0].length;
				continue;
			}
		}
		text += char;
		index += 1;
	}
	return { text, sentinels, sentinelPattern: new RegExp(`__ph_${nonce}_\\d+__`, 'g') };
};

// null when the template is valid JSON once its placeholders are read as strings;
// otherwise the parser's message, for the form to show.
export const validateJsonTemplate = (template: string): string | null => {
	try {
		JSON.parse(tokenize(template).text);
		return null;
	} catch (error) {
		return error instanceof Error ? error.message.replace(/^JSON\.parse: /, '') : 'Invalid JSON';
	}
};

export const looksLikeJson = (template: string): boolean => /^\s*[[{]/.test(template);

// The JSON a bare value is inserted as (42, true, null, {...}, [...]), or undefined when
// the text is not JSON and goes in as a string. Unknown placeholders stay literal, as
// everywhere else.
const bareJson = (value: string): string | undefined => {
	const trimmed = value.trim();
	if (!/^(-?\d|true$|false$|null$|[[{])/.test(trimmed)) return undefined;
	try {
		JSON.parse(trimmed);
		// A lone surrogate has no UTF-8 form, so it is escaped as JSON.stringify would.
		return trimmed.replace(/\p{Surrogate}/gu, (unit) => `\\u${unit.charCodeAt(0).toString(16)}`);
	} catch {
		return undefined;
	}
};

export type TemplateResolver = (key: string) => string | undefined;

const fillText = (text: string, tokens: Tokenized, resolve: TemplateResolver): string =>
	text.replace(tokens.sentinelPattern, (sentinel) => {
		const placeholder = tokens.sentinels.get(sentinel);
		if (!placeholder) return sentinel;
		return resolve(placeholder.key) ?? `{{${placeholder.key}}}`;
	});

// A bare placeholder with a JSON value keeps its sentinel; its JSON is left in `raws`, to
// take the sentinel's place once the rest is serialised.
const fill = (node: unknown, tokens: Tokenized, resolve: TemplateResolver, raws: Map<string, string>): unknown => {
	if (typeof node === 'string') {
		const whole = tokens.sentinels.get(node);
		if (whole?.bare) {
			const value = resolve(whole.key);
			if (value === undefined) return `{{${whole.key}}}`;
			const json = bareJson(value);
			if (json === undefined) return value.trim() === '' ? '' : value;
			raws.set(node, json);
			return node;
		}
		return fillText(node, tokens, resolve);
	}
	if (Array.isArray(node)) return node.map((item) => fill(item, tokens, resolve, raws));
	if (node !== null && typeof node === 'object') {
		const out: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
			// A key is always a string, also when its placeholder stands bare.
			out[fillText(key, tokens, resolve)] = fill(value, tokens, resolve, raws);
		}
		return out;
	}
	return node;
};

// The template filled in as JSON. Throws when the template itself is not valid JSON —
// callers decide whether that is a validation error (saving) or a reason to fall back to
// text substitution (running an action saved before validation existed).
export const renderJsonTemplate = (template: string, resolve: TemplateResolver): string => {
	const tokens = tokenize(template);
	const parsed = JSON.parse(tokens.text) as unknown;
	const raws = new Map<string, string>();
	const filled = fill(parsed, tokens, resolve, raws);
	// Keep the template's shape: pretty when it was written over several lines.
	const body = template.includes('\n') ? JSON.stringify(filled, null, 2) : JSON.stringify(filled);
	if (raws.size === 0) return body;
	return body.replace(/"__ph_\w+__"/g, (quoted) => raws.get(quoted.slice(1, -1)) ?? quoted);
};

// A bare placeholder ({{count}} outside any string) as a value in a parsed template: the
// form editor shows it as "variable (raw)" and the serializer writes it back bare.
export class RawPlaceholder {
	constructor(public readonly key: string) {}
}

const restore = (node: unknown, tokens: Tokenized): unknown => {
	if (typeof node === 'string') {
		const whole = tokens.sentinels.get(node);
		if (whole?.bare) return new RawPlaceholder(whole.key);
		return node.replace(tokens.sentinelPattern, (sentinel) => {
			const placeholder = tokens.sentinels.get(sentinel);
			return placeholder ? `{{${placeholder.key}}}` : sentinel;
		});
	}
	if (Array.isArray(node)) return node.map((item) => restore(item, tokens));
	if (node !== null && typeof node === 'object') {
		const out: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
			out[restore(key, tokens) as string] = restore(value, tokens);
		}
		return out;
	}
	return node;
};

// The template as a JSON value with its placeholders kept: "{{name}} fired" stays that
// string, a bare {{count}} becomes a RawPlaceholder. Throws when the template is not JSON.
export const parseJsonTemplate = (template: string): unknown => {
	const tokens = tokenize(template);
	return restore(JSON.parse(tokens.text) as unknown, tokens);
};

// The inverse: a value from parseJsonTemplate (or edited from it) back to template text,
// RawPlaceholders written bare. Pretty-printed with two spaces, the way people write them.
export const serializeJsonTemplate = (value: unknown, pretty = true): string => {
	const nonce = Math.random().toString(36).slice(2, 10);
	const raws = new Map<string, string>();
	const text = JSON.stringify(
		value,
		(_key, node: unknown) => {
			if (node instanceof RawPlaceholder) {
				const sentinel = `__raw_${nonce}_${raws.size}__`;
				raws.set(sentinel, node.key);
				return sentinel;
			}
			return node;
		},
		pretty ? 2 : undefined
	);
	return text.replace(
		new RegExp(`"__raw_${nonce}_\\d+__"`, 'g'),
		(quoted) => `{{${raws.get(quoted.slice(1, -1)) ?? ''}}}`
	);
};
