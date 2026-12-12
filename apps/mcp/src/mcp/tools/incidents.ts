import { McpServer } from '@modelcontextprotocol/server';
import { IncidentSummary } from '@OpsiMate/shared';
import { z } from 'zod';
import { McpDeps } from '../deps';
import { toAlertSummary, toIncidentSummary } from '../project';
import { READ_ONLY_ANNOTATIONS, toolError, toolResult } from '../results';
import { incidentDetailSchema, incidentSummarySchema } from '../schemas';

// Incident ids are the server's integer ids, carried as strings like every other id here.
const INCIDENT_ID = /^[1-9]\d*$/;

// The owner a person sees: the creator's name, or "Unassigned" for an incident grouped
// through the instance token, which has no user behind it. The same display value the
// alert owner filter takes, so it can be pasted straight back into `owner` below.
const ownerOf = (incident: IncidentSummary): string => incident.ownerName ?? 'Unassigned';

// "firing" is any member still active, silenced ones included: a silenced alert is still
// firing at its source, and an incident of only silenced members is not resolved either,
// so counting it as firing keeps every incident in exactly one state. "resolved" is
// every member resolved.
const isFiring = (incident: IncidentSummary): boolean => incident.firingCount + incident.silencedCount > 0;
const isResolved = (incident: IncidentSummary): boolean =>
	incident.alertCount > 0 && incident.resolvedCount === incident.alertCount;

export const registerIncidentTools = (server: McpServer, deps: McpDeps): void => {
	server.registerTool(
		'list_incidents',
		{
			title: 'List incidents',
			description:
				'Incidents: groups of related alerts under one name and owner. Each summary carries the owner, ' +
				'the worst severity across its members, firing/silenced/resolved member counts, and the earliest ' +
				'member start and latest member update. Filter by `owner` (a user\'s full name, or "Unassigned" ' +
				'for incidents grouped through the instance token; matched case-insensitively, like the alert ' +
				'owner filter) and/or by `state`: "firing" means at least one member is still active (silenced ' +
				'members count, they are still firing at the source), "resolved" means every member resolved. ' +
				'Use get_incident for the description and the member alerts.',
			inputSchema: z.object({
				owner: z
					.string()
					.optional()
					.describe('Only incidents owned by this user (full name), or "Unassigned". Case-insensitive.'),
				state: z
					.enum(['firing', 'resolved'])
					.optional()
					.describe('"firing": at least one active member. "resolved": every member resolved.'),
			}),
			outputSchema: z.object({
				incidents: z.array(incidentSummarySchema),
				total: z.number().describe('Incidents matching the filters.'),
			}),
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ owner, state }) => {
			const incidents = await deps.client.listIncidents();
			const wantedOwner = owner?.trim();
			if (wantedOwner) {
				// An owner nobody has is a caller mistake worth naming, as search_alerts does
				// for filter values; a known owner with no incidents is just an empty list.
				const owners = await deps.client.getOwners();
				const known = [
					...new Set([...owners.map((user) => user.fullName), ...incidents.map(ownerOf), 'Unassigned']),
				];
				if (!known.some((name) => name.toLowerCase() === wantedOwner.toLowerCase())) {
					return toolError(
						`No incident owner "${wantedOwner}". Known owners: ${known.map((name) => `"${name}"`).join(', ')}.`
					);
				}
			}
			const matching = incidents.filter(
				(incident) =>
					(!wantedOwner || ownerOf(incident).toLowerCase() === wantedOwner.toLowerCase()) &&
					(state === undefined || (state === 'firing' ? isFiring(incident) : isResolved(incident)))
			);
			return toolResult({ incidents: matching.map(toIncidentSummary), total: matching.length });
		}
	);

	server.registerTool(
		'get_incident',
		{
			title: 'Get an incident',
			description:
				'One incident by id: its summary (owner, worst severity, member counts, time bounds), its ' +
				'description, and its member alerts in the same compact shape search_alerts returns, newest ' +
				'first, so each member can be followed up with get_alert.',
			inputSchema: z.object({
				id: z.string().describe('The incident id (as list_incidents and get_alert report it).'),
			}),
			outputSchema: z.object({ incident: incidentDetailSchema }),
			annotations: READ_ONLY_ANNOTATIONS,
		},
		async ({ id }) => {
			if (!INCIDENT_ID.test(id)) {
				return toolError(`Incident ids are positive numbers; got "${id}". list_incidents shows the ids.`);
			}
			const incident = await deps.client.getIncident(id);
			if (!incident) {
				return toolError(`No incident with id "${id}". list_incidents shows the ids that exist.`);
			}
			// The incidents endpoint returns member ids only, so each member is read the
			// same way get_alert reads one. A member that vanished between the two reads
			// is dropped rather than failing the whole incident.
			const owners = await deps.client.getOwners();
			const members = await Promise.all(incident.alertIds.map((alertId) => deps.client.getAlert(alertId)));
			const memberSummaries = members
				.flatMap((member) => (member ? [toAlertSummary(member.alert, owners)] : []))
				.sort((a, b) => b.startsAt.localeCompare(a.startsAt));
			return toolResult({
				incident: {
					...toIncidentSummary(incident),
					description: incident.description,
					members: memberSummaries,
				},
			});
		}
	);
};
