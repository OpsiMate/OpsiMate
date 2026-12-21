import { cn } from '@/lib/utils';
import type { ActionType } from '@OpsiMate/shared';
import { Globe } from 'lucide-react';
import { ACTION_LOGO_SRC } from './ActionTypeIcon.constants';

interface ActionTypeIconProps {
	type: ActionType;
	className?: string;
}

export const ActionTypeIcon = ({ type, className }: ActionTypeIconProps) => {
	const cls = className ?? 'h-4 w-4';
	const src = ACTION_LOGO_SRC[type];
	if (src) {
		return <img src={src} alt={type} className={cn(cls, 'object-contain shrink-0')} />;
	}
	return <Globe className={cn(cls, 'shrink-0 text-muted-foreground')} />;
};
