import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { API_HOST } from '@/lib/api';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { SeveritySetupNote } from '../SeveritySetupNote';

export interface UptimeKumaSetupModalProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export const UptimeKumaSetupModal = ({ open, onOpenChange }: UptimeKumaSetupModalProps) => {
	const { copied: copied, copy } = useCopyToClipboard();

	// Correct webhook URL with API token parameter
	// User needs to replace {your_api_token} with their actual API_TOKEN environment variable value
	const webhookUrl = `${API_HOST}/api/v1/alerts/custom/UptimeKuma?api_token={your_api_token}`;

	const handleCopyWebhook = () =>
		copy(webhookUrl, {
			successDescription: 'Webhook URL copied to clipboard',
			failureDescription: 'Please copy the URL manually',
		});

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle className="text-2xl">Set Up Uptime Kuma Integration</DialogTitle>
					<DialogDescription>Configure Uptime Kuma to send alerts to OpsiMate via webhook</DialogDescription>
				</DialogHeader>

				<div className="space-y-6 py-4">
					{/* Webhook URL Section */}
					<div className="space-y-3">
						<div>
							<h3 className="text-lg font-semibold mb-2 text-foreground">
								1. Copy Your Webhook URL (Uptime Kuma 2.x)
							</h3>
							<p className="text-sm text-muted-foreground mb-3">
								Use this URL in Uptime Kuma 2.x to send alerts to OpsiMate. Uptime Kuma 3.0 and later
								does not use it: the built-in OpsiMate notification type takes the server address
								instead (see step 2)
							</p>
						</div>
						<div className="flex gap-2">
							<Input value={webhookUrl} readOnly className="font-mono text-sm" />
							<Button onClick={handleCopyWebhook} variant="outline" className="gap-2">
								{copied ? (
									<>
										<Check className="h-4 w-4" />
										Copied
									</>
								) : (
									<>
										<Copy className="h-4 w-4" />
										Copy
									</>
								)}
							</Button>
						</div>
						<div className="bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 rounded-lg p-3 mt-2">
							<p className="text-sm text-amber-900 dark:text-amber-100">
								<strong>Important:</strong> Replace{' '}
								<code className="bg-amber-100 dark:bg-amber-900 px-1 py-0.5 rounded">
									{'{your_api_token}'}
								</code>{' '}
								with your actual API_TOKEN environment variable value from your OpsiMate server
								configuration.
							</p>
						</div>
					</div>

					{/* Instructions */}
					<div className="space-y-4">
						<div>
							<h3 className="text-lg font-semibold mb-2 text-foreground">
								2. Configure Notification in Uptime Kuma
							</h3>
							<div className="bg-green-50 dark:bg-green-950 border border-green-200 dark:border-green-800 rounded-lg p-3 mb-3">
								<p className="text-sm text-green-900 dark:text-green-100">
									<strong>Uptime Kuma 3.0 and later:</strong> pick the built-in{' '}
									<strong>OpsiMate</strong> notification type instead of Webhook. It asks for the
									OpsiMate API base URL and the API token. The URL is the address Uptime Kuma can
									reach the API at, with no path (the server on port 3001 by default, or the origin
									that proxies it); the provider appends the endpoint path itself and sends the same
									payload, so the notes below apply. The webhook steps are for Uptime Kuma 2.x.
								</p>
							</div>
							<ol className="list-decimal list-inside space-y-3 text-sm text-foreground">
								<li className="space-y-2">
									<span>Open your Uptime Kuma dashboard</span>
								</li>
								<li className="space-y-2">
									<span>Go to Settings → Notifications</span>
								</li>
								<li>Click "Setup Notification"</li>
								<li>
									Set <strong>Notification Type</strong> to "Webhook"
								</li>
								<li>
									Set <strong>Friendly Name</strong> to "OpsiMate"
								</li>
								<li>
									Paste your webhook URL into the <strong>Post URL</strong> field
								</li>
								<li>
									Ensure <strong>Content Type</strong> is set to "JSON" (default) and keep the default
									Uptime Kuma payload (malformed <code>heartbeat</code> or <code>monitor</code> fields
									return HTTP 400, while payloads omitting both fields return HTTP 200 and create a
									"Test Alert"; extra keys on the default payload are accepted)
								</li>
								<li>Click "Test" to verify the connection</li>
								<li>
									Check that the test succeeds and shows a success message, open OpsiMate to confirm
									the alert appears
								</li>
								<li>
									Optionally, configure "Default enabled" to true for this notification and configure
									"Apply to all existing monitors"
								</li>
								<li>Click "Save" to finish setup</li>
							</ol>
						</div>

						<div className="bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
							<h4 className="font-semibold text-sm mb-2 flex items-center gap-2 text-foreground">
								<span className="text-blue-600 dark:text-blue-400">ℹ️</span>
								Important Notes
							</h4>
							<ul className="text-sm text-muted-foreground space-y-1 ml-6 list-disc">
								<li>Your webhook endpoint must be accessible from your Uptime Kuma instance</li>
								<li>Alerts will appear in OpsiMate's Alerts page once configured</li>
								<li>
									Each monitor maps to alert ID <code>UPTIMEKUMA_&lt;monitor.id&gt;</code>. The alert
									name uses <code>pathName</code> or <code>name</code>, the summary uses{' '}
									<code>heartbeat.msg</code>, and the tags use <code>name: value</code> monitor tags.
								</li>
								<li>
									Status <code>0</code> (down) or <code>2</code> (pending) fires the alert, and status{' '}
									<code>1</code> (up) auto-resolves it and moves it to the <strong>Resolved</strong>{' '}
									list
								</li>
								<li>
									The "Test" button in Uptime Kuma creates a firing alert named{' '}
									<strong>Test Alert</strong> in OpsiMate; resolve it manually afterwards
								</li>
							</ul>
						</div>

						<div className="bg-green-50 dark:bg-green-950 border border-green-200 dark:border-green-800 rounded-lg p-4">
							<h4 className="font-semibold text-sm mb-2 flex items-center gap-2 text-foreground">
								<span className="text-green-600 dark:text-green-400">💡</span>
								Tip
							</h4>
							<p className="text-sm text-muted-foreground">
								If you installed OpsiMate using the default installation script, the default{' '}
								<code className="bg-green-100 dark:bg-green-900 px-1 py-0.5 rounded">api_token</code> is{' '}
								<strong>opsimate</strong>. You can change this value in your{' '}
								<code className="bg-green-100 dark:bg-green-900 px-1 py-0.5 rounded">
									docker-compose.yml
								</code>{' '}
								file.
							</p>
						</div>
					</div>

					<SeveritySetupNote>
						<p>
							Add a tag named <code>severity</code> to the monitor (
							<strong>Edit monitor &rarr; Tags</strong>) with the value <code>emergency</code>,{' '}
							<code>critical</code>, <code>warning</code> or <code>info</code>.
						</p>
					</SeveritySetupNote>

					<div className="pt-4 flex justify-between">
						<Button
							variant="outline"
							onClick={() =>
								window.open(
									'https://github.com/louislam/uptime-kuma/wiki/Notifications',
									'_blank',
									'noopener,noreferrer'
								)
							}
							className="gap-2"
						>
							<span>View Full Documentation</span>
							<ExternalLink className="h-4 w-4" />
						</Button>
						<Button onClick={() => onOpenChange(false)}>Done</Button>
					</div>
				</div>
			</DialogContent>
		</Dialog>
	);
};
