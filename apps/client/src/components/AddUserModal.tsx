import React, { useId, useState } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { apiRequest } from '../lib/api';
import {
	Logger,
	Role,
	USERNAME_HTML_PATTERN,
	USERNAME_MAX_LENGTH,
	USERNAME_MIN_LENGTH,
	USERNAME_RULES,
} from '@OpsiMate/shared';
import { User } from '../types';
import { ErrorAlert } from './ErrorAlert';
import { useFormErrors } from '../hooks/useFormErrors';

const logger = new Logger('AddUserModal');

interface AddUserModalProps {
	isOpen: boolean;
	onClose: () => void;
	onUserCreated: (user: User) => void;
}

export const AddUserModal = ({ isOpen, onClose, onUserCreated }: AddUserModalProps) => {
	const roleId = useId();
	const usernameId = useId();
	const [formData, setFormData] = useState({
		username: '',
		email: '',
		fullName: '',
		password: '',
		role: Role.Viewer,
	});
	const [creatingUser, setCreatingUser] = useState(false);
	const { errors, generalError, clearErrors, handleApiResponse } = useFormErrors();

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setCreatingUser(true);
		clearErrors();

		// Validate password doesn't contain spaces
		if (/\s/.test(formData.password)) {
			handleApiResponse({
				success: false,
				error: 'Password must not contain spaces',
			});
			setCreatingUser(false);
			return;
		}

		try {
			// An empty email box means no address, not an empty one.
			const response = await apiRequest<User>('/users', 'POST', {
				...formData,
				email: formData.email.trim() || null,
			});
			if (response.success && response.data) {
				onUserCreated(response.data);
				// Reset form
				setFormData({
					username: '',
					email: '',
					fullName: '',
					password: '',
					role: Role.Viewer,
				});
				onClose();
			} else {
				handleApiResponse(response);
			}
		} catch (error) {
			logger.error('Failed to create user', error);
			handleApiResponse({
				success: false,
				error: 'Failed to create user',
			});
		} finally {
			setCreatingUser(false);
		}
	};

	const handleClose = () => {
		if (!creatingUser) {
			clearErrors();
			setFormData({
				username: '',
				email: '',
				fullName: '',
				password: '',
				role: Role.Viewer,
			});
			onClose();
		}
	};

	return (
		<Dialog open={isOpen} onOpenChange={handleClose}>
			<DialogContent className="sm:max-w-[500px]">
				<DialogHeader>
					<DialogTitle>Add New User</DialogTitle>
					<DialogDescription>
						Create a new user account with the specified role and permissions.
					</DialogDescription>
				</DialogHeader>

				{generalError && <ErrorAlert message={generalError} className="mb-4" />}

				<form onSubmit={handleSubmit} className="space-y-4">
					<div className="grid grid-cols-1 md:grid-cols-2 gap-4">
						<div className="space-y-2">
							<Label htmlFor={usernameId}>Username</Label>
							<Input
								id={usernameId}
								type="text"
								autoComplete="off"
								value={formData.username}
								onChange={(e) =>
									setFormData((prev) => ({ ...prev, username: e.target.value.toLowerCase() }))
								}
								required
								minLength={USERNAME_MIN_LENGTH}
								maxLength={USERNAME_MAX_LENGTH}
								pattern={USERNAME_HTML_PATTERN}
								aria-invalid={!!errors.username}
								disabled={creatingUser}
							/>
							{errors.username && (
								<p className="text-xs text-destructive" role="alert">
									{errors.username}
								</p>
							)}
							<p className="text-xs text-muted-foreground">{USERNAME_RULES}</p>
						</div>
						<div className="space-y-2">
							<Label htmlFor="email">Email (optional)</Label>
							<Input
								id="email"
								type="email"
								value={formData.email}
								onChange={(e) => setFormData((prev) => ({ ...prev, email: e.target.value }))}
								disabled={creatingUser}
							/>
							{errors.email && (
								<p className="text-xs text-destructive" role="alert">
									{errors.email}
								</p>
							)}
							<p className="text-xs text-muted-foreground">
								Without one, password resets go through an admin.
							</p>
						</div>
						<div className="space-y-2">
							<Label htmlFor="fullName">Full Name</Label>
							<Input
								id="fullName"
								type="text"
								value={formData.fullName}
								onChange={(e) => setFormData((prev) => ({ ...prev, fullName: e.target.value }))}
								required
								disabled={creatingUser}
							/>
						</div>
						<div className="space-y-2">
							<Label htmlFor="password">Password</Label>
							<Input
								id="password"
								type="password"
								value={formData.password}
								onChange={(e) => setFormData((prev) => ({ ...prev, password: e.target.value }))}
								required
								minLength={6}
								pattern="^[^\s]*$"
								title="Password must be at least 6 characters and contain no spaces"
								disabled={creatingUser}
							/>
						</div>
						<div className="space-y-2">
							<Label htmlFor={roleId}>Role</Label>
							<Select
								value={formData.role}
								onValueChange={(value) => setFormData((prev) => ({ ...prev, role: value as Role }))}
								disabled={creatingUser}
							>
								<SelectTrigger id={roleId}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value={Role.Viewer}>Viewer</SelectItem>
									<SelectItem value={Role.Editor}>Editor</SelectItem>
									<SelectItem value={Role.Admin}>Admin</SelectItem>
									<SelectItem value={Role.Operation}>Operation</SelectItem>
								</SelectContent>
							</Select>
						</div>
					</div>

					<DialogFooter>
						<Button type="button" variant="outline" onClick={handleClose} disabled={creatingUser}>
							Cancel
						</Button>
						<Button type="submit" disabled={creatingUser}>
							{creatingUser ? 'Creating...' : 'Create User'}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
};
