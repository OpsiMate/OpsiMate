import { createHash, randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import {
	AlertHistory,
	AlertLink,
	AlertStatus,
	CreateCommentSchema,
	Logger,
	UpdateCommentSchema,
	UpdateSilenceResetSettingsSchema,
	UpsertRootCauseSchema,
	RateRootCauseSchema,
} from '@OpsiMate/shared';
import { AlertBL, AutoFixResolveError, IncomingAlert, WebhookOwnerOutcome } from '../../../bl/alerts/alert.bl';
import {
	ALERT_QUERY_PARAM_KEYS,
	AlertAnalyticsParamsSchema,
	AlertBulkActionSchema,
	AlertFacetsParamsSchema,
	AlertHistoryParamsSchema,
	DEFAULT_HISTORY_PAGE,
	AlertGroupsParamsSchema,
	AlertListQueryParamsSchema,
	DatadogAlertWebhookSchema,
	GcpAlertWebhookSchema,
	GrafanaWebhookSchema,
	HttpAlertWebhookFields,
	HttpAlertWebhookHeadSchema,
	HttpAlertWebhookTimesSchema,
	HttpAlertWebhookSchema,
	isResolvedWebhookStatus,
	SetAlertOwnerSchema,
	ResolveAlertBodySchema,
	SilenceAlertBodySchema,
	UptimeKumaWebhookPayloadSchema,
	ZabbixWebhookPayloadSchema,
} from './models';
import { isZodError } from '../../../utils/isZodError.ts';
import { routeParam } from '../../../utils/routeParams.ts';
import { RootCauseBL, RootCauseNotFoundError } from '../../../bl/rootCause/rootCause.bl.ts';
import { ifNoneMatchSatisfied } from '../../../utils/etag';
import { AuthenticatedRequest } from '../../../middleware/auth.ts';
import { MS_PER_SECOND } from '../../../utils/time.ts';

const logger: Logger = new Logger('api/v1/alerts/controller');

// String() — the JWT carries the id as a number; comments and callbacks carry it as text.
const actorIdOf = (req: AuthenticatedRequest): string | null => (req.user != null ? String(req.user.id) : null);

const hasAlertQueryParams = (req: Request): boolean =>
	ALERT_QUERY_PARAM_KEYS.some((key) => req.query[key] !== undefined);

interface UptimeKumaNotice {
	kind: 'certificate' | 'domain' | 'notice';
	id: string;
	alertName: string;
	summary: string;
	alertUrl: string;
	tags: Record<string, string>;
}

// Uptime Kuma's Test button sends `${notification.name} Testing` (server.js, the
// testNotification handler). Anything else arriving without a monitor is a notice the
// monitor loop sent by message only: a certificate expiry
// ("[name][url] <type> certificate <CN> will expire in N days") or a domain expiry
// ("Domain name <domain> will expire in N days"). Such notices have no "up" heartbeat
// to resolve them, so they get a stable id per subject (not per message) and are
// updated in place as the day count shrinks.
const UPTIME_KUMA_TEST_MESSAGE = /(^|\s)Testing$/;
const UPTIME_KUMA_CERT_NOTICE = /^\[(.+?)\]\[(.+?)\] (.+?) certificate (.+?) will expire in (\d+) days?$/;
const UPTIME_KUMA_DOMAIN_NOTICE = /^Domain name (.+?) will expire in (\d+) days?$/;

const noticeId = (subject: string): string => createHash('sha1').update(subject).digest('hex').slice(0, 12);

export function parseUptimeKumaNotice(msg: string): UptimeKumaNotice | null {
	const message = msg.trim();
	if (message === '' || UPTIME_KUMA_TEST_MESSAGE.test(message)) {
		return null;
	}
	const cert = UPTIME_KUMA_CERT_NOTICE.exec(message);
	if (cert) {
		const [, monitorName, url, certType, certCN, days] = cert;
		return {
			kind: 'certificate',
			id: `UPTIMEKUMA_CERT_${noticeId(url)}`,
			alertName: `${monitorName}: TLS certificate expires in ${days} days`,
			summary: message,
			alertUrl: url,
			tags: { notice: 'certificate', monitor: monitorName, certificate: certCN, certificate_type: certType },
		};
	}
	const domain = UPTIME_KUMA_DOMAIN_NOTICE.exec(message);
	if (domain) {
		const [, name, days] = domain;
		return {
			kind: 'domain',
			id: `UPTIMEKUMA_DOMAIN_${noticeId(name)}`,
			alertName: `Domain ${name} expires in ${days} days`,
			summary: message,
			alertUrl: '',
			tags: { notice: 'domain', domain: name },
		};
	}
	return {
		kind: 'notice',
		id: `UPTIMEKUMA_NOTICE_${noticeId(message)}`,
		alertName: message.length > 120 ? `${message.slice(0, 117)}...` : message,
		summary: message,
		alertUrl: '',
		tags: { notice: 'other' },
	};
}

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

	async getSilenceResetSettings(_req: AuthenticatedRequest, res: Response) {
		try {
			const settings = await this.alertBL.getSilenceResetSettings();
			return res.json({ success: true, data: settings });
		} catch (error) {
			logger.error('Error getting silence reset settings:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async updateSilenceResetSettings(req: AuthenticatedRequest, res: Response) {
		try {
			const updates = UpdateSilenceResetSettingsSchema.parse(req.body ?? {});
			const settings = await this.alertBL.updateSilenceResetSettings(updates);
			return res.json({ success: true, data: settings });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error updating silence reset settings:', error);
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

	async createUptimeKumaAlert(req: Request, res: Response) {
		try {
			// Uptime Kuma's "Test" button calls Notification.send(notification, msg) with
			// monitorJSON/heartbeatJSON left at their null defaults (server.js, the
			// testNotification handler), so the webhook body is { heartbeat: null,
			// monitor: null, msg } — keys PRESENT, values null. An empty body is accepted as
			// the same thing for hand-sent probes. Only that shape bypasses validation: a
			// payload with one real field and the other missing/null is a malformed alert
			// and must fall through to the strict parse (400), not become a phantom
			// "Test Alert".
			//
			// Certificate-expiry and domain-expiry notices use the same call with the same
			// null defaults (model/monitor.js sendCertNotificationByTargetDays,
			// model/domain_expiry.js sendDomainNotificationByTargetDays); only `msg`
			// distinguishes them from the Test button, so a message that is not the
			// "<notification name> Testing" string becomes a firing notice alert instead.
			const raw: unknown = req.body;
			const field = (key: 'heartbeat' | 'monitor' | 'msg'): unknown =>
				typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>)[key] : undefined;
			const isBodyWithoutMonitor = field('heartbeat') == null && field('monitor') == null;
			if (isBodyWithoutMonitor) {
				const msg = field('msg');
				const notice = parseUptimeKumaNotice(typeof msg === 'string' ? msg : '');
				if (!notice) {
					logger.info('UptimeKuma Test Alert Created');
					await this.alertBL.insertOrUpdateAlert({
						id: randomUUID(),
						type: 'UptimeKuma',
						status: AlertStatus.FIRING,
						tags: {},
						startsAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						alertUrl: '',
						alertName: 'Test Alert',
						summary: 'Test Alert by UptimeKuma was created successfully',
						runbookUrl: undefined,
					});

					return res.status(200).json({ success: true, data: null });
				}

				logger.info(`Received Uptime Kuma ${notice.kind} notice: ${notice.summary}`);
				const now = new Date().toISOString();
				const { owner } = await this.alertBL.insertOrUpdateAlert({
					id: notice.id,
					type: 'UptimeKuma',
					status: AlertStatus.FIRING,
					tags: notice.tags,
					startsAt: now,
					updatedAt: now,
					alertUrl: notice.alertUrl,
					alertName: notice.alertName,
					summary: notice.summary,
					runbookUrl: undefined,
				});

				return res.status(200).json({
					success: true,
					data: { alertId: notice.id, updated: true, ...(owner ? { owner } : {}) },
				});
			}

			const payload = UptimeKumaWebhookPayloadSchema.parse(req.body);

			const { heartbeat, monitor } = payload;
			const monitorId = `UPTIMEKUMA_${String(monitor.id)}`;
			const kumaStatus = heartbeat.status;

			logger.info(`Received Uptime Kuma alert: ${JSON.stringify(payload)}`);

			if (kumaStatus === 1) {
				await this.alertBL.resolveAlert(monitorId);

				return res.status(200).json({
					success: true,
					data: { alertId: monitorId, resolved: true },
				});
			}

			// Status 0 or 2 = DOWN/PENDING → active alert
			const startsAt = new Date(heartbeat.time).toISOString();
			const updatedAt = new Date().toISOString();

			const tags: Record<string, string> = {};
			for (const tag of monitor.tags) {
				tags[tag.name] = tag.value || 'unknown';
			}

			const { owner } = await this.alertBL.insertOrUpdateAlert({
				id: monitorId,
				type: 'UptimeKuma',
				status: AlertStatus.FIRING,
				tags: tags,
				startsAt,
				updatedAt,
				alertUrl: '',
				alertName: monitor.pathName || monitor.name || 'UNKNOWN',
				summary: heartbeat.msg || payload.msg || 'No summary provided.',
				runbookUrl: undefined,
			});

			return res.status(200).json({
				success: true,
				data: { alertId: monitorId, updated: true, ...(owner ? { owner } : {}) },
			});
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error while handling Uptime Kuma alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async createZabbixAlert(req: Request, res: Response) {
		try {
			const payload = ZabbixWebhookPayloadSchema.parse(req.body);

			logger.info(`Received Zabbix alert: ${JSON.stringify(payload)}`);

			// Handle test alert (no event_id)
			if (!payload.event_id && !payload.trigger_id) {
				logger.info('Zabbix Test Alert Created');
				await this.alertBL.insertOrUpdateAlert({
					id: randomUUID(),
					type: 'Zabbix',
					status: AlertStatus.FIRING,
					tags: {},
					startsAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
					alertUrl: '',
					alertName: 'Test Alert',
					summary: 'Test Alert from Zabbix was created successfully',
					runbookUrl: undefined,
				});
				return res.status(200).json({ success: true, data: null });
			}

			const alertId = `ZABBIX_${payload.event_id || payload.trigger_id}`;

			// Check if this is a recovery/resolved event
			// event_value: "0" = resolved, "1" = problem
			// trigger_status: "OK" = resolved, "PROBLEM" = active
			// Note: Unexpanded Zabbix macros like {EVENT.RECOVERY.DATE} should not be treated as valid values
			const hasValidRecoveryDate =
				payload.event_recovery_date &&
				!payload.event_recovery_date.startsWith('{') &&
				payload.event_recovery_date.trim() !== '';
			const hasValidRecoveryTime =
				payload.event_recovery_time &&
				!payload.event_recovery_time.startsWith('{') &&
				payload.event_recovery_time.trim() !== '';

			const isResolved =
				payload.event_value === '0' ||
				payload.trigger_status?.toUpperCase() === 'OK' ||
				(hasValidRecoveryDate && hasValidRecoveryTime);

			if (isResolved) {
				await this.alertBL.resolveAlert(alertId);
				return res.status(200).json({
					success: true,
					data: { alertId, resolved: true },
				});
			}

			// Parse event date/time
			let startsAt = new Date().toISOString();
			if (payload.event_date && payload.event_time) {
				try {
					startsAt = new Date(`${payload.event_date} ${payload.event_time}`).toISOString();
				} catch {
					startsAt = new Date().toISOString();
				}
			}

			// Parse tags from event_tags (format: "tag1:value1,tag2:value2")
			const tags: Record<string, string> = {};
			if (payload.event_tags) {
				payload.event_tags.split(',').forEach((tag) => {
					const [key, value] = tag.split(':').map((s) => s.trim());
					if (key) {
						tags[key] = value || 'true';
					}
				});
			}

			// Add severity as a tag
			if (payload.trigger_severity) {
				tags['severity'] = payload.trigger_severity;
			}

			// Add host info as tags
			if (payload.host_name) {
				tags['host'] = payload.host_name;
			}
			if (payload.host_ip) {
				tags['host_ip'] = payload.host_ip;
			}

			const alertName = payload.trigger_name || payload.event_name || 'Unknown Zabbix Alert';
			const summary =
				payload.alert_message ||
				`${payload.trigger_name || ''} on ${payload.host_name || 'unknown host'}${payload.item_value ? ` - Value: ${payload.item_value}` : ''}`;

			// Build alert URL from Zabbix
			// Priority: trigger_url (from {TRIGGER.URL} macro) > constructed URL from zabbix_url + event_id
			let alertUrl = '';
			if (payload.trigger_url && !payload.trigger_url.startsWith('{')) {
				alertUrl = payload.trigger_url;
			} else if (payload.zabbix_url && payload.event_id) {
				// Construct URL to the problem in Zabbix
				const baseUrl = payload.zabbix_url.replace(/\/$/, ''); // Remove trailing slash
				alertUrl = `${baseUrl}/tr_events.php?triggerid=${payload.trigger_id}&eventid=${payload.event_id}`;
			}

			const { owner } = await this.alertBL.insertOrUpdateAlert({
				id: alertId,
				type: 'Zabbix',
				status: AlertStatus.FIRING,
				tags,
				startsAt,
				updatedAt: new Date().toISOString(),
				alertUrl,
				alertName,
				summary,
				runbookUrl: undefined,
			});

			return res.status(200).json({
				success: true,
				data: { alertId, updated: true, ...(owner ? { owner } : {}) },
			});
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error while handling Zabbix alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async createCustomGCPAlert(req: Request, res: Response) {
		try {
			// Specific message for the most common misconfiguration, before strict parsing.
			// req.body is `any` on Express's Request — narrow through unknown so the check
			// is typed (the server lints with --max-warnings=0).
			const raw: unknown = req.body;
			const hasIncident = typeof raw === 'object' && raw !== null && 'incident' in raw && raw.incident != null;
			if (!hasIncident) {
				return res.status(400).json({ success: false, error: 'Missing incident in payload' });
			}
			const payload = GcpAlertWebhookSchema.parse(raw);
			const incident = payload.incident;

			logger.info(`got gcp alert: ${JSON.stringify(payload)}`);

			let owner: WebhookOwnerOutcome | undefined;
			if (incident.state.toLowerCase() === 'closed') {
				await this.alertBL.resolveAlert(incident.incident_id);
			} else {
				({ owner } = await this.alertBL.insertOrUpdateAlert({
					id: incident.incident_id,
					type: 'GCP',
					status: AlertStatus.FIRING,
					tags: incident.policy_user_labels || {},
					startsAt: this.normalizeGCPDate(incident.started_at),
					updatedAt: new Date().toISOString(),
					alertUrl: incident.url,
					alertName: incident.policy_name || 'UNKNOWN',
					summary: incident.summary || 'No summary provided for this alert.',
					runbookUrl: incident.documentation?.content,
					links: AlertController.buildLinks([
						{ label: 'View incident', icon: 'gcp', url: incident.url },
						// documentation.content is free-form text; only URL-shaped content
						// ever produced a working runbook button.
						{ label: 'Documentation', icon: '', url: incident.documentation?.content },
					]),
				}));
			}
			return res
				.status(200)
				.json({ success: true, data: { alertId: incident.incident_id, ...(owner ? { owner } : {}) } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error creating gcp alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async createCustomDatadogAlert(req: Request, res: Response) {
		try {
			const payload = DatadogAlertWebhookSchema.parse(req.body);

			const alertId = payload.id;

			// Determine whether this is a recovery / resolved transition
			const transition = payload.alert_transition?.toLowerCase() ?? '';
			const isRecovered = transition.includes('recovered');

			logger.info(`got datadog alert: ${JSON.stringify(payload)}`);

			if (isRecovered) {
				await this.alertBL.resolveAlert(alertId);
				return res.status(200).json({ success: true, data: { alertId } });
			}

			const now = new Date().toISOString();

			const startsAtSource = payload.date ?? payload.last_updated ?? now;
			const updatedAtSource = payload.last_updated ?? payload.date ?? now;

			const tags = Object.fromEntries(
				payload.tags
					?.split(',')
					.map((tag) => tag.split(':'))
					.filter((pair): pair is [string, string] => pair.length === 2) ?? []
			);

			const { owner } = await this.alertBL.insertOrUpdateAlert({
				id: alertId,
				type: 'Datadog',
				status: AlertStatus.FIRING,
				// Datadog monitor priority (P1–P5); the ingestion funnel normalizes it
				// (P1 → critical, …) unless an explicit severity tag is present.
				severity: tags['severity'] ?? payload.priority,
				tags,
				startsAt: AlertController.toDatadogIsoOrNow(startsAtSource),
				updatedAt: AlertController.toDatadogIsoOrNow(updatedAtSource),
				alertUrl: payload.link ?? '',
				alertName: payload.title || 'UNKNOWN',
				summary: payload.message,
				runbookUrl: undefined,
				links: AlertController.buildLinks([{ label: 'View in Datadog', icon: 'datadog', url: payload.link }]),
			});

			return res.status(200).json({ success: true, data: { alertId, ...(owner ? { owner } : {}) } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error creating datadog alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	// Grafana labels that are internal/system metadata and should not become alert tags.
	private static GRAFANA_LABELS_TO_IGNORE = new Set([
		'__alert_rule_uid__',
		'__grafana_autogenerated__',
		'__grafana_receiver__',
		'alertname',
		'datasource_uid',
		'grafana_folder',
		'ref_id',
		'rulename',
	]);

	// Stable, collision-resistant id derived from an alert's full label set. Used only as a
	// fallback when Grafana omits the fingerprint, so distinct instances of the same rule (which
	// share alertname/rulename but differ in their labels) never collapse onto one alert record.
	// Builds an alert's links collection from candidate entries: drops empty and
	// non-http(s) urls, dedupes by url (integrations often repeat the same URL across
	// payload fields), and returns undefined when nothing survives so the client's
	// legacy alertUrl/runbookUrl fold-in still applies.
	private static buildLinks(
		candidates: Array<{ label: string; icon: string; url?: string | null }>
	): AlertLink[] | undefined {
		const seen = new Set<string>();
		const links: AlertLink[] = [];
		for (const { label, icon, url } of candidates) {
			if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
			seen.add(url);
			links.push({ label, icon, url });
		}
		return links.length ? links : undefined;
	}

	private static idFromLabels(labels: Record<string, string>): string {
		const normalized = Object.keys(labels)
			.sort()
			.map((k) => `${k}=${labels[k]}`)
			.join('\n');
		return `grafana-${createHash('sha1').update(normalized).digest('hex').slice(0, 16)}`;
	}

	// Parses a timestamp to ISO, falling back to "now" when it is missing or unparseable, so a
	// malformed startsAt from Grafana can't throw and drop the whole batch.
	// A custom-webhook payload as the alert it describes. startsAt is the caller's: the
	// firing path defaults it to now, the resolve-only path keeps it absent ('') so the
	// episode collapses onto the resolve moment.
	private static customToIncoming(alert: HttpAlertWebhookFields, startsAt: string): IncomingAlert {
		return {
			id: alert.id,
			type: 'Custom',
			status: AlertStatus.FIRING,
			severity: alert.severity,
			team: alert.team,
			// The fix field rides on the fix tag (the client's first-class Fix column
			// reads it from there); an explicit tag wins over the convenience field.
			tags: alert.fix && !('fix' in alert.tags) ? { ...alert.tags, fix: alert.fix } : alert.tags,
			startsAt,
			updatedAt: alert.updatedAt || new Date().toISOString(),
			alertUrl: alert.alertUrl || '',
			alertName: alert.alertName,
			summary: alert.summary,
			runbookUrl: alert.runbookUrl,
			links: alert.links,
			owner: alert.owner,
		};
	}

	private static toIsoOrNow(value?: string): string {
		if (!value) return new Date().toISOString();
		const parsed = new Date(value);
		return isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
	}

	// Datadog normally sends epoch milliseconds as strings, but custom templates can emit
	// ISO timestamps too. Preserve Number()'s accepted numeric forms (including decimals),
	// then delegate ISO and invalid values to Grafana's established fallback parser.
	private static toDatadogIsoOrNow(value?: string): string {
		if (value?.trim() === '') return AlertController.toIsoOrNow(undefined);

		const epochMs = Number(value);
		if (value !== undefined && Number.isFinite(epochMs)) {
			const parsed = new Date(epochMs);
			if (!isNaN(parsed.getTime())) return parsed.toISOString();
		}
		return AlertController.toIsoOrNow(value);
	}

	// Receives alerts pushed by a Grafana "Webhook" contact point. Replaces the old polling job:
	// Grafana now POSTs firing/resolved transitions here. Each alert in the batch is upserted
	// (firing) or resolved (resolved), keyed by Grafana's per-alert fingerprint.
	async createCustomGrafanaAlert(req: Request, res: Response) {
		try {
			const payload = GrafanaWebhookSchema.parse(req.body);
			const alerts = payload.alerts ?? [];
			logger.info(`Got grafana webhook with ${alerts.length} alert(s)`);

			const processedIds: string[] = [];
			// Per alert, what became of an `owner` label, when one was sent.
			const owners: Record<string, string> = {};

			for (const alert of alerts) {
				const labels = alert.labels || {};
				// Grafana's fingerprint uniquely identifies an alert instance. When it is absent
				// (rare), derive a per-instance id from the full label set rather than the rule
				// name, so different instances of the same rule never collapse onto one record.
				const alertId =
					alert.fingerprint || (Object.keys(labels).length > 0 ? AlertController.idFromLabels(labels) : '');
				if (!alertId) {
					logger.warn('Skipping grafana alert without fingerprint or labels');
					continue;
				}

				const tags = Object.fromEntries(
					Object.entries(labels).filter(([key]) => !AlertController.GRAFANA_LABELS_TO_IGNORE.has(key))
				);

				// Grafana sends up to three distinct URLs; the legacy alertUrl kept only the
				// first non-empty one. The links collection surfaces them all (deduped —
				// Grafana often repeats the same URL across fields).
				const links = AlertController.buildLinks([
					{ label: 'View in Grafana', icon: 'grafana', url: alert.generatorURL },
					{ label: 'Dashboard', icon: 'grafana', url: alert.dashboardURL },
					{ label: 'Panel', icon: 'grafana', url: alert.panelURL },
					{ label: 'Runbook', icon: '', url: alert.annotations?.runbook_url },
				]);

				const incoming: IncomingAlert = {
					id: alertId,
					type: 'Grafana',
					status: AlertStatus.FIRING,
					tags,
					startsAt: AlertController.toIsoOrNow(alert.startsAt),
					updatedAt: new Date().toISOString(),
					alertUrl: alert.generatorURL || alert.dashboardURL || alert.panelURL || '',
					alertName: labels.rulename || labels.alertname || alert.annotations?.summary || 'Grafana alert',
					summary: alert.annotations?.summary || alert.annotations?.description || '',
					runbookUrl: alert.annotations?.runbook_url || '',
					links,
				};

				// Grafana always sends the full alert, so a resolve with nothing firing here
				// is recorded as the episode it describes (see AlertBL.resolveFromSource).
				if (alert.status?.toLowerCase() === 'resolved') {
					const startsAt = alert.startsAt ? AlertController.toIsoOrNow(alert.startsAt) : '';
					await this.alertBL.resolveFromSource(alertId, {
						alert: { ...incoming, startsAt },
						endsAt: alert.endsAt,
					});
					processedIds.push(alertId);
					continue;
				}

				const { owner } = await this.alertBL.insertOrUpdateAlert(incoming);
				if (owner) owners[alertId] = owner;
				processedIds.push(alertId);
			}

			return res.status(200).json({
				success: true,
				data: { processed: processedIds, ...(Object.keys(owners).length > 0 ? { owners } : {}) },
			});
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			logger.error('Error creating grafana alert:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	}

	async createCustomAlert(req: Request, res: Response) {
		try {
			// A resolved status resolves the alert instead of firing it — the same
			// source-driven resolve (no acting user) the Grafana webhook performs. Only the
			// id is needed for that, so the full firing schema is not applied. Nothing to
			// resolve (unknown id, already resolved) is not an error for a webhook: the
			// sender's retry must be idempotent.
			const head = HttpAlertWebhookHeadSchema.parse(req.body);
			if (isResolvedWebhookStatus(head.status)) {
				// A full payload lets us record the episode even when the firing never
				// arrived (see AlertBL.resolveFromSource); an id-only resolve cannot.
				// The times are read raw: an unparseable startsAt/endsAt must not throw away
				// the episode — resolveFromSource treats it as absent (start = end, end = now).
				const full = HttpAlertWebhookSchema.omit({ startsAt: true, endsAt: true }).safeParse(req.body);
				const times = HttpAlertWebhookTimesSchema.parse(req.body);
				const { resolved, created } = await this.alertBL.resolveFromSource(
					head.id,
					full.success
						? {
								alert: AlertController.customToIncoming(full.data, times.startsAt ?? ''),
								endsAt: times.endsAt,
							}
						: undefined
				);
				return res
					.status(200)
					.json({ success: true, data: { alertId: head.id, status: 'resolved', resolved, created } });
			}

			const alert = HttpAlertWebhookSchema.parse(req.body);
			const { owner } = await this.alertBL.insertOrUpdateAlert(
				AlertController.customToIncoming(alert, alert.startsAt || new Date().toISOString())
			);
			// `owner` says what became of the one sent: assigned, kept (already owned), unassigned (sent empty), not_found.
			return res
				.status(200)
				.json({ success: true, data: { alertId: alert.id, status: 'firing', ...(owner ? { owner } : {}) } });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			} else {
				logger.error('Error creating custom alert:', error);
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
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
				before: page.before,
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

	private normalizeGCPDate(value: number | string): string {
		// If null/undefined → fallback
		if (!value) return new Date().toISOString();

		// If it's a number (unix seconds)
		if (typeof value === 'number') {
			return new Date(value * MS_PER_SECOND).toISOString();
		}

		// If it's a numeric string (e.g. "1763324240" or "1763324240.0")
		if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value)) {
			return new Date(Number(value) * MS_PER_SECOND).toISOString();
		}

		// If it's an ISO-like string, try parsing
		const iso = new Date(value);
		if (!isNaN(iso.getTime())) {
			return iso.toISOString();
		}

		// Fallback
		return new Date().toISOString();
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
