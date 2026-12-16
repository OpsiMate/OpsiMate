import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Card } from '@/components/ui/card';
import { SettingsSectionHeader } from '@/components/Settings/SettingsSectionHeader';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/use-toast';
import { useDailyResetSettings, useUpdateDailyResetSettings } from '@/hooks/queries/alerts/useDailyReset';
import { UpdateDailyResetSettings } from '@OpsiMate/shared';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';

// 0..23 rendered as "00:00" … "23:00".
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const formatHour = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

interface TargetRowProps {
	title: string;
	enabledText: string;
	disabledText: string;
	enabled: boolean;
	ariaLabel: string;
	disabled: boolean;
	onToggle: (enabled: boolean) => void;
}

// One resettable thing (silences, comments): what it does, and the switch that opts in.
const TargetRow = ({ title, enabledText, disabledText, enabled, ariaLabel, disabled, onToggle }: TargetRowProps) => (
	<div className="flex items-center justify-between gap-4 py-3">
		<div className="min-w-0">
			<div className="font-medium text-foreground">{title}</div>
			<div className="text-sm text-muted-foreground">{enabled ? enabledText : disabledText}</div>
		</div>
		<Switch checked={enabled} disabled={disabled} onCheckedChange={onToggle} aria-label={ariaLabel} />
	</div>
);

interface ResetTimeRowProps {
	hour: number;
	summary: string;
	disabled: boolean;
	onChange: (hour: number) => void;
}

// The shared hour: one select, server-local time.
const ResetTimeRow = ({ hour, summary, disabled, onChange }: ResetTimeRowProps) => (
	<div className="flex items-center justify-between gap-4 border-b pb-3">
		<div className="min-w-0">
			<div className="font-medium text-foreground">Reset time</div>
			<div className="text-sm text-muted-foreground">{summary}</div>
		</div>
		<div className="flex items-center gap-2 shrink-0">
			<span className="text-sm text-muted-foreground">at</span>
			<Select value={String(hour)} disabled={disabled} onValueChange={(value) => onChange(Number(value))}>
				<SelectTrigger className="w-24 h-8 text-sm" aria-label="Reset hour (server time)">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{HOURS.map((h) => (
						<SelectItem key={h} value={String(h)}>
							{formatHour(h)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<span className="text-sm text-muted-foreground">server time</span>
		</div>
	</div>
);

interface ConfirmCommentsDialogProps {
	open: boolean;
	at: string;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
}

// Deleting every comment each day is not undoable, so turning it on asks first.
const ConfirmCommentsDialog = ({ open, at, onOpenChange, onConfirm }: ConfirmCommentsDialogProps) => (
	<AlertDialog open={open} onOpenChange={onOpenChange}>
		<AlertDialogContent>
			<AlertDialogHeader>
				<AlertDialogTitle>Delete every alert comment daily?</AlertDialogTitle>
				<AlertDialogDescription>
					Starting with the next {at}, every day all comments on all alerts — active and resolved — are
					deleted. Deleted comments cannot be recovered. Comments written after the hour survive until the
					next day&apos;s reset.
				</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<AlertDialogCancel>Cancel</AlertDialogCancel>
				<AlertDialogAction onClick={onConfirm}>Delete comments daily</AlertDialogAction>
			</AlertDialogFooter>
		</AlertDialogContent>
	</AlertDialog>
);

// Org-wide daily reset: at the configured hour every enabled target is reset — all
// silences clear regardless of the duration each was given, and/or all alert comments
// are deleted. Made for teams (e.g. algo trading) that want a clean, fully-alerting board
// with no stale notes at a fixed time every day.
export const DailyResetSettings = () => {
	const { data, isLoading, error } = useDailyResetSettings();
	const { mutate: updateSettings, isPending } = useUpdateDailyResetSettings();
	const { toast } = useToast();
	const [confirmComments, setConfirmComments] = useState(false);

	if (isLoading) {
		return (
			<div className="flex items-center gap-2 text-muted-foreground">
				<Loader2 className="h-4 w-4 animate-spin" /> Loading daily reset settings…
			</div>
		);
	}

	if (error || !data) {
		return (
			<div className="text-sm text-muted-foreground">
				Failed to load daily reset settings{error ? ` — ${(error as Error).message}` : ''}. Admin access is
				required for this section.
			</div>
		);
	}

	const save = (updates: UpdateDailyResetSettings) => {
		updateSettings(updates, {
			onError: (e) =>
				toast({ title: 'Failed to save', description: (e as Error).message, variant: 'destructive' }),
		});
	};
	const anyEnabled = data.silences.enabled || data.comments.enabled;
	const at = `${formatHour(data.hour)} (server time)`;

	return (
		<div className="space-y-4">
			<SettingsSectionHeader
				title="Daily reset"
				description="Start every day with a clean board: at a fixed hour, clear every silence and/or delete every alert comment, whatever their age. Each reset is opt-in; the hour is shared."
			/>

			<Card className="p-4">
				<ResetTimeRow
					hour={data.hour}
					summary={anyEnabled ? `Every day at ${at}.` : 'Nothing is reset yet — turn on a target below.'}
					disabled={isPending}
					onChange={(hour) => save({ hour })}
				/>
				<TargetRow
					title="Clear all silences"
					enabledText={`Every day at ${at}, all silenced alerts go back to alerting — whatever duration each silence was given.`}
					disabledText="Off — silences only expire on their own schedule."
					enabled={data.silences.enabled}
					ariaLabel="Clear all silences daily"
					disabled={isPending}
					onToggle={(enabled) => save({ silences: { enabled } })}
				/>
				<div className="border-t" />
				<TargetRow
					title="Delete all comments"
					enabledText={`Every day at ${at}, every comment on every alert is deleted. The alert history keeps a "comments cleared" entry.`}
					disabledText="Off — comments stay until someone deletes them or data retention does."
					enabled={data.comments.enabled}
					ariaLabel="Delete all comments daily"
					disabled={isPending}
					onToggle={(enabled) =>
						enabled ? setConfirmComments(true) : save({ comments: { enabled: false } })
					}
				/>
			</Card>

			<ConfirmCommentsDialog
				open={confirmComments}
				at={at}
				onOpenChange={setConfirmComments}
				onConfirm={() => {
					setConfirmComments(false);
					save({ comments: { enabled: true } });
				}}
			/>
		</div>
	);
};
