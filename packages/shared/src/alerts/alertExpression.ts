import { TAG_KEY_COLUMN_PREFIX, getTagKeyColumnId, isTagKeyColumn } from './alertView';

// Advanced alert filters: one boolean expression over alert fields, for the questions the
// sidebar's flat record cannot ask — ((application = shark AND site = japan AND NOT
// site = israel) AND (alertName contains "1234" OR alertName contains "213")). The
// sidebar record stays what it is (AND across fields, OR inside one); an expression is
// an extra constraint ANDed with it. This module is the model, the text grammar's parser
// and its printer; evaluation lives in alertQuery.ts next to the rest of the engine so
// the client, the server, the playground and MCP all read an expression the same way.
//
// The text form is what travels (API parameter, dashboard state, MCP, the AI filter):
//
//   expr    := or
//   or      := and ( OR and )*                      OR, ||, |
//   and     := not ( AND not )*                     AND, &&, &  (binds tighter than OR)
//   not     := NOT not | primary                    NOT, !
//   primary := '(' expr ')' | leaf
//   leaf    := field op value | field EXISTS | field NOT EXISTS
//   op      := = | == | is | != | is not | contains | not contains | starts with
//   field   := alertName | summary | status | severity | type | owner | lastComment
//            | tag.<key> | tags.<key> | tagKey:<key> | <key>   (a bare unknown name is a tag)
//            | "<key>"                                         (a quoted name is always a tag)
//   value   := "double quoted" | 'single quoted' | a bare word
//
// Words are case-insensitive; so are value comparisons ("severity = critical" matches
// the Critical facet). Base-field names are canonicalised by spelling only (alertname →
// alertName, last_comment → lastComment; no synonyms); a tag key keeps its exact spelling.

export type AlertExpressionOp = 'eq' | 'neq' | 'contains' | 'notContains' | 'startsWith' | 'exists' | 'notExists';

export type AlertExpression =
	| { type: 'and'; items: AlertExpression[] }
	| { type: 'or'; items: AlertExpression[] }
	| { type: 'not'; item: AlertExpression }
	| { type: 'leaf'; field: string; op: AlertExpressionOp; value?: string };

// Caps so a pasted monster can neither stall a 50k-alert evaluation nor blow the stack.
// The expression travels as a URL query parameter next to the filters JSON, so two caps
// apply: the characters a person reads (5000, ~150 conditions), enforced by the parser
// everywhere, and the bytes the request line carries once URL-encoded (quotes and spaces
// triple, non-ASCII can cost nine bytes a character), enforced only where NEW text
// enters — the dialog, saving a dashboard, the AI sanitizer — so an expression saved
// before the cap keeps loading and querying. 12 000 encoded bytes plus the rest of the
// request fits the server's 32 KB header budget; a proxy in front needs its request line
// raised to 16 KB (see infrastructure/helm/values.yaml).
export const ALERT_EXPRESSION_MAX_LENGTH = 5000;
export const ALERT_EXPRESSION_MAX_ENCODED_BYTES = 12_000;

// The bytes the expression adds to a request line, measured with the encoder the client
// and MCP actually use (URLSearchParams, which also escapes ' ( ) ! * ~).
export const alertExpressionEncodedBytes = (text: string): number =>
	new URLSearchParams([['e', text]]).toString().length - 2;

// Why a syntactically fine expression still cannot be used, or null when it can.
export const alertExpressionTransportProblem = (text: string): string | null => {
	const bytes = alertExpressionEncodedBytes(text);
	return bytes > ALERT_EXPRESSION_MAX_ENCODED_BYTES
		? `Expression is too long to send: ${bytes} bytes once URL-encoded, the limit is ${ALERT_EXPRESSION_MAX_ENCODED_BYTES} (symbols and non-ASCII characters cost up to nine bytes each)`
		: null;
};
export const ALERT_EXPRESSION_MAX_NODES = 200;
export const ALERT_EXPRESSION_MAX_DEPTH = 20;

// The base fields an expression may name, in their canonical spelling, with the aliases
// people type. Everything else is a tag key.
export const ALERT_EXPRESSION_BASE_FIELDS = [
	'alertName',
	'summary',
	'status',
	'severity',
	'type',
	'owner',
	'lastComment',
] as const;
export type AlertExpressionBaseField = (typeof ALERT_EXPRESSION_BASE_FIELDS)[number];

// Only spellings of the canonical names. A bare word that is not one of these is a tag
// key, so a tag called "priority", "source" or "name" is reachable by its bare name —
// synonyms here would silently swallow exactly the tag names alerts most often carry.
const FIELD_ALIASES: Record<string, AlertExpressionBaseField> = {
	alertname: 'alertName',
	alert_name: 'alertName',
	summary: 'summary',
	status: 'status',
	severity: 'severity',
	type: 'type',
	owner: 'owner',
	lastcomment: 'lastComment',
	last_comment: 'lastComment',
};

// The canonical field id for what the user wrote: a base field by any alias, or a tag
// column id. "tag.site", "tags.site", "tag:site" and "tagKey:site" all mean the site tag,
// and so does a bare "site" — a tag is the only thing a name can be once the base fields
// are ruled out.
// Plain-object dictionaries answer for inherited names too ("constructor", "__proto__"),
// so every lookup goes through an own-property check.
const own = <T>(dict: Record<string, T>, key: string): T | undefined =>
	Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;

export const normalizeAlertExpressionField = (raw: string): string => {
	const name = raw.trim();
	if (isTagKeyColumn(name)) return name;
	const base = own(FIELD_ALIASES, name.toLowerCase());
	if (base) return base;
	const tagPrefixed = /^tags?[.:](.+)$/i.exec(name);
	if (tagPrefixed) return getTagKeyColumnId(tagPrefixed[1]);
	return getTagKeyColumnId(name);
};

export const isAlertExpressionBaseField = (field: string): field is AlertExpressionBaseField =>
	(ALERT_EXPRESSION_BASE_FIELDS as readonly string[]).includes(field);

// ---------- tokens ----------

type TokenType = 'lparen' | 'rparen' | 'and' | 'or' | 'not' | 'op' | 'word' | 'string' | 'end';

interface Token {
	type: TokenType;
	value: string;
	position: number;
}

export interface AlertExpressionError {
	ok: false;
	message: string;
	// Character offset into the text where the problem starts, for the editor to mark.
	position: number;
}

export type AlertExpressionParseResult = { ok: true; expression: AlertExpression } | AlertExpressionError;

const fail = (message: string, position: number): AlertExpressionError => ({ ok: false, message, position });

const KEYWORDS: Record<string, TokenType> = {
	and: 'and',
	'&&': 'and',
	'&': 'and',
	or: 'or',
	'||': 'or',
	'|': 'or',
	not: 'not',
};

// A word may carry letters, digits and the characters that appear in tag keys and
// values people write bare: _ . : - / @ + #
const WORD_CHAR = /[A-Za-z0-9_.:\-/@+#*]/;

const tokenize = (text: string): Token[] | AlertExpressionError => {
	const tokens: Token[] = [];
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if (ch === '(') {
			tokens.push({ type: 'lparen', value: '(', position: i });
			i++;
			continue;
		}
		if (ch === ')') {
			tokens.push({ type: 'rparen', value: ')', position: i });
			i++;
			continue;
		}
		if (ch === '"' || ch === "'") {
			const quote = ch;
			let j = i + 1;
			let out = '';
			let closed = false;
			while (j < text.length) {
				const c = text[j];
				if (c === '\\' && j + 1 < text.length) {
					out += text[j + 1];
					j += 2;
					continue;
				}
				if (c === quote) {
					closed = true;
					break;
				}
				out += c;
				j++;
			}
			if (!closed) return fail('Unterminated quoted value', i);
			tokens.push({ type: 'string', value: out, position: i });
			i = j + 1;
			continue;
		}
		// Multi-character symbols first, so "!=" is one operator and "!" alone is NOT.
		const two = text.slice(i, i + 2);
		if (two === '!=' || two === '==') {
			tokens.push({ type: 'op', value: two === '==' ? '=' : '!=', position: i });
			i += 2;
			continue;
		}
		if (two === '&&' || two === '||') {
			tokens.push({ type: KEYWORDS[two], value: two, position: i });
			i += 2;
			continue;
		}
		if (ch === '=' || ch === '~') {
			tokens.push({ type: 'op', value: ch === '~' ? 'contains' : '=', position: i });
			i++;
			continue;
		}
		if (ch === '&' || ch === '|') {
			tokens.push({ type: KEYWORDS[ch], value: ch, position: i });
			i++;
			continue;
		}
		if (ch === '!') {
			tokens.push({ type: 'not', value: '!', position: i });
			i++;
			continue;
		}
		if (WORD_CHAR.test(ch)) {
			let j = i;
			while (j < text.length && WORD_CHAR.test(text[j])) j++;
			const word = text.slice(i, j);
			const keyword = own(KEYWORDS, word.toLowerCase());
			tokens.push({ type: keyword ?? 'word', value: word, position: i });
			i = j;
			continue;
		}
		return fail(`Unexpected character "${ch}"`, i);
	}
	tokens.push({ type: 'end', value: '', position: text.length });
	return tokens;
};

// ---------- parser ----------

// Word operators, matched case-insensitively against the upcoming word tokens. Longest
// first, so "is not" is not read as "is" followed by a value "not".
const WORD_OPERATORS: Array<{ words: string[]; op: AlertExpressionOp }> = [
	{ words: ['is', 'not'], op: 'neq' },
	{ words: ['not', 'contains'], op: 'notContains' },
	{ words: ['does', 'not', 'contain'], op: 'notContains' },
	{ words: ['not', 'exists'], op: 'notExists' },
	{ words: ['starts', 'with'], op: 'startsWith' },
	{ words: ['startswith'], op: 'startsWith' },
	{ words: ['is'], op: 'eq' },
	{ words: ['equals'], op: 'eq' },
	{ words: ['contains'], op: 'contains' },
	{ words: ['has'], op: 'contains' },
	{ words: ['exists'], op: 'exists' },
];
const SYMBOL_OPERATORS: Record<string, AlertExpressionOp> = { '=': 'eq', '!=': 'neq', contains: 'contains' };

class Parser {
	private index = 0;
	private nodes = 0;

	constructor(private readonly tokens: Token[]) {}

	private peek(offset = 0): Token {
		return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)];
	}

	private next(): Token {
		const token = this.tokens[this.index];
		if (this.index < this.tokens.length - 1) this.index++;
		return token;
	}

	private count(): AlertExpressionError | null {
		this.nodes++;
		if (this.nodes > ALERT_EXPRESSION_MAX_NODES) {
			return fail(`Expression has more than ${ALERT_EXPRESSION_MAX_NODES} parts`, this.peek().position);
		}
		return null;
	}

	parse(): AlertExpressionParseResult {
		if (this.peek().type === 'end') return fail('Expression is empty', 0);
		const result = this.parseOr(0);
		if (!result.ok) return result;
		const trailing = this.peek();
		if (trailing.type !== 'end') {
			return fail(
				trailing.type === 'rparen' ? 'Unmatched ")"' : `Unexpected "${trailing.value}"`,
				trailing.position
			);
		}
		return result;
	}

	private parseOr(depth: number): AlertExpressionParseResult {
		const first = this.parseAnd(depth);
		if (!first.ok) return first;
		const items = [first.expression];
		while (this.peek().type === 'or') {
			this.next();
			const nextItem = this.parseAnd(depth);
			if (!nextItem.ok) return nextItem;
			items.push(nextItem.expression);
		}
		if (items.length === 1) return first;
		const counted = this.count();
		if (counted) return counted;
		return { ok: true, expression: { type: 'or', items } };
	}

	private parseAnd(depth: number): AlertExpressionParseResult {
		const first = this.parseNot(depth);
		if (!first.ok) return first;
		const items = [first.expression];
		// "a AND b", and also "a b" with an implicit AND? No: juxtaposition is left as an
		// error so a forgotten operator is reported rather than silently joined.
		while (this.peek().type === 'and') {
			this.next();
			const nextItem = this.parseNot(depth);
			if (!nextItem.ok) return nextItem;
			items.push(nextItem.expression);
		}
		if (items.length === 1) return first;
		const counted = this.count();
		if (counted) return counted;
		return { ok: true, expression: { type: 'and', items } };
	}

	private parseNot(depth: number): AlertExpressionParseResult {
		if (this.peek().type === 'not') {
			// "NOT" directly before a word operator belongs to the operator ("NOT contains",
			// "NOT exists" are handled in the leaf); here it negates what follows.
			const notToken = this.next();
			if (depth + 1 > ALERT_EXPRESSION_MAX_DEPTH) {
				return fail(`Expression is nested deeper than ${ALERT_EXPRESSION_MAX_DEPTH} levels`, notToken.position);
			}
			const inner = this.parseNot(depth + 1);
			if (!inner.ok) return inner;
			const counted = this.count();
			if (counted) return counted;
			return { ok: true, expression: { type: 'not', item: inner.expression } };
		}
		return this.parsePrimary(depth);
	}

	private parsePrimary(depth: number): AlertExpressionParseResult {
		const token = this.peek();
		if (token.type === 'lparen') {
			if (depth + 1 > ALERT_EXPRESSION_MAX_DEPTH) {
				return fail(`Expression is nested deeper than ${ALERT_EXPRESSION_MAX_DEPTH} levels`, token.position);
			}
			this.next();
			const inner = this.parseOr(depth + 1);
			if (!inner.ok) return inner;
			const close = this.peek();
			if (close.type !== 'rparen') return fail('Missing ")"', close.position);
			this.next();
			return inner;
		}
		return this.parseLeaf();
	}

	// field op value — the field is a word or a quoted string (a tag key with spaces).
	private parseLeaf(): AlertExpressionParseResult {
		const fieldToken = this.peek();
		if (fieldToken.type !== 'word' && fieldToken.type !== 'string') {
			if (fieldToken.type === 'end') return fail('Expected a field name', fieldToken.position);
			if (fieldToken.type === 'rparen') return fail('Unmatched ")"', fieldToken.position);
			return fail(`Expected a field name, found "${fieldToken.value}"`, fieldToken.position);
		}
		this.next();
		// A quoted field name is exactly that tag — "status" is the tag called status, and
		// "tag.site" the tag called tag.site — while a bare name resolves aliases and
		// prefixes. The printer relies on this to write any key back unambiguously.
		const field =
			fieldToken.type === 'string'
				? getTagKeyColumnId(fieldToken.value)
				: normalizeAlertExpressionField(fieldToken.value);

		const opToken = this.peek();
		let op: AlertExpressionOp | null = null;
		if (opToken.type === 'op') {
			op = SYMBOL_OPERATORS[opToken.value];
			this.next();
		} else if (opToken.type === 'word' || opToken.type === 'not') {
			for (const candidate of WORD_OPERATORS) {
				if (
					candidate.words.every((word, k) => {
						const t = this.peek(k);
						return (t.type === 'word' || t.type === 'not') && t.value.toLowerCase() === word;
					})
				) {
					op = candidate.op;
					for (let k = 0; k < candidate.words.length; k++) this.next();
					break;
				}
			}
		}
		if (!op) {
			return fail(
				`Expected an operator after "${fieldToken.value}" (=, !=, contains, starts with, exists)`,
				opToken.position
			);
		}

		const counted = this.count();
		if (counted) return counted;
		if (op === 'exists' || op === 'notExists') {
			return { ok: true, expression: { type: 'leaf', field, op } };
		}
		const valueToken = this.peek();
		if (valueToken.type !== 'word' && valueToken.type !== 'string') {
			return fail(`Expected a value after "${fieldToken.value} ${opToken.value}"`, valueToken.position);
		}
		this.next();
		return { ok: true, expression: { type: 'leaf', field, op, value: valueToken.value } };
	}
}

export const parseAlertExpression = (text: string): AlertExpressionParseResult => {
	if (text.length > ALERT_EXPRESSION_MAX_LENGTH) {
		return fail(`Expression is longer than ${ALERT_EXPRESSION_MAX_LENGTH} characters`, ALERT_EXPRESSION_MAX_LENGTH);
	}
	if (text.trim() === '') return fail('Expression is empty', 0);
	const tokens = tokenize(text);
	if (!Array.isArray(tokens)) return tokens;
	return new Parser(tokens).parse();
};

// ---------- printer ----------

const OP_TEXT: Record<AlertExpressionOp, string> = {
	eq: '=',
	neq: '!=',
	contains: 'contains',
	notContains: 'not contains',
	startsWith: 'starts with',
	exists: 'exists',
	notExists: 'not exists',
};

// A field as a person writes it: base fields by their canonical name, a tag by its bare
// key when a bare key reads back as that tag, otherwise quoted (a quoted name is always
// the literal tag): keys with spaces, keys that are also base-field aliases, keys that
// start with a tag prefix themselves.
export const printAlertExpressionField = (field: string): string => {
	if (isTagKeyColumn(field)) {
		const key = field.slice(TAG_KEY_COLUMN_PREFIX.length);
		return isBareWord(key) && normalizeAlertExpressionField(key) === field ? key : quote(key);
	}
	return field;
};

const isBareWord = (value: string): boolean =>
	value.length > 0 && [...value].every((c) => WORD_CHAR.test(c)) && own(KEYWORDS, value.toLowerCase()) === undefined;
const quote = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const printNode = (node: AlertExpression, parentPrecedence: number): string => {
	switch (node.type) {
		case 'leaf': {
			const field = printAlertExpressionField(node.field);
			if (node.op === 'exists' || node.op === 'notExists') return `${field} ${OP_TEXT[node.op]}`;
			return `${field} ${OP_TEXT[node.op]} ${quote(node.value ?? '')}`;
		}
		case 'not':
			return `NOT ${printNode(node.item, 3)}`;
		case 'and': {
			const text = node.items.map((item) => printNode(item, 2)).join(' AND ');
			return parentPrecedence > 1 ? `(${text})` : text;
		}
		case 'or': {
			const text = node.items.map((item) => printNode(item, 1)).join(' OR ');
			return parentPrecedence > 0 ? `(${text})` : text;
		}
	}
};

// The canonical text of an expression: values always quoted, AND/OR/NOT in capitals,
// parentheses only where precedence needs them. parse(print(e)) is e.
export const printAlertExpression = (expression: AlertExpression): string => printNode(expression, 0);

// Every field the expression names, canonical ids, each once — for validation against the
// live vocabulary (does this tag exist?) and for the builder's field pickers.
export const alertExpressionFields = (expression: AlertExpression): string[] => {
	const out = new Set<string>();
	const walk = (node: AlertExpression): void => {
		if (node.type === 'leaf') out.add(node.field);
		else if (node.type === 'not') walk(node.item);
		else node.items.forEach(walk);
	};
	walk(expression);
	return [...out];
};
