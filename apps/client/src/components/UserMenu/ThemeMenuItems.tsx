import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';

const THEMES = [
	{ value: 'light', label: 'Light', Icon: Sun },
	{ value: 'dark', label: 'Dark', Icon: Moon },
	{ value: 'system', label: 'System', Icon: Monitor },
] as const;

// The theme picker inside the account menu. Picking one keeps the menu open so the
// change is seen where it was made, instead of the menu vanishing on the first click.
export const ThemeMenuItems = () => {
	const { theme, setTheme } = useTheme();

	return (
		<>
			<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Theme</DropdownMenuLabel>
			<DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
				{THEMES.map(({ value, label, Icon }) => (
					<DropdownMenuRadioItem
						key={value}
						value={value}
						className="gap-2"
						onSelect={(event) => event.preventDefault()}
					>
						<Icon className="h-4 w-4" aria-hidden />
						{label}
					</DropdownMenuRadioItem>
				))}
			</DropdownMenuRadioGroup>
		</>
	);
};
