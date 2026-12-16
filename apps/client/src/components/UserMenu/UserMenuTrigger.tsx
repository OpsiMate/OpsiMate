import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { forwardRef } from 'react';
import { getInitials } from '../Profile/utils/profile.utils';

interface UserMenuTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
	handle: string;
	collapsed: boolean;
	isActive: boolean;
}

// The sidebar button that opens the account menu: initials in a circle, the username
// beside it when the sidebar is expanded. Forwards the ref and props Radix's trigger
// needs to wire up the menu.
export const UserMenuTrigger = forwardRef<HTMLButtonElement, UserMenuTriggerProps>(
	({ handle, collapsed, isActive, className, ...props }, ref) => (
		<Button
			ref={ref}
			variant={isActive ? 'default' : 'ghost'}
			aria-label={`${handle} account menu`}
			className={cn(
				'gap-3 h-10 items-center group text-foreground hover:bg-muted hover:text-foreground',
				collapsed ? 'w-10 justify-center p-0' : 'w-full justify-start px-3',
				isActive && 'text-primary-foreground',
				className
			)}
			{...props}
		>
			<span
				aria-hidden
				className={cn(
					'flex shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors duration-200',
					collapsed ? 'w-6 h-6' : 'w-5 h-5',
					isActive
						? 'bg-background border-border text-foreground'
						: 'bg-muted border-border group-hover:bg-background'
				)}
			>
				{getInitials(handle)}
			</span>
			<span className={cn('font-medium truncate', collapsed && 'sr-only')}>{handle}</span>
		</Button>
	)
);
UserMenuTrigger.displayName = 'UserMenuTrigger';
