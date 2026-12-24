import { describe, expect, test } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
	looksLikeJson,
	parseJsonTemplate,
	RawPlaceholder,
	renderJsonTemplate,
	serializeJsonTemplate,
	validateJsonTemplate,
} from '@OpsiMate/shared';
import { buildAlertContext, executeAction, ExecutableAction, renderHttpBody } from '../src/bl/actions/actionExecutor';

// The JSON body template of an HTTP action: whatever an alert's fields contain — quotes,
// backslashes, line breaks — the request that goes out is valid JSON and the receiver
// reads back the exact text. Text mode stays plain substitution, byte for byte.

const ctx = buildAlertContext({
	id: 'a-1',
	alertName: 'Disk "sda" at 95%',
	status: 'firing',
	summary: 'disk "sda" at 95%\nline two \\ backslash',
	tags: { env: 'prod', count: '3', flaky: 'true', nested: '{"a":1}' },
});
const resolve = (key: string) => ctx[key];

describe('renderJsonTemplate', () => {
	test('quotes, backslashes and line breaks in values come back intact through JSON.parse', () => {
		const out = renderJsonTemplate('{"text":"{{name}}","details":"{{summary}}"}', resolve);
		expect(JSON.parse(out)).toEqual({
			text: 'Disk "sda" at 95%',
			details: 'disk "sda" at 95%\nline two \\ backslash',
		});
	});

	test('a placeholder mixed with literal text, in a key, and nested in arrays/objects', () => {
		const out = renderJsonTemplate(
			'{"msg":"Alert {{name}} is {{status}}","{{label.env}}_env":true,"list":[{"id":"{{id}}"},"{{label.env}}"]}',
			resolve
		);
		expect(JSON.parse(out)).toEqual({
			msg: 'Alert Disk "sda" at 95% is firing',
			prod_env: true,
			list: [{ id: 'a-1' }, 'prod'],
		});
	});

	test('a bare placeholder is a JSON value when the text is one, a string otherwise', () => {
		const out = renderJsonTemplate(
			'{"count":{{label.count}},"flaky":{{label.flaky}},"nested":{{label.nested}},"name":{{name}},"env":{{label.env}}}',
			resolve
		);
		expect(JSON.parse(out)).toEqual({
			count: 3,
			flaky: true,
			nested: { a: 1 },
			name: 'Disk "sda" at 95%',
			env: 'prod',
		});
	});

	test('a bare JSON value goes in as written, so a long number is not rounded', () => {
		const values = new Map([
			['id', '7718342905617283945'],
			['ratio', '0.10'],
			['links', '[{"event":7718342905617283945}]'],
			['empty', ' '],
		]);
		const fill = (template: string) => renderJsonTemplate(template, (key) => values.get(key));
		expect(fill('{"id":{{id}},"ratio":{{ratio}},"links":{{links}},"empty":{{empty}}}')).toBe(
			'{"id":7718342905617283945,"ratio":0.10,"links":[{"event":7718342905617283945}],"empty":""}'
		);
		expect(fill('{\n  "ids": [{{id}}]\n}')).toBe('{\n  "ids": [\n    7718342905617283945\n  ]\n}');
		expect(fill('{ {{id}}: true }')).toBe('{"7718342905617283945":true}');
	});

	test('a lone surrogate in a bare JSON value is escaped, a valid pair is not', () => {
		const out = renderJsonTemplate('{"note":{{note}}}', () => '["\ud83d","\ude00","😀"]');
		expect(out).toBe('{"note":["\\ud83d","\\ude00","😀"]}');
	});

	test('unknown variables stay literal, inside and outside strings', () => {
		const out = renderJsonTemplate('{"a":"{{nope}}","b":{{nope}}}', resolve);
		expect(JSON.parse(out)).toEqual({ a: '{{nope}}', b: '{{nope}}' });
	});

	test('a multi-line template stays pretty-printed; a one-liner stays compact', () => {
		expect(renderJsonTemplate('{\n  "id": "{{id}}"\n}', resolve)).toBe('{\n  "id": "a-1"\n}');
		expect(renderJsonTemplate('{"id":"{{id}}"}', resolve)).toBe('{"id":"a-1"}');
	});

	test('an escaped quote before a placeholder does not confuse the scanner', () => {
		const out = renderJsonTemplate('{"q":"say \\"{{label.env}}\\""}', resolve);
		expect(JSON.parse(out)).toEqual({ q: 'say "prod"' });
	});

	test('validateJsonTemplate names the problem; looksLikeJson is a cheap hint', () => {
		expect(validateJsonTemplate('{"a":"{{id}}"}')).toBeNull();
		expect(validateJsonTemplate('{"a":{{id}}}')).toBeNull();
		expect(validateJsonTemplate('{"a":"{{id}}" "b":1}')).toMatch(/./);
		expect(validateJsonTemplate('just text {{id}}')).toMatch(/./);
		expect(looksLikeJson('  {"a":1}')).toBe(true);
		expect(looksLikeJson('[1]')).toBe(true);
		expect(looksLikeJson('text')).toBe(false);
	});
});

describe('renderHttpBody', () => {
	const cfg = (bodyTemplate: string, bodyFormat?: 'json' | 'text') => ({
		url: 'https://example.com',
		method: 'POST' as const,
		bodyTemplate,
		bodyFormat,
	});

	test('text mode and a legacy action without the field substitute as plain text', () => {
		const raw = `{"d":"disk "sda" at 95%\nline two \\ backslash"}`;
		expect(renderHttpBody(cfg('{"d":"{{summary}}"}', 'text'), ctx)).toBe(raw);
		expect(renderHttpBody(cfg('{"d":"{{summary}}"}'), ctx)).toBe(raw);
	});

	test('json mode escapes; an invalid json-mode template falls back to text rather than failing', () => {
		expect(JSON.parse(renderHttpBody(cfg('{"d":"{{summary}}"}', 'json'), ctx))).toEqual({ d: ctx.summary });
		expect(renderHttpBody(cfg('not json {{id}}', 'json'), ctx)).toBe('not json a-1');
	});
});

describe('over the wire', () => {
	test('the receiver can parse the body and gets the exact summary back', async () => {
		const received: string[] = [];
		const server = http.createServer((req, res) => {
			let body = '';
			req.on('data', (chunk: Buffer) => (body += chunk.toString()));
			req.on('end', () => {
				received.push(body);
				res.statusCode = 200;
				res.end('ok');
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook?q={{name}}`;
		try {
			const action: ExecutableAction = {
				name: 'json hook',
				type: 'http',
				config: {
					url,
					method: 'POST',
					headers: { 'X-Summary': '{{summary}}' },
					bodyTemplate: '{"summary":"{{summary}}","count":{{label.count}}}',
					bodyFormat: 'json',
				},
			};
			const result = await executeAction(action, ctx);
			expect(result.ok).toBe(true);
			expect(JSON.parse(received[0])).toEqual({ summary: ctx.summary, count: 3 });
		} finally {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});

interface ParsedTemplateObject {
	title: string;
	count: RawPlaceholder;
	tags: Array<string | RawPlaceholder>;
	nested: ParsedTemplateNested;
}

interface ParsedTemplateNested {
	enabled: boolean;
	retries: number;
	note: string | null;
}

describe('parseJsonTemplate', () => {
	test('parses plain JSON values and keeps placeholders inside strings', () => {
		expect(parseJsonTemplate('"hello"')).toBe('hello');
		expect(parseJsonTemplate('"Alert {{name}} is {{status}}"')).toBe('Alert {{name}} is {{status}}');
		expect(parseJsonTemplate('{"{{label.env}}_env":true}')).toEqual({ '{{label.env}}_env': true });
	});

	test('turns bare placeholders into RawPlaceholder instances across objects and arrays', () => {
		const parsed = parseJsonTemplate(
			'{"title":"{{name}}","count":{{count}},"tags":["prod",{{env}}],"nested":{"enabled":true,"retries":2,"note":null}}'
		) as ParsedTemplateObject;

		expect(parsed.title).toBe('{{name}}');
		expect(parsed.count).toBeInstanceOf(RawPlaceholder);
		expect(parsed.count.key).toBe('count');
		expect(parsed.tags[0]).toBe('prod');
		expect(parsed.tags[1]).toBeInstanceOf(RawPlaceholder);
		expect((parsed.tags[1] as RawPlaceholder).key).toBe('env');
		expect(parsed.nested).toEqual({ enabled: true, retries: 2, note: null });
	});

	test('throws when the template is not valid JSON', () => {
		expect(() => parseJsonTemplate('not json {{id}}')).toThrow();
	});
});

interface NestedMetaFixture {
	region: string;
	count: RawPlaceholder;
	flags: boolean[];
}

interface NestedObjectFixture {
	service: string;
	message: string;
	meta: NestedMetaFixture;
}

interface CompactFixture {
	id: string;
	count: RawPlaceholder;
}

describe('serializeJsonTemplate', () => {
	test('round-trips a plain string through parseJsonTemplate', () => {
		const input = 'plain string with "quotes" and \\backslash';
		const serialized = serializeJsonTemplate(input);

		expect(serialized).toBe(JSON.stringify(input));
		expect(parseJsonTemplate(serialized)).toEqual(input);
	});

	test('round-trips a placeholder inside a string through parseJsonTemplate', () => {
		const input = 'Alert {{name}} is {{status}}';
		const serialized = serializeJsonTemplate(input);

		expect(serialized).toBe('"Alert {{name}} is {{status}}"');
		expect(parseJsonTemplate(serialized)).toEqual(input);
	});

	test('round-trips a nested object with placeholders and RawPlaceholder values', () => {
		const input: NestedObjectFixture = {
			service: 'api-gateway',
			message: 'Host {{host}} reported {{summary}}',
			meta: {
				region: 'us-east-1',
				count: new RawPlaceholder('label.count'),
				flags: [true, false],
			},
		};
		const serialized = serializeJsonTemplate(input);

		expect(serialized).toContain('"count": {{label.count}}');
		expect(parseJsonTemplate(serialized)).toEqual(input);
	});

	test('respects the pretty flag for formatting', () => {
		const input: CompactFixture = { id: 'a-1', count: new RawPlaceholder('count') };

		expect(serializeJsonTemplate(input)).toBe('{\n  "id": "a-1",\n  "count": {{count}}\n}');
		expect(serializeJsonTemplate(input, false)).toBe('{"id":"a-1","count":{{count}}}');
	});
});
