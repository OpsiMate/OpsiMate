import type { PersonPickerUser } from '@/components/PersonPicker/PersonPicker.types';
import { User, UserX } from 'lucide-react';
import { DropChip } from './DropChip';
import { dropId } from './dropTargets';

interface IncidentOwnerDropTrayProps {
	users: PersonPickerUser[];
}

export const IncidentOwnerDropTray = ({ users }: IncidentOwnerDropTrayProps) => (
	<div
		role="toolbar"
		data-selection-scope
		className="fixed bottom-6 left-1/2 z-50 flex max-h-[40vh] max-w-[90vw] -translate-x-1/2 flex-wrap items-center justify-center gap-2 overflow-y-auto rounded-lg border border-border bg-background/95 p-2 shadow-xl backdrop-blur"
		aria-label="Incident ownership drop targets"
	>
		<DropChip id={dropId.personUnassigned} icon={<UserX className="h-4 w-4 shrink-0" />} label="Unassigned" />
		{users.map((user) => (
			<DropChip
				key={user.id}
				id={dropId.person(user.id)}
				icon={<User className="h-4 w-4 shrink-0" />}
				label={user.fullName}
			/>
		))}
	</div>
);
