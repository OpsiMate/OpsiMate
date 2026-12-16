import { Router } from 'express';
import { authenticateJWT } from '../../middleware/auth';
import { ActionController } from './actions/controller';
import createActionRouter from './actions/router';
import { AlertController } from './alerts/controller';
import { AlertCommentsController } from './alerts/commentsController';
import { AlertWebhookController } from './alerts/webhookController';
import alertRouter from './alerts/router';
import { AuditController } from './audit/controller';
import createAuditRouter from './audit/router';
import { CustomFieldsController } from './custom-fields/controller';
import createCustomFieldsRouter from './custom-fields/router';
import { DashboardController } from './dashboards/controller';
import dashboardRouter from './dashboards/router';
import { IntegrationController } from './integrations/controller';
import integrationRouter from './integrations/router';
import { PlaygroundController } from './playground/controller';
import playgroundRouter from './playground/router';
import { SecretsController } from './secrets/controller';
import createSecretsRouter from './secrets/router';
import { EnrichmentController } from './enrichments/controller';
import createEnrichmentRouter from './enrichments/router';
import { IncidentController } from './incidents/controller';
import createIncidentRouter from './incidents/router';
import { MutePolicyController } from './mute-policies/controller';
import createMutePolicyRouter from './mute-policies/router';
import { OncallController } from './oncall/controller';
import createOncallRouter from './oncall/router';
import { TagController } from './tags/controller';
import tagRouter from './tags/router';
import { UsersController } from './users/controller';
import usersRouter from './users/router';
import { RetentionController } from './retention/controller';
import createRetentionRouter from './retention/router';
import { AiController } from './ai/controller';
import createAiRouter from './ai/router';
import { LdapController } from './ldap/controller';
import createLdapRouter from './ldap/router';
import { CallbackController } from './callbacks/controller';
import createCallbackRouter from './callbacks/router';

export default function createV1Router(
	dashboardController: DashboardController,
	tagController: TagController,
	integrationController: IntegrationController,
	alertController: AlertController,
	alertWebhookController: AlertWebhookController,
	alertCommentsController: AlertCommentsController,
	usersController: UsersController,
	auditController: AuditController, // optional for backward compatibility
	secretsController: SecretsController,
	customFieldsController: CustomFieldsController,
	playgroundController: PlaygroundController,
	mutePolicyController: MutePolicyController,
	enrichmentController: EnrichmentController,
	actionController: ActionController,
	retentionController: RetentionController,
	oncallController: OncallController,
	incidentController: IncidentController,
	aiController: AiController,
	ldapController: LdapController,
	callbackController: CallbackController
) {
	const router = Router();

	// Public endpoints
	router.post('/users/register', usersController.registerHandler);
	router.post('/users/login', usersController.loginHandler);
	router.get('/users/exists', usersController.usersExistHandler);
	router.post('/users/forgot-password', usersController.forgotPasswordHandler);
	router.post('/users/validate-reset-password-token', usersController.validateResetPasswordTokenHandler);
	router.post('/users/reset-password', usersController.resetPasswordHandler);

	// Playground endpoints (public)
	router.use('/playground', playgroundRouter(playgroundController));

	// JWT-protected endpoints
	router.use(authenticateJWT);
	router.use('/dashboards', dashboardRouter(dashboardController));
	router.use('/tags', tagRouter(tagController));
	router.use('/integrations', integrationRouter(integrationController));
	router.use('/alerts', alertRouter(alertController, alertWebhookController, alertCommentsController));
	router.use('/secrets', createSecretsRouter(secretsController));
	router.use('/custom-fields', createCustomFieldsRouter(customFieldsController));
	router.use('/mute-policies', createMutePolicyRouter(mutePolicyController));
	router.use('/incidents', createIncidentRouter(incidentController));
	router.use('/oncall', createOncallRouter(oncallController));
	router.use('/enrichments', createEnrichmentRouter(enrichmentController));
	router.use('/actions', createActionRouter(actionController));
	// All other /users endpoints (except /register and /login) are protected
	router.use('/users', usersRouter(usersController));
	router.use('/audit', createAuditRouter(auditController));
	router.use('/retention', createRetentionRouter(retentionController));
	router.use('/ai', createAiRouter(aiController));
	router.use('/ldap', createLdapRouter(ldapController));
	router.use('/callbacks', createCallbackRouter(callbackController));

	return router;
}
