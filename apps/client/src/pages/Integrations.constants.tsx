import { CoralogixIcon } from '@/components/icons/CoralogixIcon';
import { DatadogIcon } from '@/components/icons/DatadogIcon';
import { GCPIcon } from '@/components/icons/GCPIcon';
import { GrafanaIcon } from '@/components/icons/GrafanaIcon';
import { UptimeKumaIcon } from '@/components/icons/UptimeKumaIcon';
import { ZabbixIcon } from '@/components/icons/ZabbixIcon';
import { Activity, BarChart3, Bell, Cloud, Database, Eye, FileText, LineChart, Webhook } from 'lucide-react';

export interface IntegrationConfigField {
	name: string;
	label: string;
	type: 'text' | 'password' | 'select';
	placeholder?: string;
	options?: string[];
	required: boolean;
}

export interface IntegrationLogoProps {
	className?: string;
}

export interface Integration {
	id: string;
	supported: boolean;
	name: string;
	description: string;
	logo: string | React.ComponentType<IntegrationLogoProps>;
	tags: string[];
	documentationUrl?: string;
	configFields: IntegrationConfigField[];
	enabled?: boolean; // For webhook-based integrations that are always enabled
}

export const INTEGRATIONS: Integration[] = [
	{
		id: 'gcp',
		supported: true,
		name: 'Google Cloud Platform',
		description: 'Receive monitoring alerts from Google Cloud Platform via webhook.',
		logo: GCPIcon,
		tags: ['Monitoring', 'Alerts', 'Cloud'],
		documentationUrl: 'https://docs.opsimate.dev/docs/integrations/gcp',
		configFields: [],
		enabled: true, // GCP integration is enabled by default
	},
	{
		id: 'uptimekuma',
		supported: true,
		name: 'Uptime Kuma',
		description: 'Receive alerts from Uptime Kuma monitoring via webhook.',
		logo: UptimeKumaIcon,
		tags: ['Monitoring', 'Alerts', 'Uptime'],
		documentationUrl: 'https://docs.opsimate.dev/docs/integrations/uptime-kuma',
		configFields: [],
		enabled: true, // integration is enabled by default
	},
	{
		id: 'grafana',
		supported: true,
		name: 'Grafana',
		description: 'Receive alerts from Grafana via a Webhook contact point (push).',
		logo: GrafanaIcon,
		tags: ['Monitoring', 'Visualization', 'Alerts'],
		documentationUrl: 'https://docs.opsimate.dev/docs/integrations/grafana',
		configFields: [],
		enabled: true, // Grafana alerts are received via webhook (no credentials stored)
	},
	{
		id: 'datadog',
		supported: true,
		name: 'Datadog',
		description: 'Cloud monitoring and analytics platform for infrastructure, applications, and logs.',
		logo: DatadogIcon,
		tags: ['Monitoring', 'APM', 'Logs', 'Metrics', 'Alerts'],
		documentationUrl: 'https://docs.opsimate.dev/docs/integrations/datadog',
		// Datadog alert webhooks are supported by default (via /alerts/custom/datadog)
		enabled: true,
		configFields: [
			{
				name: 'url',
				label: 'Datadog URL',
				type: 'text',
				placeholder: 'https://api.datadoghq.com',
				required: true,
			},
			{ name: 'apiKey', label: 'API Key', type: 'password', required: true },
			{ name: 'appKey', label: 'Application Key', type: 'password', required: true },
		],
	},
	{
		id: 'zabbix',
		supported: true,
		name: 'Zabbix',
		description: 'Enterprise-class open source monitoring solution for networks and applications.',
		logo: ZabbixIcon,
		tags: ['Monitoring', 'Alerts', 'Infrastructure'],
		documentationUrl: 'https://docs.opsimate.dev/docs/integrations/zabbix',
		configFields: [],
		enabled: true,
	},
	{
		id: 'coralogix',
		supported: false,
		name: 'Coralogix',
		description: 'Log analytics platform powered by machine learning.',
		logo: CoralogixIcon,
		tags: ['Logging', 'Analytics', 'Monitoring'],
		documentationUrl: 'https://docs.opsimate.dev/docs/integrations/overview',
		configFields: [
			{ name: 'apiKey', label: 'API Key', type: 'password', required: true },
			{ name: 'applicationName', label: 'Application Name', type: 'text', required: true },
			{ name: 'subsystemName', label: 'Subsystem Name', type: 'text', required: true },
		],
	},
	{
		id: 'custom-alerts',
		supported: true,
		name: 'Custom Webhook',
		description: 'Send alerts from any source via HTTP POST requests. Perfect for custom scripts and tools.',
		logo: ({ className }: IntegrationLogoProps) => <Webhook className={className} />,
		tags: ['Alerts', 'Monitoring'],
		documentationUrl: 'https://docs.opsimate.dev/docs/integrations/custom-alerts',
		configFields: [],
		enabled: true,
	},
];

export const ALL_TAGS = Array.from(new Set(INTEGRATIONS.flatMap((integration) => integration.tags)));

export interface TagColor {
	bg: string;
	text: string;
	icon: React.ReactNode;
}

// Tag color mapping
export const TAG_COLORS: Record<string, TagColor> = {
	Monitoring: {
		bg: 'bg-blue-100 dark:bg-blue-900/40',
		text: 'text-blue-700 dark:text-blue-300',
		icon: <Activity className="h-3 w-3 mr-1" />,
	},
	Visualization: {
		bg: 'bg-purple-100 dark:bg-purple-900/40',
		text: 'text-purple-700 dark:text-purple-300',
		icon: <BarChart3 className="h-3 w-3 mr-1" />,
	},
	Alerts: {
		bg: 'bg-red-100 dark:bg-red-900/40',
		text: 'text-red-700 dark:text-red-300',
		icon: <Bell className="h-3 w-3 mr-1" />,
	},
	Metrics: {
		bg: 'bg-green-100 dark:bg-green-900/40',
		text: 'text-green-700 dark:text-green-300',
		icon: <LineChart className="h-3 w-3 mr-1" />,
	},
	Logging: {
		bg: 'bg-yellow-100 dark:bg-yellow-900/40',
		text: 'text-yellow-700 dark:text-yellow-300',
		icon: <FileText className="h-3 w-3 mr-1" />,
	},
	Analytics: {
		bg: 'bg-indigo-100 dark:bg-indigo-900/40',
		text: 'text-indigo-700 dark:text-indigo-300',
		icon: <Eye className="h-3 w-3 mr-1" />,
	},
	Storage: {
		bg: 'bg-pink-100 dark:bg-pink-900/40',
		text: 'text-pink-700 dark:text-pink-300',
		icon: <Database className="h-3 w-3 mr-1" />,
	},
	AWS: {
		bg: 'bg-orange-100 dark:bg-orange-900/40',
		text: 'text-orange-700 dark:text-orange-300',
		icon: <Cloud className="h-3 w-3 mr-1" />,
	},
	APM: {
		bg: 'bg-cyan-100 dark:bg-cyan-900/40',
		text: 'text-cyan-700 dark:text-cyan-300',
		icon: <Activity className="h-3 w-3 mr-1" />,
	},
	Logs: {
		bg: 'bg-amber-100 dark:bg-amber-900/40',
		text: 'text-amber-700 dark:text-amber-300',
		icon: <FileText className="h-3 w-3 mr-1" />,
	},
	Observability: {
		bg: 'bg-teal-100 dark:bg-teal-900/40',
		text: 'text-teal-700 dark:text-teal-300',
		icon: <Eye className="h-3 w-3 mr-1" />,
	},
};
