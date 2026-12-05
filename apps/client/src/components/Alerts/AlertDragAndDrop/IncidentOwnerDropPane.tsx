import type { PersonPickerUser } from '@/components/PersonPicker/PersonPicker.types';
import { User, UserX } from 'lucide-react';
import { DropChip } from './DropChip';
import { dropId } from './dropTargets';

interface IncidentOwnerDropPaneProps {
	users: PersonPickerUser[];
}

export const IncidentOwnerDropPane = ({ users }: IncidentOwnerDropPaneProps) => (
	<section
		className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
		aria-label="Incident ownership drop targets"
	>
		<h3 className="text-sm font-semibold">People</h3>
		<p className="text-xs text-muted-foreground">Drop an incident to change its owner.</p>
		<DropChip id={dropId.personUnassigned} icon={<UserX className="h-4 w-4 shrink-0" />} label="Unassigned" />
		{users.map((user) => (
			<DropChip
				key={user.id}
				id={dropId.person(user.id)}
				icon={<User className="h-4 w-4 shrink-0" />}
				label={user.fullName}
			/>
		))}
	</section>
);
