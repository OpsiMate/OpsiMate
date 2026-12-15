import {
	Logger,
	USERNAME_HTML_PATTERN,
	USERNAME_MAX_LENGTH,
	USERNAME_MIN_LENGTH,
	USERNAME_RULES,
} from '@OpsiMate/shared';
import React, { useCallback, useState } from 'react';
import { useFormErrors } from '../hooks/useFormErrors';
import { apiRequest } from '../lib/api';
import { User } from '../types';
import { ErrorAlert } from './ErrorAlert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { Label } from './ui/label';

const logger = new Logger('EditUserModal');

interface EditUserModalProps {
	user: User | null;
	isOpen: boolean;
	onClose: () => void;
	onUserUpdated: (updatedUser: User) => void;
}

interface EditUserFormProps {
	user: User | null;
	saving: boolean;
	onSavingChange: (saving: boolean) => void;
	onClose: () => void;
	onUserUpdated: (updatedUser: User) => void;
}

// The form mounts with the dialog and is keyed by user, so its fields start from the user being edited.
// The dialog stays open while a save is in flight, so the form that sent it is there for its result.
export const EditUserModal: React.FC<EditUserModalProps> = ({ user, isOpen, onClose, onUserUpdated }) => {
	const [saving, setSaving] = useState(false);

	const handleOpenChange = () => {
		if (!saving) onClose();
	};

	return (
		<Dialog open={isOpen} onOpenChange={handleOpenChange}>
			<DialogContent>
				<EditUserForm
					key={user?.id ?? 'none'}
					user={user}
					saving={saving}
					onSavingChange={setSaving}
					onClose={onClose}
					onUserUpdated={onUserUpdated}
				/>
			</DialogContent>
		</Dialog>
	);
};

const EditUserForm: React.FC<EditUserFormProps> = ({ user, saving, onSavingChange, onClose, onUserUpdated }) => {
	const [fullName, setFullName] = useState(user?.fullName ?? '');
	const [username, setUsername] = useState(user?.username ?? '');
	const [email, setEmail] = useState(user?.email ?? '');
	const { errors, generalError, handleApiResponse, clearErrors } = useFormErrors();

	const handleSave = useCallback(async () => {
		if (!user) return;

		clearErrors();
		onSavingChange(true);

		try {
			const response = await apiRequest<User>(`/users/${user.id}`, 'PATCH', {
				fullName: fullName.trim(),
				username: username.trim(),
				// Optional: an empty box clears the address.
				email: email.trim() || null,
			});

			if (response.success && response.data) {
				onUserUpdated(response.data);
				onClose();
			} else {
				handleApiResponse(response);
			}
		} catch (error) {
			logger.error('Failed to update user', error);
			handleApiResponse({
				success: false,
				error: 'Failed to update user',
			});
		} finally {
			onSavingChange(false);
		}
	}, [user, fullName, username, email, clearErrors, handleApiResponse, onSavingChange, onUserUpdated, onClose]);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (saving || !fullName.trim() || !username.trim()) return;
		handleSave();
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>Edit User</DialogTitle>
				<DialogDescription>
					Update user information. A renamed username or changed email is what the user signs in with from now
					on.
				</DialogDescription>
			</DialogHeader>

			{generalError && <ErrorAlert message={generalError} />}

			<form onSubmit={handleSubmit} className="space-y-4">
				<div className="space-y-2">
					<Label htmlFor="edit-fullName">Full Name</Label>
					<Input
						id="edit-fullName"
						value={fullName}
						onChange={(e) => setFullName(e.target.value)}
						placeholder="John Doe"
					/>
				</div>

				<div className="space-y-2">
					<Label htmlFor="edit-username">Username</Label>
					<Input
						id="edit-username"
						value={username}
						onChange={(e) => setUsername(e.target.value.toLowerCase())}
						placeholder="john.doe"
						minLength={USERNAME_MIN_LENGTH}
						maxLength={USERNAME_MAX_LENGTH}
						pattern={USERNAME_HTML_PATTERN}
						title={USERNAME_RULES}
						aria-invalid={!!errors.username}
						disabled={user?.authSource === 'ldap'}
					/>
					{errors.username && (
						<p className="text-xs text-destructive" role="alert">
							{errors.username}
						</p>
					)}
				</div>

				<div className="space-y-2">
					<Label htmlFor="edit-email">Email (optional)</Label>
					<Input
						id="edit-email"
						type="email"
						value={email}
						onChange={(e) => setEmail(e.target.value)}
						placeholder="john@example.com"
						disabled={user?.authSource === 'ldap'}
					/>
					{errors.email && (
						<p className="text-xs text-destructive" role="alert">
							{errors.email}
						</p>
					)}
					{user?.authSource === 'ldap' && (
						<p className="text-xs text-muted-foreground">
							Signs in through LDAP: the username and email come from the directory.
						</p>
					)}
				</div>

				<DialogFooter>
					<Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
						Cancel
					</Button>
					<Button type="submit" disabled={saving || !fullName.trim() || !username.trim()}>
						{saving ? 'Saving...' : 'Save Changes'}
					</Button>
				</DialogFooter>
			</form>
		</>
	);
};
