import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getCurrentUser, logout } from '@/lib/auth';
import { ROUTES } from '@/lib/routes';
import { LogOut, UserRound } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { PreserveQueryLink } from '../PreserveQueryLink';
import { ThemeMenuItems } from './ThemeMenuItems';
import { UserMenuTrigger } from './UserMenuTrigger';

interface UserMenuProps {
	collapsed: boolean;
}

// What the avatar abbreviates: the username; on a token from before usernames, the
// email's local part; failing both, a plain "U".
const handleOf = (user: ReturnType<typeof getCurrentUser>): string =>
	user?.username ?? user?.email?.split('@')[0] ?? 'U';

// The sidebar's account menu. The two things people reach for every shift — theme and
// log out — are here, with the dashboard still on screen; the Profile page (details,
// password, browser check) is one more item in it.
export const UserMenu = ({ collapsed }: UserMenuProps) => {
	const location = useLocation();
	const user = getCurrentUser();
	const handle = handleOf(user);

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<UserMenuTrigger
					handle={handle}
					collapsed={collapsed}
					isActive={location.pathname === ROUTES.profile}
				/>
			</DropdownMenuTrigger>

			<DropdownMenuContent side={collapsed ? 'right' : 'top'} align="start" className="w-56">
				<DropdownMenuLabel className="font-normal">
					<div className="truncate text-sm font-medium text-foreground">{handle}</div>
					{user?.email && <div className="truncate text-xs text-muted-foreground">{user.email}</div>}
					{user?.role && <div className="text-xs capitalize text-muted-foreground">{user.role}</div>}
				</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<ThemeMenuItems />
				<DropdownMenuSeparator />
				<DropdownMenuItem asChild className="gap-2 cursor-pointer">
					<PreserveQueryLink to={ROUTES.profile}>
						<UserRound className="h-4 w-4" aria-hidden />
						Profile &amp; account
					</PreserveQueryLink>
				</DropdownMenuItem>
				<DropdownMenuItem
					onSelect={logout}
					className="gap-2 cursor-pointer text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive"
				>
					<LogOut className="h-4 w-4" aria-hidden />
					Log out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
};
