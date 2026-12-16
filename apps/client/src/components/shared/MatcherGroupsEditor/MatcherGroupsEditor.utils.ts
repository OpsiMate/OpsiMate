import { getLabelMatcherGroups, getNameNeedles, MatcherCriteria, MutePolicyLabelMatcher } from '@OpsiMate/shared';

export type MatcherRow = Pick<MutePolicyLabelMatcher, 'key' | 'value' | 'op'>;

// Cleans editor state for submission: trims, drops incomplete rows and empty groups.
export const cleanMatcherGroups = (groups: MatcherRow[][]): MatcherRow[][] =>
	groups
		.map((group) =>
			group
				.map((m) => ({
					key: m.key.trim(),
					// "exists" ignores the value; store it empty so the row reads as what it is.
					value: m.op === 'exists' ? '' : m.value.trim(),
					// The op must survive cleaning — omitting it silently turns every
					// "contains" matcher back into equals at save time.
					...(m.op === 'contains' || m.op === 'exists' ? { op: m.op } : {}),
				}))
				.filter((m) => m.key && (m.value || m.op === 'exists'))
		)
		.filter((group) => group.length > 0);

// One matcher as the user reads it: "site exists", "team ~ db", "env=prod".
export const describeMatcher = (m: MutePolicyLabelMatcher): string =>
	m.op === 'exists' ? `${m.key} exists` : m.op === 'contains' ? `${m.key} ~ ${m.value}` : `${m.key}=${m.value}`;

// True when the entity has any complete matcher (used by the pages' empty-state checks).
export const hasMatcherCriteria = (criteria: MatcherCriteria): boolean => getLabelMatcherGroups(criteria).length > 0;

// The matcher groups as the text a user reads in the badges ("env=prod AND team~db OR
// …"). Sorting a Match column has to compare what the column SHOWS — comparing only
// part of it (say the name needles) makes rows with visibly different matchers sort as
// equal, which reads as the sort being broken.
export const describeMatcherCriteria = (criteria: MatcherCriteria): string =>
	getLabelMatcherGroups(criteria)
		.map((group) => group.map(describeMatcher).join(' AND '))
		.join(' OR ');

// The name needles in the badge's own wording, so a sort key built from this reads in
// the same order as the cell.
const describeNameNeedles = (criteria: MatcherCriteria): string => {
	const needles = getNameNeedles(criteria);
	return needles.length > 0 ? `name ~ ${needles.map((n) => `"${n}"`).join(' or ')}` : '';
};

// The WHOLE scope cell as one string: name badge first, then either "All alerts" or the
// matcher badges — the order the pages render them in.
//
// Built from the rendered wording rather than the raw fields on purpose. Any other key
// produces an order that looks wrong to someone reading the column, and the two can
// drift apart silently: matchAll is not exclusive with name needles, so a policy that
// shows `name ~ "foo"` AND `All alerts` previously sorted as bare "All alerts" —
// indistinguishable from every other match-all rule.
export const describeCriteriaScope = (criteria: MatcherCriteria, matchAll = false): string =>
	[describeNameNeedles(criteria), matchAll ? 'All alerts' : describeMatcherCriteria(criteria)]
		.filter(Boolean)
		.join(' ');
