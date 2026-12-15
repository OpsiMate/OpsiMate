import { createHash } from 'node:crypto';
import { Request, Response } from 'express';
import {
	AlertHistory,
	CreateCommentSchema,
	Logger,
	UpdateCommentSchema,
	UpdateDailyResetSettingsSchema,
	UpsertRootCauseSchema,
	RateRootCauseSchema,
} from '@OpsiMate/shared';
import { AlertBL, AutoFixResolveError } from '../../../bl/alerts/alert.bl';
import {
	ALERT_QUERY_PARAM_KEYS,
	AlertAnalyticsParamsSchema,
	AlertBulkActionSchema,
	AlertFacetsParamsSchema,
	AlertHistoryParamsSchema,
	DEFAULT_HISTORY_PAGE,
	AlertGroupsParamsSchema,
	AlertListQueryParamsSchema,
	SetAlertOwnerSchema,
	ResolveAlertBodySchema,
	SilenceAlertBodySchema,
} from './models';
import { isZodError } from '../../../utils/isZodError.ts';
import { routeParam } from '../../../utils/routeParams.ts';
import { RootCauseBL, RootCauseNotFoundError } from '../../../bl/rootCause/rootCause.bl.ts';
import { ifNoneMatchSatisfied } from '../../../utils/etag';
import { AuthenticatedRequest } from '../../../middleware/auth.ts';

const logger: Logger = new Logger('api/v1/alerts/controller');

// String() — the JWT carries the id as a number; comments and callbacks carry it as text.
const actorIdOf = (req: AuthenticatedRequest): string | null => (req.user != null ? String(req.user.id) : null);

const hasAlertQueryParams = (req: Request): boolean =>
	ALERT_QUERY_PARAM_KEYS.some((key) => req.query[key] !== undefined);

export class AlertController {
	constructor(
		private alertBL: AlertBL,
		private rootCauseBL: RootCauseBL
	) {}

	async getAlerts(req: Request, res: Response) {
		try {
			if (hasAlertQueryParams(req)) {
				const query = AlertListQueryParamsSchema.parse(req.query);
				const page = await this.alertBL.queryAlerts(query);
				return this.sendAlertsPage(req, res, page);
			}
			const snapshot = await this.alertBL.getAlertsSnapshot();
			return this.sendAlertsSnapshot(req, res, snapshot);
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error getting alerts:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async getAlertFacets(req: Request, res: Response) {
		try {
			const params = AlertFacetsParamsSchema.parse(req.query);
			const result = await this.alertBL.getAlertFacets(params.filters ?? {}, params.fields, {
				from: params.from,
				to: params.to,
			});
			return res.json({ success: true, data: result });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error computing alert facets:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async getAlertGroupSummaries(req: Request, res: Response) {
		try {
			const params = AlertGroupsParamsSchema.parse(req.query);
			const groups = await this.alertBL.getAlertGroupSummaries(params, params.groupBy, params.timeZone);
			return res.json({ success: true, data: { groups } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error computing alert group summaries:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async getResolvedAlertGroupSummaries(req: Request, res: Response) {
		try {
			const params = AlertGroupsParamsSchema.parse(req.query);
			const groups = await this.alertBL.getResolvedAlertGroupSummaries(params, params.groupBy, params.timeZone);
			return res.json({ success: true, data: { groups } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error computing resolved alert group summaries:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async getResolvedAlertFacets(req: Request, res: Response) {
		try {
			const params = AlertFacetsParamsSchema.parse(req.query);
			const result = await this.alertBL.getResolvedAlertFacets(params.filters ?? {}, params.fields, {
				from: params.from,
				to: params.to,
			});
			return res.json({ success: true, data: result });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error computing resolved alert facets:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	// One request acts on many alerts — by explicit ids (the loaded selection) or by a
	// list query the BL resolves against the full dataset ("apply to all N matching").
	// 409: the request was understood, the alert's state forbids it — a person cannot
	// resolve what its source fixes on its own. Which alerts, so a bulk caller can unselect them.
	private static refuseAutoFixResolve(res: Response, error: AutoFixResolveError) {
		return res.status(409).json({ success: false, error: error.message, autoFixedAlertIds: error.alertIds });
	}

	async bulkAlertAction(req: AuthenticatedRequest, res: Response) {
		try {
			const body = AlertBulkActionSchema.parse(req.body ?? {});
			// Comments must carry their author; every other action degrades to a null actor.
			// 400, not 401: the client treats any 401 as an expired session and logs out,
			// and this is a semantic problem with the request (api-token callers have no
			// user identity to attribute a comment to), not an authentication failure.
			if (body.action === 'comment' && req.user == null) {
				return res.status(400).json({ success: false, error: 'The comment action requires a signed-in user' });
			}
			const result = await this.alertBL.bulkAlertAction(body, {
				// String() — the JWT carries the id as a number; comments store it as TEXT.
				id: req.user != null ? String(req.user.id) : null,
				name: req.user?.fullName ?? null,
			});
			return res.json({ success: true, data: result });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			if (error instanceof AutoFixResolveError) return AlertController.refuseAutoFixResolve(res, error);
			logger.error('Error running bulk alert action:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	// Paged responses get the same revalidation contract as the snapshot: the ETag is
	// content-derived, so an unchanged page (the common poll) is a bodyless 304.
	private sendAlertsPage(
		req: Request,
		res: Response,
		page: { items: unknown[]; total: number; nextCursor: string | null }
	) {
		const body = JSON.stringify({
			success: true,
			data: { alerts: page.items, total: page.total, nextCursor: page.nextCursor },
		});
		const etag = `"${createHash('sha1').update(body).digest('hex')}"`;
		res.set('ETag', etag);
		res.set('Cache-Control', 'no-cache');
		if (ifNoneMatchSatisfied(req.headers['if-none-match'], etag)) {
			return res.status(304).end();
		}
		return res.type('application/json').send(body);
	}

	// The list is identical for every viewer and polled on a short interval, so the
	// content-derived ETag turns the common "nothing changed since your last poll" case
	// into a bodyless 304. The body string is assembled from the snapshot's precomputed
	// JSON — one serialization per compute, not one per poller.
	private sendAlertsSnapshot(req: Request, res: Response, snapshot: { json: string; etag: string }) {
		res.set('ETag', snapshot.etag);
		// Polling data: always revalidate, never reuse blind.
		res.set('Cache-Control', 'no-cache');
		if (ifNoneMatchSatisfied(req.headers['if-none-match'], snapshot.etag)) {
			return res.status(304).end();
		}
		return res.type('application/json').send(`{"success":true,"data":{"alerts":${snapshot.json}}}`);
	}

	async getDailyResetSettings(_req: AuthenticatedRequest, res: Response) {
		try {
			const settings = await this.alertBL.getDailyResetSettings();
			return res.json({ success: true, data: settings });
		} catch (error) {
			logger.error('Error getting daily reset settings:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async updateDailyResetSettings(req: AuthenticatedRequest, res: Response) {
		try {
			const updates = UpdateDailyResetSettingsSchema.parse(req.body ?? {});
			const settings = await this.alertBL.updateDailyResetSettings(updates);
			return res.json({ success: true, data: settings });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error updating daily reset settings:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async silenceAlert(req: AuthenticatedRequest, res: Response) {
		try {
			const id = routeParam(req, 'id');
			if (!id) {
				return res.status(400).json({ success: false, error: 'Alert id is required' });
			}
			const { silencedUntil, comment } = SilenceAlertBodySchema.parse(req.body ?? {});
			const alert = await this.alertBL.silenceAlert(
				id,
				// String() — the JWT carries the id as a number; comments store it as TEXT.
				{ id: req.user != null ? String(req.user.id) : null, name: req.user?.fullName ?? null },
				silencedUntil ?? null,
				comment
			);
			if (!alert) {
				return res.status(404).json({ success: false, error: 'Alert not found' });
			}
			return res.json({ success: true, data: { alert } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error silencing alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async unsilenceAlert(req: AuthenticatedRequest, res: Response) {
		try {
			const id = routeParam(req, 'id');
			if (!id) {
				return res.status(400).json({ success: false, error: 'Alert id is required' });
			}
			const alert = await this.alertBL.unsilenceAlert(id, req.user?.fullName, actorIdOf(req));
			if (!alert) {
				return res.status(404).json({ success: false, error: 'Alert not found' });
			}
			return res.json({ success: true, data: { alert } });
		} catch (error) {
			logger.error('Error unsilencing alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async markAlertRead(req: Request, res: Response) {
		try {
			const alertId = routeParam(req, 'id');
			if (!alertId) {
				return res.status(400).json({ success: false, error: 'Invalid alert ID' });
			}
			const alert = await this.alertBL.markAlertRead(alertId);
			if (!alert) {
				return res.status(404).json({ success: false, error: 'Alert not found' });
			}
			return res.json({ success: true, data: { alert } });
		} catch (error) {
			logger.error('Error marking alert as read:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	// region root cause
	// "Bring your own" root cause: an external system (authenticated with the API
	// token) pushes the analysis for an alert it ingested earlier — the ingest
	// response carries the alertId this path is addressed by. Upsert semantics: a
	// re-push replaces the content and clears any previous rating.
	async upsertRootCause(req: Request, res: Response) {
		try {
			const alertId = routeParam(req, 'alertId');
			const body = UpsertRootCauseSchema.parse(req.body);
			const rootCause = await this.rootCauseBL.upsert({
				alertId,
				source: 'api',
				content: body.content,
				feedbackUpUrl: body.feedbackUpUrl ?? null,
				feedbackDownUrl: body.feedbackDownUrl ?? null,
			});
			return res.json({ success: true, data: { rootCause } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			if (error instanceof RootCauseNotFoundError) {
				return res.status(404).json({ success: false, error: 'Alert not found' });
			}
			logger.error('Error upserting root cause:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	// On-demand read for the drawer. 200 with null when there is no analysis yet —
	// the UI always asks, so absence is a normal answer, not an error.
	async getRootCause(req: Request, res: Response) {
		try {
			const rootCause = await this.rootCauseBL.get(routeParam(req, 'alertId'));
			return res.json({ success: true, data: { rootCause } });
		} catch (error) {
			logger.error('Error getting root cause:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async rateRootCause(req: AuthenticatedRequest, res: Response) {
		try {
			// A rating is a human verdict: it needs a user identity, which the machine
			// API-token path does not carry.
			if (!req.user) {
				return res.status(401).json({ success: false, error: 'Rating requires a user session' });
			}
			const { rating, comment } = RateRootCauseSchema.parse(req.body);
			const result = await this.rootCauseBL.rate(routeParam(req, 'alertId'), rating, req.user, comment);
			return res.json({ success: true, data: result });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			if (error instanceof RootCauseNotFoundError) {
				return res.status(404).json({ success: false, error: 'No root cause for this alert' });
			}
			logger.error('Error rating root cause:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}
	// endregion

	// Firing alerts first, then resolved history; `resolved` tells the caller which.
	// The users alerts can be assigned to, as id + display name: lets a client outside the
	// UI (the MCP server) show owner names without the admin-only users list. The owner
	// facet already exposes these names, so nothing new is disclosed.
	async getAlertOwners(_req: Request, res: Response) {
		try {
			return res.json({ success: true, data: await this.alertBL.getOwners() });
		} catch (error) {
			logger.error('Error getting alert owners:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async getAlert(req: Request, res: Response) {
		try {
			const alertId = routeParam(req, 'alertId');
			if (alertId.length < 1) {
				return res.status(400).json({ success: false, error: 'Invalid alert ID' });
			}
			const lookup = await this.alertBL.findAlertById(alertId);
			if (!lookup) {
				return res.status(404).json({ success: false, error: 'Alert not found' });
			}
			return res.json({ success: true, data: lookup });
		} catch (error) {
			logger.error('Error getting alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async deleteAlert(req: AuthenticatedRequest, res: Response) {
		try {
			const alertId = routeParam(req, 'alertId');
			if (alertId.length < 1) {
				return res.status(400).json({ success: false, error: 'Invalid alert ID' });
			}
			const { comment } = ResolveAlertBodySchema.parse(req.body ?? {});
			// This endpoint is the UI's "Resolve" action — a manual resolve, recorded with
			// the acting user (unlike the integration webhooks, which resolve without one).
			// The resolver becomes the alert's owner, and an optional resolve note is stored
			// as a regular comment. Webhook senders still call this route with the API token
			// (no user) to report recovery: that is a source-reported recovery, so it fires
			// no callback.
			await this.alertBL.resolveAlert(
				alertId,
				// String() — the JWT carries the id as a number; comments store it as TEXT.
				{ id: req.user != null ? String(req.user.id) : null, name: req.user?.fullName ?? null },
				comment,
				{ fireCallback: req.user != null }
			);
			return res.json({ success: true, message: 'Alert resolved successfully' });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			if (error instanceof AutoFixResolveError) return AlertController.refuseAutoFixResolve(res, error);
			logger.error('Error resolving alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async getResolvedAlerts(req: Request, res: Response) {
		try {
			if (hasAlertQueryParams(req)) {
				const query = AlertListQueryParamsSchema.parse(req.query);
				const page = await this.alertBL.queryResolvedAlerts(query);
				return this.sendAlertsPage(req, res, page);
			}
			const snapshot = await this.alertBL.getResolvedAlertsSnapshot();
			return this.sendAlertsSnapshot(req, res, snapshot);
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error getting resolved alerts:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async unresolveAlert(req: AuthenticatedRequest, res: Response) {
		try {
			const alertId = routeParam(req, 'id');
			if (!alertId) {
				return res.status(400).json({ success: false, error: 'Alert id is required' });
			}
			const alert = await this.alertBL.unresolveAlert(alertId, req.user?.fullName, actorIdOf(req));
			if (!alert) {
				return res.status(404).json({ success: false, error: 'Resolved alert not found' });
			}
			return res.json({ success: true, data: { alert } });
		} catch (error) {
			logger.error('Error unresolving alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async deleteResolvedAlert(req: AuthenticatedRequest, res: Response) {
		try {
			const alertId = routeParam(req, 'alertId');
			if (alertId.length < 1) {
				return res.status(400).json({ success: false, error: 'Invalid alert ID' });
			}
			const deleted = await this.alertBL.deleteResolvedAlert(alertId, {
				id: req.user != null ? String(req.user.id) : null,
				name: req.user?.fullName ?? null,
			});
			if (!deleted) {
				return res.status(404).json({ success: false, error: 'Resolved alert not found' });
			}
			return res.json({ success: true, message: 'Resolved alert deleted permanently' });
		} catch (error) {
			logger.error('Error deleting resolved alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	// Aggregates for the Insights page. from/to are ISO bounds (from absent = all
	// time); tz is the requester's IANA timezone so day/hour bucketing matches what
	// the user's clock says.
	async getAlertAnalytics(req: Request, res: Response) {
		try {
			// Dashboard scoping (`filters` + `search`) uses the same JSON format and
			// semantics as the alerts list endpoints, so a dashboard means the same
			// thing here as there. The schema also rejects an inverted from/to window.
			const params = AlertAnalyticsParamsSchema.parse(req.query);
			const analytics = await this.alertBL.getAlertAnalytics({
				from: params.from ?? null,
				to: params.to ?? null,
				timeZone: params.tz,
				filters: params.filters,
				search: params.search,
				tagKey: params.tagKey,
			});
			return res.json({ success: true, data: analytics });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error computing alert analytics', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async getAlertHistory(req: Request, res: Response) {
		try {
			const alertId = routeParam(req, 'alertId');
			if (alertId.length < 1) {
				return res.status(400).json({ success: false, error: 'Invalid alert ID' });
			}
			const page = AlertHistoryParamsSchema.parse(req.query);
			const alertHistory: AlertHistory = await this.alertBL.getAlertHistory(alertId, {
				limit: page.limit ?? DEFAULT_HISTORY_PAGE,
				cursor: page.cursor,
			});
			return res.json({ success: true, data: { ...alertHistory } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error getting alert history:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async setAlertOwner(req: AuthenticatedRequest, res: Response) {
		return this.setAlertOwnerWrapper(req, res, false);
	}

	async setResolvedAlertOwner(req: AuthenticatedRequest, res: Response) {
		return this.setAlertOwnerWrapper(req, res, true);
	}

	async setAlertOwnerWrapper(req: AuthenticatedRequest, res: Response, isResolved: boolean) {
		try {
			const id = routeParam(req, 'id');
			if (!id) {
				return res.status(400).json({ success: false, error: 'Alert id is required' });
			}
			const { ownerId } = SetAlertOwnerSchema.parse(req.body);
			const alert = await this.alertBL.setAlertOwner(id, ownerId, isResolved, req.user?.fullName, actorIdOf(req));
			if (!alert) {
				return res.status(404).json({ success: false, error: 'Alert not found' });
			}
			return res.json({ success: true, data: { alert } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error setting alert owner:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	// region Alert Comments
	async getCommentsByAlertId(req: Request, res: Response) {
		try {
			const alertId = routeParam(req, 'alertId');
			if (!alertId) {
				return res.status(400).json({ success: false, error: 'Alert id is required' });
			}
			const comments = await this.alertBL.getCommentsByAlertId(alertId);
			return res.json({ success: true, data: { comments } });
		} catch (error) {
			logger.error('Error getting comments:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async createComment(req: AuthenticatedRequest, res: Response) {
		try {
			const alertId = routeParam(req, 'alertId');
			if (!alertId) {
				return res.status(400).json({ success: false, error: 'Alert id is required' });
			}
			if (!req.user) {
				return res.status(401).json({ success: false, error: 'Unauthorized' });
			}

			const { comment } = CreateCommentSchema.parse(req.body);

			const newComment = await this.alertBL.createComment(
				{
					alertId: alertId,
					userId: req.user.id,
					comment: comment,
				},
				req.user.fullName ?? null
			);

			return res.status(201).json({ success: true, data: { comment: newComment } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error creating comment:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async updateComment(req: AuthenticatedRequest, res: Response) {
		try {
			const commentId = routeParam(req, 'commentId');
			if (!commentId) {
				return res.status(400).json({ success: false, error: 'Comment id is required' });
			}
			if (!req.user) {
				return res.status(401).json({ success: false, error: 'Unauthorized' });
			}

			const { comment } = UpdateCommentSchema.parse(req.body);

			const updatedComment = await this.alertBL.updateComment(commentId, req.user.id, comment);
			if (!updatedComment) {
				return res.status(404).json({ success: false, error: 'Comment not found' });
			}

			return res.json({ success: true, data: { comment: updatedComment } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error updating comment:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async deleteComment(req: AuthenticatedRequest, res: Response) {
		try {
			const commentId = routeParam(req, 'commentId');
			if (!commentId) {
				return res.status(400).json({ success: false, error: 'Comment id is required' });
			}
			if (!req.user) {
				return res.status(401).json({ success: false, error: 'Unauthorized' });
			}

			await this.alertBL.deleteComment(commentId, req.user.id);
			return res.json({ success: true, message: 'Comment deleted successfully' });
		} catch (error) {
			logger.error('Error deleting comment:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}
	// endregion
}
