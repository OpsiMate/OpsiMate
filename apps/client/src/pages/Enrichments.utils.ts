import type { AlertEnrichment } from '@OpsiMate/shared';

// The Enrichment column's badges as one string, in render order and with the same
// wording the badges use ("+key=value", the link label, "summary: …"). The column sorts
// by this, so it has to mirror EffectBadges in Enrichments.tsx: anything the key adds that the badge
// omits (or vice versa) makes the order disagree with what the row shows. Keep the two
// together — the last drift here was a key that fell back to a link's url while the
// badge rendered only its label.
export const describeEnrichmentEffects = (enrichment: AlertEnrichment): string =>
	[
		...(enrichment.addFields ?? []).map((f) => `+${f.key}=${f.value}`),
		...(enrichment.addLinks ?? []).map((l) => l.label),
		enrichment.summaryTemplate ? `summary: ${enrichment.summaryTemplate}` : '',
	]
		.filter(Boolean)
		.join(' ');
