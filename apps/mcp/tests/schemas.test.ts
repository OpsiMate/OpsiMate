import { describe, expect, test } from 'vitest';
import { expressionInputSchema } from '../src/mcp/schemas';

// The expression rides the request URL, so the schema refuses what would come back as
// an opaque 431 before the tool sends it.
describe('expressionInputSchema', () => {
	test('accepts a long ASCII expression and refuses one too big once URL-encoded', () => {
		expect(expressionInputSchema.safeParse(`summary = "${'%'.repeat(3000)}"`).success).toBe(true);
		const result = expressionInputSchema.safeParse(`summary = "${'漢'.repeat(1500)}"`);
		expect(result.success).toBe(false);
		if (!result.success) expect(result.error.issues[0].message).toMatch(/too long to send once URL-encoded/);
	});
});
