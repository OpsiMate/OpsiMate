import { getLoginDefaultEmailDomain } from './config/config';
import { Logger } from '@OpsiMate/shared';
import { WebhookOwnerResolver } from './bl/alerts/webhookOwnerResolver';
import Database from 'better-sqlite3';
import cors from 'cors';
import compression from 'compression';
import express from 'express';
import healthRouter from './api/health';
import { ActionController } from './api/v1/actions/controller';
import { AlertController } from './api/v1/alerts/controller';
import { AlertWebhookController } from './api/v1/alerts/webhookController';
import { RootCauseBL } from './bl/rootCause/rootCause.bl';
import { RootCauseRepository } from './dal/rootCauseRepository';
import { withSchemaLock } from './dal/db';
import { AuditController } from './api/v1/audit/controller';
import { RetentionController } from './api/v1/retention/controller';
import { CustomFieldsController } from './api/v1/custom-fields/controller';
import { DashboardController } from './api/v1/dashboards/controller';
import { IntegrationController } from './api/v1/integrations/controller';
import { PlaygroundController } from './api/v1/playground/controller';
import { SecretsController } from './api/v1/secrets/controller';
import { EnrichmentController } from './api/v1/enrichments/controller';
import { IncidentController } from './api/v1/incidents/controller';
import { MutePolicyController } from './api/v1/mute-policies/controller';
import { OncallController } from './api/v1/oncall/controller';
import { TagController } from './api/v1/tags/controller';
import { UsersController } from './api/v1/users/controller';
import createV1Router from './api/v1/v1';
import { ActionBL } from './bl/actions/action.bl';
import { AlertBL } from './bl/alerts/alert.bl';
import { AuditBL } from './bl/audit/audit.bl';
import { ServiceCustomFieldBL } from './bl/custom-fields/serviceCustomField.bl';
import { DashboardBL } from './bl/dashboards/dashboard.bl.ts';
import { IntegrationBL } from './bl/integrations/integration.bl';
import { SecretsMetadataBL } from './bl/secrets/secretsMetadata.bl';
import { EnrichmentBL } from './bl/enrichments/enrichment.bl';
import { IncidentBL, toIncidentActor } from './bl/incidents/incident.bl';
import { MutePolicyBL } from './bl/mute-policies/mutePolicy.bl';
import { OncallBL } from './bl/oncall/oncall.bl';
import { TagBL } from './bl/tags/tag.bl';
import { UserBL } from './bl/users/user.bl';
import { LdapSettingsBL } from './bl/ldap/ldapSettings.bl';
import { LdapConfigRepository } from './dal/ldapConfigRepository';
import { AuthSettingsRepository } from './dal/authSettingsRepository';
import { SessionSettingsBL } from './bl/auth/sessionSettings.bl';
import { LdapController } from './api/v1/ldap/controller';
import { apiDocsEnabled, createApiDocsRouter } from './api/openapi/serve';
import { ActionRepository } from './dal/actionRepository';
import { AlertCommentsRepository } from './dal/alertCommentsRepository.ts';
import { AlertHistoryRepository } from './dal/alertHistoryRepository';
import { AlertRepository } from './dal/alertRepository';
import { ResolvedAlertRepository } from './dal/resolvedAlertRepository';
import { RetentionRepository } from './dal/retentionRepository';
import { AuditLogRepository } from './dal/auditLogRepository';
import { DashboardRepository } from './dal/dashboardRepository.ts';
import { MailClient } from './dal/external-client/mail-client';
import { IntegrationRepository } from './dal/integrationRepository';
import { PasswordResetsRepository } from './dal/passwordResetsRepository';
import { SecretsMetadataRepository } from './dal/secretsMetadataRepository';
import { ServiceCustomFieldRepository } from './dal/serviceCustomFieldRepository';
import { EnrichmentRepository } from './dal/enrichmentRepository';
import { IncidentRepository } from './dal/incidentRepository';
import { MutePolicyRepository } from './dal/mutePolicyRepository';
import { OncallRepository } from './dal/oncallRepository';
import { TagRepository } from './dal/tagRepository';
import { UserRepository } from './dal/userRepository';
import { RetentionJob } from './jobs/retention-job';
import { RetentionBL } from './bl/retention/retention.bl';
import { PlaygroundRepository } from './dal/playgroundRepository.ts';
import { PlaygroundBL } from './bl/playground/playground.bl.ts';
import { initMetrics, metricsHandler, metricsMiddleware } from './metrics';
import { AiBL } from './bl/ai/ai.bl';
import { AiConfigRepository } from './dal/aiConfigRepository';
import { AiController } from './api/v1/ai/controller';
import { AlertCallbackRepository } from './dal/alertCallbackRepository';
import { CallbackDispatcher } from './bl/callbacks/callbackDispatcher';
import { CallbackBL } from './bl/callbacks/callback.bl';
import { CallbackController } from './api/v1/callbacks/controller';

const logger = new Logger('app');

export enum AppMode {
	SERVER = 'SERVER',
	WORKER = 'WORKER',
}

export async function createApp(db: Database.Database, mode: AppMode): Promise<express.Application | void> {
	// Repositories (needed by both SERVER and WORKER)
	const integrationRepo = new IntegrationRepository(db);
	const alertRepo = new AlertRepository(db);
	const alertCommentsRepo = new AlertCommentsRepository(db);
	const auditLogRepo = new AuditLogRepository(db);
	const secretsMetadataRepo = new SecretsMetadataRepository(db);
	const resolvedAlertRepo = new ResolvedAlertRepository(db);
	const alertHistoryRepo = new AlertHistoryRepository(db);
	const rootCauseRepo = new RootCauseRepository(db);
	const retentionRepo = new RetentionRepository(db);
	// Needed by AlertBL (to resolve owner names for history); constructed here so it is also
	// available in WORKER mode where AlertBL is used.
	const userRepo = new UserRepository(db);

	// Init tables (needed by both). Under the schema lock: the backend and the worker
	// start together and both run this (see withSchemaLock).
	await withSchemaLock(db, () =>
		Promise.all([
			integrationRepo.initIntegrationsTable(),
			resolvedAlertRepo.initResolvedAlertsTable(), // this should be prior to alertRepo.initAlertsTable
			alertRepo.initAlertsTable(),
			alertCommentsRepo.initAlertCommentsTable(),
			alertHistoryRepo.initAlertHistoryEventsTable(),
			rootCauseRepo.initRootCausesTable(),
			auditLogRepo.initAuditLogsTable(),
			secretsMetadataRepo.initSecretsMetadataTable(),
			retentionRepo.initRetentionTables(),
		])
	);

	// BL (needed by both)
	const auditBL = new AuditBL(auditLogRepo);
	const alertBL = new AlertBL(alertRepo, resolvedAlertRepo, alertCommentsRepo, alertHistoryRepo, userRepo);
	const integrationBL = new IntegrationBL(integrationRepo, alertBL);
	// Root causes live in their own table read only on drawer-open — never through the
	// alerts snapshot. Existence check spans both alert stores: an analysis may arrive
	// after the alert already resolved.
	const rootCauseBL = new RootCauseBL(
		rootCauseRepo,
		auditBL,
		async (alertId) =>
			!!(await alertRepo.getAlert(alertId)) || !!(await resolvedAlertRepo.getResolvedAlert(alertId))
	);
	// Resolve (and unresolve) keeps the root cause; a re-fire hides it until a new one is
	// pushed; permanent deletion drops it.
	alertBL.onAlertPermanentlyDeleted((alertId) => rootCauseBL.deleteForAlert(alertId));
	// Re-fired alerts: the root cause hides until a new one is pushed, and a member leaves
	// its incident (a re-fire is a new episode). Wired as one callback; incidentBL is
	// constructed below, so the second half binds lazily.
	let onIncidentMembersRefired: (alertIds: string[]) => Promise<void> = () => Promise.resolve();
	alertBL.setOnAlertsRefired(async (alertIds) => {
		// Independent: a root-cause write failure must not keep the members in their incident.
		const outcomes = await Promise.allSettled([
			rootCauseBL.hideForRefiredAlerts(alertIds),
			onIncidentMembersRefired(alertIds),
		]);
		for (const outcome of outcomes) {
			if (outcome.status === 'rejected') logger.error('Re-fire follow-up failed', outcome.reason);
		}
	});
	const retentionBL = new RetentionBL(retentionRepo);

	if (mode === AppMode.WORKER) {
		// WORKER mode: Only start background jobs.
		// Grafana alerts are now received via webhook (POST /alerts/custom/grafana) instead of
		// being polled, so the PullGrafanaAlertsJob is no longer started here.
		new RetentionJob(retentionBL).startRetentionJob();
		return;
	}

	// SERVER mode: Create Express app and API routes
	const app = express();

	// Prometheus (issue #658): request timing on everything below, gauges resolved at
	// scrape time from cheap SQL counts — never through the alerts snapshot. The gauge
	// statements are prepared further down, after every table they read exists.
	app.use(metricsMiddleware);
	app.get('/metrics', metricsHandler);

	// The alerts payload is large, repetitive JSON polled every few seconds by every
	// open client — the highest-volume traffic this server produces, and it compresses
	// roughly tenfold.
	app.use(compression());
	// The alerts routes accept large bodies — a bulk action over an explicit selection
	// carries thousands of ids, and webhook batches (Grafana) grow with the sender's
	// group size. Scoped to that router so the pre-auth surface (login, register,
	// playground) keeps the default 100kb limit; express.json skips a body it already
	// parsed, so the fallback below doesn't double-parse alerts requests.
	app.use('/api/v1/alerts', express.json({ limit: '2mb' }));
	app.use(express.json());

	// Express 5 leaves req.body undefined when a request carries no body, where Express 4
	// left an empty object. Controllers validate req.body directly, so keep the old shape
	// and let the schemas decide whether an empty payload is acceptable.
	app.use((req, _res, next) => {
		if (req.body === undefined) req.body = {};
		next();
	});

	app.use(
		cors({
			origin: (origin, callback) => {
				// allow requests with no origin (like curl or mobile apps)
				if (!origin) return callback(null, true);
				return callback(null, origin);
			},
			credentials: true,
			methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
			allowedHeaders: ['Content-Type', 'Authorization'],
		})
	);

	// Additional repositories (only needed for SERVER)
	const dashboardRepository = new DashboardRepository(db);
	const tagRepo = new TagRepository(db);
	const serviceCustomFieldRepo = new ServiceCustomFieldRepository(db);
	const passwordResetsRepo = new PasswordResetsRepository(db);
	const playgroundRepo = new PlaygroundRepository(db);
	const mutePolicyRepo = new MutePolicyRepository(db);
	const incidentRepo = new IncidentRepository(db);
	const oncallRepo = new OncallRepository(db);
	const enrichmentRepo = new EnrichmentRepository(db);
	const actionRepo = new ActionRepository(db);
	const aiConfigRepo = new AiConfigRepository(db);
	const ldapConfigRepo = new LdapConfigRepository(db);
	const authSettingsRepo = new AuthSettingsRepository(db);
	const alertCallbackRepo = new AlertCallbackRepository(db);

	// Initialize Mail Service
	const mailClient = new MailClient();
	await mailClient.initialize();

	// Init additional tables (only for SERVER). Under the lock as well: a second backend
	// (dev server next to a container, a rolling update) prepares the same database.
	await withSchemaLock(db, () =>
		Promise.all([
			dashboardRepository.initDashboardTable(),
			tagRepo.initTagsTables(),
			userRepo.initUsersTable(),
			serviceCustomFieldRepo.initServiceCustomFieldTable(),
			passwordResetsRepo.initPasswordResetsTable(),
			playgroundRepo.initPlaygroundTable(),
			mutePolicyRepo.initMutePoliciesTable(),
			incidentRepo.initIncidentsTables(),
			oncallRepo.initOncallTables(),
			enrichmentRepo.initEnrichmentsTable(),
			actionRepo.initActionsTable(),
			aiConfigRepo.initAiConfigTable(),
			ldapConfigRepo.initLdapConfigTable(),
			authSettingsRepo.initAuthSettingsTable(),
			alertCallbackRepo.initAlertCallbacksTable(),
		])
	);

	// Every table the metric gauges count now exists.
	initMetrics(db);

	// BL
	const userBL = new UserBL(userRepo, mailClient, passwordResetsRepo, auditBL, getLoginDefaultEmailDomain());
	// A webhook's `owner` becomes an assignment: local users, and directory users through
	// whatever LDAP setup is active (none → local users only).
	const webhookOwnerResolver = new WebhookOwnerResolver(userBL, getLoginDefaultEmailDomain);
	alertBL.setWebhookOwnerResolver(webhookOwnerResolver);
	// Directory login: config.yml `ldap:` / LDAP_* env when present, otherwise the
	// settings saved on the Settings page. Local accounts keep signing in locally either way.
	const ldapSettingsBL = new LdapSettingsBL(ldapConfigRepo, userBL, auditBL);
	await ldapSettingsBL.init();
	// How long a login lasts: config.yml / AUTH_SESSION_TTL when set, else the Settings page.
	const sessionSettingsBL = new SessionSettingsBL(authSettingsRepo, auditBL);
	const secretMetadataBL = new SecretsMetadataBL(secretsMetadataRepo, auditBL);
	const serviceCustomFieldBL = new ServiceCustomFieldBL(serviceCustomFieldRepo);
	const tagBL = new TagBL(tagRepo);
	const dashboardBL = new DashboardBL(dashboardRepository, auditBL, tagBL);
	const playgroundBL = new PlaygroundBL(playgroundRepo, mailClient);
	const mutePolicyBL = new MutePolicyBL(mutePolicyRepo, auditBL);
	const oncallBL = new OncallBL(oncallRepo);
	alertBL.setMutePolicyBL(mutePolicyBL);
	const enrichmentBL = new EnrichmentBL(enrichmentRepo, auditBL);
	alertBL.setEnrichmentBL(enrichmentBL);
	// The active list is built on a worker thread so a rebuild never blocks requests.
	// Needs a database file (the worker opens its own connection); ALERTS_SNAPSHOT_WORKER=0
	// keeps it on this thread.
	if (!db.memory && process.env.ALERTS_SNAPSHOT_WORKER !== '0') {
		alertBL.useSnapshotWorker(db.name);
	}
	// Rule edits change what the cached alerts snapshot would serve.
	mutePolicyBL.setOnRulesChanged(() => alertBL.invalidateSnapshots());
	enrichmentBL.setOnRulesChanged(() => alertBL.invalidateSnapshots());
	// User renames/creates/deletes change owner names in columns, sort and facets.
	userBL.setOnUsersChanged(() => {
		alertBL.invalidateOwners();
		webhookOwnerResolver.clear();
	});
	// LDAP switched on/off or repointed: an owner nobody could find may be findable now.
	userBL.setOnDirectoryChanged(() => webhookOwnerResolver.clear());
	// Outbound callbacks for user-made alert changes. Fired by AlertBL / ActionBL after a
	// change is committed, delivered off the request path (see CallbackDispatcher).
	const callbackDispatcher = new CallbackDispatcher(alertCallbackRepo);
	await callbackDispatcher.reload();
	alertBL.setCallbackDispatcher(callbackDispatcher);
	const callbackBL = new CallbackBL(alertCallbackRepo, auditBL, callbackDispatcher);
	const actionBL = new ActionBL(actionRepo, auditBL, alertHistoryRepo, {
		dispatcher: callbackDispatcher,
		// An action can run against an alert in either table.
		lookupAlert: async (alertId) =>
			(await alertRepo.getAlert(alertId)) ?? (await resolvedAlertRepo.getResolvedAlert(alertId)) ?? null,
	});
	const incidentBL = new IncidentBL(incidentRepo, alertHistoryRepo, {
		invalidateSnapshots: () => alertBL.invalidateMemberships(),
		claimUnowned: (alertIds, actor) => alertBL.claimUnownedAlerts(alertIds, actor),
	});
	alertBL.setIncidentRepo(incidentRepo);
	// Permanent deletion (delete-forever) must not leave dangling incident memberships.
	alertBL.onAlertPermanentlyDeleted((alertId) => incidentBL.handleAlertsDeleted([alertId]));
	onIncidentMembersRefired = async (alertIds) => {
		await incidentBL.handleAlertsRefired(alertIds);
	};
	// Removing an alert's owner takes it out of its incident (see IncidentBL).
	alertBL.onAlertUnassigned((alertId, actor) =>
		incidentBL.handleAlertUnassigned(alertId, toIncidentActor(actor.id, actor.name))
	);
	const aiBL = new AiBL(aiConfigRepo, auditBL, () => alertBL.getAlertFacets({}));

	// Controllers (only for SERVER)
	const dashboardController = new DashboardController(dashboardBL);
	const tagController = new TagController(tagRepo);
	const integrationController = new IntegrationController(integrationBL);
	const alertController = new AlertController(alertBL, rootCauseBL);
	const alertWebhookController = new AlertWebhookController(alertBL);
	const usersController = new UsersController(userBL, sessionSettingsBL);
	const auditController = new AuditController(auditBL);
	const secretController = new SecretsController(secretMetadataBL);
	const customFieldsController = new CustomFieldsController(serviceCustomFieldBL);
	const playgroundController = new PlaygroundController(playgroundBL);
	const mutePolicyController = new MutePolicyController(mutePolicyBL);
	const oncallController = new OncallController(oncallBL);
	const enrichmentController = new EnrichmentController(enrichmentBL);
	const actionController = new ActionController(actionBL);
	const retentionController = new RetentionController(retentionBL);
	const incidentController = new IncidentController(incidentBL);
	const aiController = new AiController(aiBL);
	const callbackController = new CallbackController(callbackBL);

	// Routes (only for SERVER)
	app.use('/', healthRouter);
	// API reference: /api/docs (Swagger UI) and /api/openapi.json.
	if (apiDocsEnabled()) app.use(createApiDocsRouter(process.env.APP_VERSION?.trim() || 'dev'));
	app.use(
		'/api/v1',
		createV1Router(
			dashboardController,
			tagController,
			integrationController,
			alertController,
			alertWebhookController,
			usersController,
			auditController,
			secretController,
			customFieldsController,
			playgroundController,
			mutePolicyController,
			enrichmentController,
			actionController,
			retentionController,
			oncallController,
			incidentController,
			aiController,
			new LdapController(ldapSettingsBL),
			callbackController
		)
	);

	return app;
}
