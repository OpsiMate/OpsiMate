import type { PersonPickerUser } from '@/components/PersonPicker/PersonPicker.types';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { IncidentDialogTarget, IncidentFormResult } from './IncidentDialog.types';
import { IncidentForm } from './IncidentForm';

interface IncidentDialogProps {
	// null = closed.
	target: IncidentDialogTarget | null;
	onOpenChange: (open: boolean) => void;
	onSubmit: (result: IncidentFormResult) => void;
	isSubmitting?: boolean;
	users?: PersonPickerUser[];
	usersLoading?: boolean;
}

// One dialog for everything incident: group the selection into a NEW incident or add it
// to an EXISTING one (the form asks which), and edit an incident's details and owner.
export const IncidentDialog = ({
	target,
	onOpenChange,
	onSubmit,
	isSubmitting,
	users,
	usersLoading,
}: IncidentDialogProps) => (
	<Dialog open={target !== null} onOpenChange={onOpenChange}>
		<DialogContent className="overflow-hidden sm:max-w-md">
			{/* The form lives inside the content, which unmounts on close: every opening
			    starts from the target's values, with nothing left over from the last one. */}
			{target && (
				<IncidentForm
					key={'incident' in target ? target.incident.id : 'group'}
					target={target}
					onCancel={() => onOpenChange(false)}
					onSubmit={onSubmit}
					isSubmitting={isSubmitting}
					users={users}
					usersLoading={usersLoading}
				/>
			)}
		</DialogContent>
	</Dialog>
);
