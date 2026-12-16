import { AlertEnrichment, AlertEnrichmentVersion } from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { playgroundState, randomId } from '../state';
import { API_BASE, nowIso, PLAYGROUND_ACTOR } from './shared';

const createEnrichmentVersion = (enrichment: AlertEnrichment, version: number): AlertEnrichmentVersion => ({
	id: randomId(),
	enrichmentId: enrichment.id,
	version,
	content: structuredClone(enrichment),
	author: enrichment.lastModifiedBy ?? enrichment.createdBy ?? PLAYGROUND_ACTOR,
	createdAt: enrichment.updatedAt,
});

export const enrichmentHandlers = [
	// ==================== ENRICHMENTS ====================
	http.get(`${API_BASE}/enrichments`, () => {
		return HttpResponse.json({ success: true, data: playgroundState.enrichments });
	}),

	http.get(`${API_BASE}/enrichments/:id/history`, ({ params }) => {
		const enrichment = playgroundState.enrichments.find((item) => item.id === Number(params.id));
		if (!enrichment) {
			return HttpResponse.json({ success: false, error: 'Enrichment not found' }, { status: 404 });
		}
		return HttpResponse.json({
			success: true,
			data: playgroundState.enrichmentVersions[enrichment.id] ?? [],
		});
	}),

	http.post(`${API_BASE}/enrichments`, async ({ request }) => {
		const body = (await request.json()) as Partial<(typeof playgroundState.enrichments)[0]>;
		const newEnrichment = {
			labelMatchers: [],
			addFields: [],
			priority: 0,
			...body,
			id: randomId(),
			createdAt: nowIso(),
			updatedAt: nowIso(),
		} as (typeof playgroundState.enrichments)[0];
		playgroundState.enrichments.unshift(newEnrichment);
		playgroundState.enrichmentVersions[newEnrichment.id] = [createEnrichmentVersion(newEnrichment, 1)];
		return HttpResponse.json({ success: true, data: newEnrichment });
	}),

	http.put(`${API_BASE}/enrichments/:id`, async ({ params, request }) => {
		const id = Number(params.id);
		const body = (await request.json()) as Partial<(typeof playgroundState.enrichments)[0]>;
		const enrichment = playgroundState.enrichments.find((e) => e.id === id);
		if (!enrichment) {
			return HttpResponse.json({ success: false, error: 'Enrichment not found' }, { status: 404 });
		}
		Object.assign(enrichment, body, { updatedAt: nowIso() });
		const versions = playgroundState.enrichmentVersions[id] ?? [];
		const nextVersion = (versions[0]?.version ?? 0) + 1;
		playgroundState.enrichmentVersions[id] = [createEnrichmentVersion(enrichment, nextVersion), ...versions];
		return HttpResponse.json({ success: true, data: enrichment });
	}),

	http.delete(`${API_BASE}/enrichments/:id`, ({ params }) => {
		const id = Number(params.id);
		playgroundState.enrichments = playgroundState.enrichments.filter((e) => e.id !== id);
		delete playgroundState.enrichmentVersions[id];
		return HttpResponse.json({ success: true, message: 'Enrichment deleted' });
	}),
];
