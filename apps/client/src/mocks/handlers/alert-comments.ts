import { ROOT_CAUSE_RATING_COMMENT_MAX } from '@OpsiMate/shared';
import { http, HttpResponse } from 'msw';
import { getPlaygroundUser, playgroundState, randomId } from '../state';
import { API_BASE, nowIso } from './shared';

interface RateRootCauseBody {
	rating?: unknown;
	comment?: unknown;
}

interface CreateCommentBody {
	userId: string;
	comment: string;
}

interface UpdateCommentBody {
	comment: string;
}

export const alertCommentHandlers = [
	// ==================== ALERT COMMENTS ====================
	http.get(`${API_BASE}/alerts/:alertId/root-cause`, ({ params }) => {
		const rootCause = playgroundState.rootCauses.find((rc) => rc.alertId === params.alertId) ?? null;
		return HttpResponse.json({ success: true, data: { rootCause } });
	}),

	http.post(`${API_BASE}/alerts/:alertId/root-cause/rating`, async ({ params, request }) => {
		// Mirror the server's zod validation: only 'up'/'down' mutate state.
		const body = (await request.json().catch((): null => null)) as RateRootCauseBody | null;
		const rating = body?.rating;
		if (rating !== 'up' && rating !== 'down') {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		// Present-but-not-a-string is a 400 on the server (zod), so it is here too.
		if (body?.comment !== undefined && typeof body.comment !== 'string') {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		const comment = typeof body?.comment === 'string' ? body.comment.trim() : '';
		if (comment.length > ROOT_CAUSE_RATING_COMMENT_MAX) {
			return HttpResponse.json({ success: false, error: 'Validation error' }, { status: 400 });
		}
		const rootCause = playgroundState.rootCauses.find((rc) => rc.alertId === params.alertId);
		if (!rootCause) {
			return HttpResponse.json({ success: false, error: 'No root cause for this alert' }, { status: 404 });
		}
		rootCause.rating = rating;
		rootCause.ratedBy = getPlaygroundUser().fullName;
		rootCause.ratedAt = new Date().toISOString();
		// Mirrors the server: the comment only ever accompanies a thumbs-down.
		rootCause.ratingComment = rating === 'down' && comment ? comment : null;
		return HttpResponse.json({ success: true, data: { rootCause, callbackDelivered: null } });
	}),

	http.get(`${API_BASE}/alerts/:alertId/comments`, ({ params }) => {
		const alertId = params.alertId as string;
		const comments = playgroundState.alertComments.filter((c) => c.alertId === alertId);
		return HttpResponse.json({ success: true, data: { comments } });
	}),

	http.post(`${API_BASE}/alerts/:alertId/comments`, async ({ params, request }) => {
		const alertId = params.alertId as string;
		const body = (await request.json()) as CreateCommentBody;

		const newComment = {
			id: `comment-${randomId()}`,
			alertId,
			userId: body.userId,
			comment: body.comment,
			createdAt: nowIso(),
			updatedAt: nowIso(),
		};

		playgroundState.alertComments.push(newComment);
		// Comments are not recorded in the alert history timeline.
		return HttpResponse.json({ success: true, data: { comment: newComment } });
	}),

	http.patch(`${API_BASE}/alerts/comments/:commentId`, async ({ params, request }) => {
		const commentId = params.commentId as string;
		const body = (await request.json()) as UpdateCommentBody;
		const comment = playgroundState.alertComments.find((c) => c.id === commentId);

		if (!comment) {
			return HttpResponse.json({ success: false, error: 'Comment not found' }, { status: 404 });
		}

		comment.comment = body.comment;
		comment.updatedAt = nowIso();

		return HttpResponse.json({ success: true, data: { comment } });
	}),

	http.delete(`${API_BASE}/alerts/comments/:commentId`, ({ params }) => {
		const commentId = params.commentId as string;
		playgroundState.alertComments = playgroundState.alertComments.filter((c) => c.id !== commentId);
		return HttpResponse.json({ success: true, message: 'Comment deleted successfully' });
	}),
];
