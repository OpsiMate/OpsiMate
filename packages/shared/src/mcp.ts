// The MCP server (apps/mcp, its own container) as clients see it: the path it serves at and
// the tools it offers. The server registers its tools by hand (apps/mcp/src/mcp/tools); its
// tests check that the registered set is exactly this list, and the Settings guide describes
// this list to the person connecting an assistant — so the guide cannot drift from the
// server without a test failing.

export const MCP_PATH = '/mcp';
// The port the mcp container publishes by default (docker-compose, Helm).
export const MCP_DEFAULT_PORT = 3100;

export interface McpToolInfo {
	name: string;
	// The tool's `title` as the server registers it.
	title: string;
	// One sentence for the guide: what a person gets from it.
	summary: string;
}

export const MCP_TOOLS: readonly McpToolInfo[] = [
	{
		name: 'list_dashboards',
		title: 'List dashboards',
		summary: 'The saved dashboards: each one is a filter record, an optional search and a time range.',
	},
	{
		name: 'get_dashboard',
		title: 'Get a dashboard',
		summary: 'One dashboard by id or name, with the concrete time window its preset means right now.',
	},
	{
		name: 'get_dashboard_alerts',
		title: 'Alerts of a dashboard',
		summary:
			'What a dashboard shows right now — active, resolved or both — paged, with counts by severity and status when the result is within the summary limit (20,000 alerts).',
	},
	{
		name: 'search_alerts',
		title: 'Search alerts',
		summary: 'Alerts by filters, free text and time window: the same query the alerts page runs.',
	},
	{
		name: 'get_alert',
		title: 'Get an alert',
		summary: 'One alert with its comments, history timeline and root-cause analysis.',
	},
	{
		name: 'list_incidents',
		title: 'List incidents',
		summary: 'Incidents (alerts grouped under one name and owner), filterable by owner and firing/resolved state.',
	},
	{
		name: 'get_incident',
		title: 'Get an incident',
		summary: 'One incident with its description and its member alerts.',
	},
	{
		name: 'list_alert_filter_values',
		title: 'Filter fields and values',
		summary: 'Every filterable field and the values alerts carry right now — the vocabulary for search_alerts.',
	},
	{
		name: 'get_alert_analytics',
		title: 'Alert analytics',
		summary:
			'The Insights aggregates for a window: volume, top names, MTTR/MTBF, optionally scoped to a dashboard.',
	},
];
