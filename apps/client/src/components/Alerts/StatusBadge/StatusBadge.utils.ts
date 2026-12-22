import { formatShortDateTime } from '@/lib/datetime';
import { Alert, AlertStatus } from '@OpsiMate/shared';
import { BellOff, CircleCheck, Flame, VolumeX } from 'lucide-react';

export interface StatusIndicator {
	Icon: typeof Flame;
	label: string;
	className: string;
	testId?: string;
}

// Precedence mirrors the old status badge: silenced wins over muted, which wins over
// the firing/resolved lifecycle state.
// "Jul 19, 14:30" in the viewer's locale/timezone — enough to know when the silence lifts.
const formatSilencedUntil = (iso: string): string => formatShortDateTime(iso);

export const getStatusIndicator = (alert: Alert): StatusIndicator => {
	if (alert.isSilenced)
		return {
			Icon: BellOff,
			label: alert.silencedUntil ? `Silenced until ${formatSilencedUntil(alert.silencedUntil)}` : 'Silenced',
			className: 'text-muted-foreground',
		};
	if (alert.isMuted)
		return { Icon: VolumeX, label: 'Muted', className: 'text-amber-500', testId: 'alert-status-muted' };
	if (alert.status === AlertStatus.FIRING) return { Icon: Flame, label: 'Firing', className: 'text-red-500' };
	return { Icon: CircleCheck, label: 'Resolved', className: 'text-emerald-500' };
};
