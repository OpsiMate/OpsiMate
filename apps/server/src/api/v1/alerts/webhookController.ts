import { createHash, randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import { AlertLink, AlertStatus, Logger } from '@OpsiMate/shared';
import { AlertBL, IncomingAlert, WebhookOwnerOutcome } from '../../../bl/alerts/alert.bl';
import {
	DatadogAlertWebhookSchema,
	GcpAlertWebhookSchema,
	GrafanaWebhookSchema,
	HttpAlertWebhookFields,
	HttpAlertWebhookHeadSchema,
	HttpAlertWebhookSchema,
	HttpAlertWebhookTimesSchema,
	isResolvedWebhookStatus,
	UptimeKumaWebhookPayloadSchema,
	ZabbixWebhookPayloadSchema,
} from './models';
import { isZodError } from '../../../utils/isZodError.ts';
import { MS_PER_SECOND } from '../../../utils/time.ts';

const logger: Logger = new Logger('api/v1/alerts/controller');

interface UptimeKumaNotice {
	kind: 'certificate' | 'domain' | 'notice';
	id: string;
	alertName: string;
	summary: string;
	alertUrl: string;
	tags: Record<string, string>;
}

interface CandidateLink {
	label: string;
	icon: string;
	url?: string | null;
}

interface SourceTag {
	key: string;
	// undefined for a bare tag, sent without a colon.
	value: string | undefined;
}

// Splits a comma-separated "key:value" tag list, as Datadog and Zabbix send it. Only the
// first colon ends the key: a value may hold more of them ("url:https://…", "image:nginx:1.25").
const parseTagList = (list: string): SourceTag[] =>
	list
		.split(',')
		.map((tag): SourceTag => {
			const separator = tag.indexOf(':');
			return separator === -1
				? { key: tag.trim(), value: undefined }
				: { key: tag.slice(0, separator).trim(), value: tag.slice(separator + 1).trim() };
		})
		.filter(({ key }) => key !== '');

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

export class AlertWebhookController {
	constructor(private alertBL: AlertBL) {}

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
			const tags: Record<string, string> = Object.fromEntries(
				parseTagList(payload.event_tags ?? '').map(({ key, value }): [string, string] => [key, value || 'true'])
			);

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
					links: AlertWebhookController.buildLinks([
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

			// Bare tags (Datadog's own "monitor") carry no value and are left out.
			const tags = Object.fromEntries(
				parseTagList(payload.tags ?? '').flatMap(({ key, value }): [string, string][] =>
					value === undefined ? [] : [[key, value]]
				)
			);

			const { owner } = await this.alertBL.insertOrUpdateAlert({
				id: alertId,
				type: 'Datadog',
				status: AlertStatus.FIRING,
				// Datadog monitor priority (P1–P5); the ingestion funnel normalizes it
				// (P1 → critical, …) unless an explicit severity tag is present.
				severity: tags['severity'] ?? payload.priority,
				tags,
				startsAt: AlertWebhookController.toDatadogIsoOrNow(startsAtSource),
				updatedAt: AlertWebhookController.toDatadogIsoOrNow(updatedAtSource),
				alertUrl: payload.link ?? '',
				alertName: payload.title || 'UNKNOWN',
				summary: payload.message,
				runbookUrl: undefined,
				links: AlertWebhookController.buildLinks([
					{ label: 'View in Datadog', icon: 'datadog', url: payload.link },
				]),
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

	// Builds an alert's links collection from candidate entries: drops empty and
	// non-http(s) urls, dedupes by url (integrations often repeat the same URL across
	// payload fields), and returns undefined when nothing survives so the client's
	// legacy alertUrl/runbookUrl fold-in still applies.
	private static buildLinks(candidates: CandidateLink[]): AlertLink[] | undefined {
		const seen = new Set<string>();
		const links: AlertLink[] = [];
		for (const { label, icon, url } of candidates) {
			if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
			seen.add(url);
			links.push({ label, icon, url });
		}
		return links.length ? links : undefined;
	}

	// Stable, collision-resistant id derived from an alert's full label set. Used only as a
	// fallback when Grafana omits the fingerprint, so distinct instances of the same rule (which
	// share alertname/rulename but differ in their labels) never collapse onto one alert record.
	private static idFromLabels(labels: Record<string, string>): string {
		const normalized = Object.keys(labels)
			.sort()
			.map((k) => `${k}=${labels[k]}`)
			.join('\n');
		return `grafana-${createHash('sha1').update(normalized).digest('hex').slice(0, 16)}`;
	}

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

	// Parses a timestamp to ISO, falling back to "now" when it is missing or unparseable, so a
	// malformed startsAt from Grafana can't throw and drop the whole batch.
	private static toIsoOrNow(value?: string): string {
		if (!value) return new Date().toISOString();
		const parsed = new Date(value);
		return isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
	}

	// Datadog normally sends epoch milliseconds as strings, but custom templates can emit
	// ISO timestamps too. Preserve Number()'s accepted numeric forms (including decimals),
	// then delegate ISO and invalid values to Grafana's established fallback parser.
	private static toDatadogIsoOrNow(value?: string): string {
		if (value?.trim() === '') return AlertWebhookController.toIsoOrNow(undefined);

		const epochMs = Number(value);
		if (value !== undefined && Number.isFinite(epochMs)) {
			const parsed = new Date(epochMs);
			if (!isNaN(parsed.getTime())) return parsed.toISOString();
		}
		return AlertWebhookController.toIsoOrNow(value);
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
					alert.fingerprint ||
					(Object.keys(labels).length > 0 ? AlertWebhookController.idFromLabels(labels) : '');
				if (!alertId) {
					logger.warn('Skipping grafana alert without fingerprint or labels');
					continue;
				}

				const tags = Object.fromEntries(
					Object.entries(labels).filter(([key]) => !AlertWebhookController.GRAFANA_LABELS_TO_IGNORE.has(key))
				);

				// Grafana sends up to three distinct URLs; the legacy alertUrl kept only the
				// first non-empty one. The links collection surfaces them all (deduped —
				// Grafana often repeats the same URL across fields).
				const links = AlertWebhookController.buildLinks([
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
					startsAt: AlertWebhookController.toIsoOrNow(alert.startsAt),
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
					const startsAt = alert.startsAt ? AlertWebhookController.toIsoOrNow(alert.startsAt) : '';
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
								alert: AlertWebhookController.customToIncoming(full.data, times.startsAt ?? ''),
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
				AlertWebhookController.customToIncoming(alert, alert.startsAt || new Date().toISOString())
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
}
