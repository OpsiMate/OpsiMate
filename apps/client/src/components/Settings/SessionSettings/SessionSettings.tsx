import { Card } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { useSessionSettings, useUpdateSessionSettings } from '@/hooks/queries/users/useSessionSettings';
import { Info, Loader2 } from 'lucide-react';

// The lengths offered. Each is a shift pattern someone actually runs; the value in force
// is added to the list when it is not one of them (set in config.yml, or by the API).
const PRESETS = ['1h', '2h', '4h', '6h', '7h', '8h', '10h', '12h', '24h', '2d', '7d'];

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
const UNIT_NAME: Record<string, [string, string]> = {
	s: ['second', 'seconds'],
	m: ['minute', 'minutes'],
	h: ['hour', 'hours'],
	d: ['day', 'days'],
};

// "7h" → "7 hours", "45m" → "45 minutes", "3600" → "3600 seconds".
export const describeSessionTtl = (ttl: string): string => {
	const match = /^(\d+)([smhd])$/.exec(ttl);
	const [count, unit] = match ? [Number(match[1]), match[2]] : [Number(ttl), 's'];
	const [one, many] = UNIT_NAME[unit];
	return `${count} ${count === 1 ? one : many}`;
};

const ttlSeconds = (ttl: string): number => {
	const match = /^(\d+)([smhd])$/.exec(ttl);
	return match ? Number(match[1]) * UNIT_SECONDS[match[2]] : Number(ttl);
};

// How long a login lasts before the person has to sign in again. Operators share
// workstations across shifts, so the default is one shift (7h); a deployment picks its
// own here — or pins it in config.yml / AUTH_SESSION_TTL, in which case this only shows
// it. Applies to the next login; sessions already open keep the length they were given.
export const SessionSettings = () => {
	const { data, isLoading, error } = useSessionSettings();
	const { mutate: updateSettings, isPending } = useUpdateSessionSettings();
	const { toast } = useToast();

	if (isLoading) {
		return (
			<div className="flex items-center gap-2 text-muted-foreground">
				<Loader2 className="h-4 w-4 animate-spin" /> Loading login session settings…
			</div>
		);
	}

	if (error || !data) {
		return (
			<div className="text-sm text-muted-foreground">
				Failed to load the login session settings{error ? ` — ${(error as Error).message}` : ''}. Admin access
				is required for this section.
			</div>
		);
	}

	const readOnly = data.source === 'config';
	const options = PRESETS.includes(data.sessionTtl)
		? PRESETS
		: [...PRESETS, data.sessionTtl].sort((a, b) => ttlSeconds(a) - ttlSeconds(b));

	const save = (sessionTtl: string) => {
		if (sessionTtl === data.sessionTtl) return;
		updateSettings(
			{ sessionTtl },
			{
				onSuccess: (saved) =>
					toast({
						title: 'Session length saved',
						description: `New logins last ${describeSessionTtl(saved.sessionTtl)}. Sessions already open keep their length.`,
					}),
				onError: (e) =>
					toast({ title: 'Failed to save', description: (e as Error).message, variant: 'destructive' }),
			}
		);
	};

	return (
		<Card className="p-4 space-y-3">
			<div className="flex items-center justify-between gap-4">
				<div className="min-w-0">
					<h3 className="text-lg font-semibold text-foreground">Login session</h3>
					<p className="text-sm text-muted-foreground">
						How long a login lasts before the person has to sign in again. Shared workstations: pick one
						shift, so the next shift signs in as itself. Applies to the next login.
					</p>
				</div>
				<div className="flex items-center gap-2 shrink-0">
					<Select value={data.sessionTtl} disabled={readOnly || isPending} onValueChange={save}>
						<SelectTrigger className="w-36 h-8 text-sm" aria-label="Login session length">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{options.map((ttl) => (
								<SelectItem key={ttl} value={ttl}>
									{describeSessionTtl(ttl)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
			</div>
			{readOnly && (
				<div className="rounded-md border border-primary/30 bg-primary/5 p-3 text-sm flex items-start gap-2">
					<Info className="h-4 w-4 mt-0.5 shrink-0" />
					<span>
						The session length is set on the server (<code>config.yml</code> <code>auth.session_ttl</code>{' '}
						or the <code>AUTH_SESSION_TTL</code> environment variable), which takes priority over this page.
						Change it there.
					</span>
				</div>
			)}
		</Card>
	);
};
