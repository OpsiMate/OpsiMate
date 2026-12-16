import { describe, expect, test } from 'vitest';
import { INTEGRATIONS, TAG_COLORS } from '@/pages/Integrations.constants';

const TAGS_WITHOUT_COLOR = ['Cloud', 'Infrastructure', 'Uptime'];

describe('integrations catalog', () => {
	test('every integration has a unique id', () => {
		const ids = INTEGRATIONS.map((integration) => integration.id);

		expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
	});

	test('every integration has a non-empty name', () => {
		const unnamed = INTEGRATIONS.filter((integration) => integration.name.trim() === '');

		expect(unnamed.map((integration) => integration.id)).toEqual([]);
	});

	test('every integration uses only tags that exist in TAG_COLORS, apart from the known exceptions', () => {
		const coloredTags = Object.keys(TAG_COLORS);
		const usedTags = INTEGRATIONS.flatMap((integration) => integration.tags);
		const uncoloredTags = usedTags.filter((tag) => !coloredTags.includes(tag));

		expect([...new Set(uncoloredTags)].sort()).toEqual(TAGS_WITHOUT_COLOR);
	});
});
