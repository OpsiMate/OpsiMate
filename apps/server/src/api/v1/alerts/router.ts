import { Router } from 'express';
import { AlertController } from './controller';
import { AlertCommentsController } from './commentsController';
import { AlertWebhookController } from './webhookController';
import { requireAdmin } from '../../../middleware/auth';

export default function createAlertRouter(
	controller: AlertController,
	webhookController: AlertWebhookController,
	commentsController: AlertCommentsController
) {
	const router = Router();

	// CRUD
	router.get('/', controller.getAlerts.bind(controller));
	router.get('/facets', controller.getAlertFacets.bind(controller));
	// Owner names for the owner ids alerts carry (what the facets already show as names)
	router.get('/owners', controller.getAlertOwners.bind(controller));
	// Whether an emergency alert is firing (the app-wide red state); polled by every client.
	router.get('/red-state', controller.getRedState.bind(controller));
	router.get('/analytics', controller.getAlertAnalytics.bind(controller));
	router.get('/groups', controller.getAlertGroupSummaries.bind(controller));

	// Bulk actions — one request over an id list or over every alert matching a query
	// (must be before /:alertId to avoid route conflicts)
	router.post('/bulk', controller.bulkAlertAction.bind(controller));

	// Org-wide daily reset (silences, comments) — admin only; before /:alertId to avoid route conflicts.
	router.get('/daily-reset', requireAdmin, controller.getDailyResetSettings.bind(controller));
	router.put('/daily-reset', requireAdmin, controller.updateDailyResetSettings.bind(controller));

	// Resolved alerts (must be before /:alertId to avoid route conflicts)
	router.get('/resolved', controller.getResolvedAlerts.bind(controller));
	router.get('/resolved/facets', controller.getResolvedAlertFacets.bind(controller));
	router.get('/resolved/groups', controller.getResolvedAlertGroupSummaries.bind(controller));
	router.delete('/resolved/:alertId', requireAdmin, controller.deleteResolvedAlert.bind(controller));
	router.patch('/resolved/:id/owner', controller.setResolvedAlertOwner.bind(controller));
	router.patch('/resolved/:id/unresolve', controller.unresolveAlert.bind(controller));

	// One alert, firing or resolved (parameterized route must come after specific routes)
	router.get('/:alertId', controller.getAlert.bind(controller));

	// Delete alert (parameterized route must come after specific routes)
	router.delete('/:alertId', controller.deleteAlert.bind(controller));

	// Silence Unsimiss an alert
	router.patch('/:id/silence', controller.silenceAlert.bind(controller));
	router.patch('/:id/unsilence', controller.unsilenceAlert.bind(controller));
	router.patch('/:id/read', controller.markAlertRead.bind(controller));

	// Set alert owner
	router.patch('/:id/owner', controller.setAlertOwner.bind(controller));

	// Alert Comments
	router.get('/:alertId/comments', commentsController.getCommentsByAlertId.bind(commentsController));
	router.post('/:alertId/comments', commentsController.createComment.bind(commentsController));
	router.patch('/comments/:commentId', commentsController.updateComment.bind(commentsController));
	router.delete('/comments/:commentId', commentsController.deleteComment.bind(commentsController));

	// Alert History
	router.get('/:alertId/history', controller.getAlertHistory.bind(controller));

	// Root cause: pushed by external systems (PUT), read on drawer-open (GET), rated
	// by operators (POST) — see AlertController's root-cause region.
	router.put('/:alertId/root-cause', controller.upsertRootCause.bind(controller));
	router.get('/:alertId/root-cause', controller.getRootCause.bind(controller));
	router.post('/:alertId/root-cause/rating', controller.rateRootCause.bind(controller));

	// Create custom alerts
	router.post('/custom/datadog', webhookController.createCustomDatadogAlert.bind(webhookController));
	router.post('/custom/grafana', webhookController.createCustomGrafanaAlert.bind(webhookController));
	router.post('/custom/gcp', webhookController.createCustomGCPAlert.bind(webhookController));
	router.post('/custom/uptimekuma', webhookController.createUptimeKumaAlert.bind(webhookController));
	router.post('/custom/zabbix', webhookController.createZabbixAlert.bind(webhookController));
	router.post('/custom', webhookController.createCustomAlert.bind(webhookController));

	return router;
}
