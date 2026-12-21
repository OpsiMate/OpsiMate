import { BULK_ROLE_CHANGE_LABEL, USER_ROLE_LABEL_PREFIX } from './Settings.constants';
import { Input } from '@/components/ui/input';
import { formatLongDateTime } from '@/lib/datetime';
import { pluralize } from '@/lib/text';
import { Logger } from '@OpsiMate/shared';
import {
	CalendarClock,
	DatabaseBackup,
	Edit,
	FileText,
	KeyRound,
	Plus,
	Sparkle,
	Trash2,
	Users,
	Webhook,
} from 'lucide-react';
import { RetentionSettings } from '../components/Settings/RetentionSettings';
import { DailyResetSettings } from '../components/Settings/DailyResetSettings';
import { AiSettings } from '../components/Settings/AiSettings';
import { AuditLogTable } from '../components/Settings/AuditLogTable';
import { CallbackSettings } from '../components/Settings/CallbackSettings';
import { LdapSettings } from '../components/Settings/LdapSettings';
import { RootCauseGuide } from '../components/Settings/AiSettings/RootCauseGuide';
import { McpGuide } from '../components/Settings/AiSettings/McpGuide';
import { SettingsSectionHeader } from '../components/Settings/SettingsSectionHeader';
import { AddSecretButton, SslKeysTable } from '../components/Settings/SecretsSettings';
import React, { useCallback, useEffect, useState } from 'react';
import { AddUserModal } from '../components/AddUserModal';
import { CustomFieldsTable } from '../components/CustomFieldsTable';
import { DashboardLayout } from '../components/DashboardLayout';
import { EditUserModal } from '../components/EditUserModal';
import { ErrorAlert } from '../components/ErrorAlert';
import { ResetPasswordModal } from '../components/ResetPasswordModal';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from '../components/ui/alert-dialog';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { useFormErrors } from '../hooks/useFormErrors';
import { apiRequest } from '../lib/api';
import { getCurrentUser } from '../lib/auth';
import { Role, User } from '../types';

// URL hash → tab, so a link like /settings#callbacks opens that tab (#ldap lives in Users,
// #mcp in AI).
const SETTINGS_TAB_BY_HASH: Record<string, string> = {
	Users: 'users',
	Audit_Log: 'audit',
	retention: 'retention',
	'daily-reset': 'daily-reset',
	// Old links to the silence-only version of the tab.
	silences: 'daily-reset',
	ai: 'ai',
	mcp: 'ai',
	callbacks: 'callbacks',
	ldap: 'users',
	secrets: 'secrets',
	'custom-fields': 'custom-fields',
};

// Tabs only an admin gets; for anyone else their hash falls back to Users.
const ADMIN_ONLY_TABS = new Set(['callbacks']);

// Own keys only: a hash like #constructor must not pick up an Object.prototype member.
const tabForHash = (hash: string, isAdmin: boolean): string => {
	const tab = Object.prototype.hasOwnProperty.call(SETTINGS_TAB_BY_HASH, hash) ? SETTINGS_TAB_BY_HASH[hash] : 'users';
	return !isAdmin && ADMIN_ONLY_TABS.has(tab) ? 'users' : tab;
};

interface AdminOnlyTabProps {
	isAdmin: boolean;
}

// The Callbacks tab exists only for admins (the API is admin-only); the gating lives
// here so the page component does not grow another branch per admin-only tab.
const CallbacksTabTrigger = ({ isAdmin }: AdminOnlyTabProps) =>
	isAdmin ? (
		<TabsTrigger value="callbacks" className="justify-start gap-2">
			<Webhook className="h-4 w-4" />
			Callbacks
		</TabsTrigger>
	) : null;

const CallbacksTabContent = ({ isAdmin }: AdminOnlyTabProps) =>
	isAdmin ? (
		<TabsContent value="callbacks" className="space-y-6">
			<CallbackSettings />
		</TabsContent>
	) : null;

const logger = new Logger('Settings');
const PAGE_SIZE = 20;

const Settings: React.FC = () => {
	const [users, setUsers] = useState<User[]>([]);
	const [loading, setLoading] = useState(true);
	const [updatingUser, setUpdatingUser] = useState<string | null>(null);
	const [showAddUserModal, setShowAddUserModal] = useState(false);
	const { generalError, clearErrors, handleApiResponse } = useFormErrors();
	const currentUser = getCurrentUser();
	// The API hands ids back as strings while the token (and the playground's) carries a
	// number: the same account, compared as text.
	const isCurrentUser = (id: number | string | undefined) =>
		id !== undefined && currentUser !== null && String(id) === String(currentUser.id);
	const [userToDelete, setUserToDelete] = useState<User | null>(null);
	const [deleting, setDeleting] = useState(false);
	const [searchQuery, setSearchQuery] = useState('');
	const [selectedUsers, setSelectedUsers] = useState<number[]>([]);
	const [showEditModal, setShowEditModal] = useState(false);
	const [userToEdit, setUserToEdit] = useState<User | null>(null);
	const [showResetPasswordModal, setShowResetPasswordModal] = useState(false);
	const [userToResetPassword, setUserToResetPassword] = useState<User | null>(null);
	const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);

	const fetchUsers = useCallback(async () => {
		try {
			const response = await apiRequest<User[]>('/users', 'GET');
			if (response.success && response.data) {
				setUsers(response.data);
			} else {
				handleApiResponse(response);
			}
		} catch (error) {
			logger.error('Failed to fetch users', error);
			handleApiResponse({
				success: false,
				error: 'Failed to fetch users',
			});
		} finally {
			setLoading(false);
		}
	}, [handleApiResponse]);

	useEffect(() => {
		fetchUsers();
	}, [fetchUsers]);

	const handleRoleUpdate = async (username: string, newRole: Role) => {
		setUpdatingUser(username);
		clearErrors();

		try {
			const response = await apiRequest('/users/role', 'PATCH', { username, newRole });
			if (response.success) {
				// Update the local state
				setUsers((prevUsers) =>
					prevUsers.map((user) => (user.username === username ? { ...user, role: newRole as Role } : user))
				);
			} else {
				handleApiResponse(response);
			}
		} catch (error) {
			logger.error('Failed to update user role', error);
			handleApiResponse({
				success: false,
				error: 'Failed to update user role',
			});
		} finally {
			setUpdatingUser(null);
		}
	};

	const handleUserCreated = (newUser: User) => {
		setUsers((prevUsers) => [...prevUsers, newUser]);
	};

	const getRoleBadgeVariant = (role: Role) => {
		switch (role) {
			case Role.Admin:
				return 'destructive';
			case Role.Editor:
				return 'default';
			case Role.Viewer:
				return 'secondary';
			case Role.Operation:
				return 'info';
			default:
				return 'outline';
		}
	};
	// Filter users based on search query
	const filteredUsers = users.filter(
		(user) =>
			user.fullName.toLowerCase().includes(searchQuery.toLowerCase()) ||
			user.username.toLowerCase().includes(searchQuery.toLowerCase()) ||
			(user.email ?? '').toLowerCase().includes(searchQuery.toLowerCase())
	);

	// Handle bulk role update
	const handleBulkRoleUpdate = async (newRole: Role) => {
		for (const userId of selectedUsers) {
			const user = users.find((u) => u.id === userId);
			if (user && !isCurrentUser(user.id)) {
				await handleRoleUpdate(user.username, newRole);
			}
		}
		setSelectedUsers([]);
	};

	// Handle bulk delete
	const handleBulkDelete = async () => {
		for (const userId of selectedUsers) {
			if (!isCurrentUser(userId)) {
				await handleDeleteUser(userId);
			}
		}
		setSelectedUsers([]);
		setShowBulkDeleteConfirm(false);
	};

	// Handle user update from edit modal
	const handleUserUpdated = (updatedUser: User) => {
		setUsers((prevUsers) => prevUsers.map((user) => (user.id === updatedUser.id ? updatedUser : user)));
	};

	const formatDate = (dateString: string) => formatLongDateTime(dateString);

	const isAdmin = currentUser?.role === Role.Admin;

	const handleDeleteUser = async (userId: number) => {
		setDeleting(true);
		try {
			const response = await apiRequest(`/users/${userId}`, 'DELETE');
			if (response.success) {
				setUsers((prevUsers) => prevUsers.filter((u) => u.id !== userId));
				setUserToDelete(null);
			} else {
				handleApiResponse(response);
			}
		} catch (error) {
			logger.error('Failed to delete user', error);
			handleApiResponse({ success: false, error: 'Failed to delete user' });
		} finally {
			setDeleting(false);
		}
	};

	if (loading) {
		return (
			<div className="flex items-center justify-center min-h-screen">
				<div className="text-lg">Loading settings...</div>
			</div>
		);
	}

	return (
		<DashboardLayout>
			<div className="flex flex-col h-full">
				{/* Header */}
				<div className="shrink-0 bg-background border-b border-border px-6 py-4">
					<h1 className="text-2xl font-bold text-foreground">Settings</h1>
				</div>

				{/* Content */}
				<div className="flex-1 overflow-auto p-6">
					<div className="max-w-6xl mx-auto">
						{generalError && <ErrorAlert message={generalError} className="mb-6" />}

						<Tabs
							defaultValue={tabForHash((location.hash || '').replace('#', ''), isAdmin)}
							onValueChange={(v) => {
								const map: Record<string, string> = {
									users: 'Users',
									audit: 'Audit_Log',
									retention: 'retention',
									'daily-reset': 'daily-reset',
									ai: 'ai',
									callbacks: 'callbacks',
									secrets: 'secrets',
									'custom-fields': 'custom-fields',
								};
								const next = map[v] || v;
								if (next) window.location.hash = next;
							}}
							className="space-y-6"
						>
							<div className="flex gap-6">
								<div className="w-64 shrink-0">
									<TabsList className="flex flex-col items-stretch h-auto p-2 gap-2">
										<TabsTrigger value="users" className="justify-start gap-2">
											<Users className="h-4 w-4" />
											Users
										</TabsTrigger>
										<TabsTrigger value="audit" className="justify-start gap-2">
											<FileText className="h-4 w-4" />
											Audit Log
										</TabsTrigger>
										<TabsTrigger value="retention" className="justify-start gap-2">
											<DatabaseBackup className="h-4 w-4" />
											Data Retention
										</TabsTrigger>
										<TabsTrigger value="daily-reset" className="justify-start gap-2">
											<CalendarClock className="h-4 w-4" />
											Daily Reset
										</TabsTrigger>
										<TabsTrigger value="ai" className="justify-start gap-2">
											<Sparkle className="h-4 w-4" />
											AI (Beta)
										</TabsTrigger>
										<CallbacksTabTrigger isAdmin={isAdmin} />
									</TabsList>
								</div>
								<div className="flex-1">
									<TabsContent value="users" className="space-y-6">
										<div className="flex justify-between items-center gap-4">
											<div className="flex-1">
												<SettingsSectionHeader
													title="User Management"
													description="Manage user access and permissions for your Service instance."
												/>
											</div>
											<div className="flex gap-2">
												{selectedUsers.length > 0 && (
													<>
														<Select
															value=""
															onValueChange={(newRole) =>
																handleBulkRoleUpdate(newRole as Role)
															}
														>
															<SelectTrigger
																className="w-40"
																aria-label={BULK_ROLE_CHANGE_LABEL}
															>
																<SelectValue placeholder="Bulk Role Change" />
															</SelectTrigger>
															<SelectContent>
																<SelectItem value={Role.Viewer}>
																	Set as Viewer
																</SelectItem>
																<SelectItem value={Role.Editor}>
																	Set as Editor
																</SelectItem>
																<SelectItem value={Role.Admin}>Set as Admin</SelectItem>
																<SelectItem value={Role.Operation}>
																	Set as Operation
																</SelectItem>
															</SelectContent>
														</Select>
														<Button
															variant="destructive"
															size="sm"
															onClick={() => setShowBulkDeleteConfirm(true)}
														>
															Delete Selected ({selectedUsers.length})
														</Button>
													</>
												)}
												<Button onClick={() => setShowAddUserModal(true)} variant="default">
													<Plus className="h-4 w-4 mr-2" />
													Add User
												</Button>
											</div>
										</div>

										{/* Search Bar */}
										<div className="flex gap-2">
											<Input
												placeholder="Search users by name or email..."
												value={searchQuery}
												onChange={(e) => setSearchQuery(e.target.value)}
												className="max-w-md"
											/>
											{searchQuery && (
												<Button variant="ghost" size="sm" onClick={() => setSearchQuery('')}>
													Clear
												</Button>
											)}
										</div>

										{/* Users Table */}
										<Card>
											<CardHeader>
												<CardTitle>Current Users ({filteredUsers.length})</CardTitle>
											</CardHeader>
											<CardContent>
												<Table>
													<TableHeader>
														<TableRow>
															<TableHead className="w-12">
																<input
																	type="checkbox"
																	checked={
																		selectedUsers.length === filteredUsers.length &&
																		filteredUsers.length > 0
																	}
																	onChange={(e) => {
																		if (e.target.checked) {
																			setSelectedUsers(
																				filteredUsers.map((u) => u.id)
																			);
																		} else {
																			setSelectedUsers([]);
																		}
																	}}
																	className="cursor-pointer"
																/>
															</TableHead>
															<TableHead>User</TableHead>
															<TableHead>Email</TableHead>
															<TableHead>Role</TableHead>
															<TableHead>Source</TableHead>
															<TableHead>Created</TableHead>
															<TableHead>Actions</TableHead>
														</TableRow>
													</TableHeader>
													<TableBody>
														{filteredUsers.map((user) => (
															<TableRow key={user.id}>
																<TableCell>
																	<input
																		type="checkbox"
																		checked={selectedUsers.includes(user.id)}
																		onChange={(e) => {
																			if (e.target.checked) {
																				setSelectedUsers((prev) => [
																					...prev,
																					user.id,
																				]);
																			} else {
																				setSelectedUsers((prev) =>
																					prev.filter((id) => id !== user.id)
																				);
																			}
																		}}
																		disabled={isCurrentUser(user.id)}
																		className="cursor-pointer"
																	/>
																</TableCell>
																<TableCell className="font-medium">
																	{user.fullName}
																	{isCurrentUser(user.id) && (
																		<Badge
																			variant="outline"
																			className="ml-2 text-xs"
																		>
																			(me)
																		</Badge>
																	)}
																	<div className="text-xs font-normal text-muted-foreground">
																		{user.username}
																	</div>
																</TableCell>
																<TableCell>{user.email ?? '—'}</TableCell>
																<TableCell>
																	<Badge variant={getRoleBadgeVariant(user.role)}>
																		{user.role}
																	</Badge>
																</TableCell>
																<TableCell>
																	{user.authSource === 'ldap' ? (
																		<Badge
																			variant="outline"
																			className="text-xs border-sky-500/50 text-sky-700 dark:text-sky-300"
																			title="Signs in with the company directory. Created at their first login; the role follows their directory groups."
																		>
																			LDAP
																		</Badge>
																	) : (
																		<Badge
																			variant="outline"
																			className="text-xs text-muted-foreground"
																			title="An OpsiMate account with its own password, created by an admin (or the first sign-up)."
																		>
																			Local
																		</Badge>
																	)}
																</TableCell>
																<TableCell>{formatDate(user.createdAt)}</TableCell>
																<TableCell>
																	<div className="flex items-center gap-2">
																		<Select
																			value={user.role}
																			onValueChange={(newRole) =>
																				handleRoleUpdate(
																					user.username,
																					newRole as Role
																				)
																			}
																			disabled={
																				updatingUser === user.username ||
																				isCurrentUser(user.id)
																			}
																		>
																			<SelectTrigger
																				className="w-32"
																				aria-label={`${USER_ROLE_LABEL_PREFIX}${user.username}`}
																			>
																				<SelectValue />
																			</SelectTrigger>
																			<SelectContent>
																				<SelectItem value={Role.Viewer}>
																					Viewer
																				</SelectItem>
																				<SelectItem value={Role.Editor}>
																					Editor
																				</SelectItem>
																				<SelectItem value={Role.Admin}>
																					Admin
																				</SelectItem>
																				<SelectItem value={Role.Operation}>
																					Operation
																				</SelectItem>
																			</SelectContent>
																		</Select>
																		{isAdmin && !isCurrentUser(user.id) && (
																			<>
																				<Button
																					variant="ghost"
																					size="icon"
																					onClick={() => {
																						setUserToEdit(user);
																						setShowEditModal(true);
																					}}
																					title="Edit user"
																					className="hover:bg-muted hover:text-foreground"
																				>
																					<Edit className="h-4 w-4" />
																				</Button>
																				{user.authSource !== 'ldap' && (
																					<Button
																						variant="ghost"
																						size="icon"
																						onClick={() => {
																							setUserToResetPassword(
																								user
																							);
																							setShowResetPasswordModal(
																								true
																							);
																						}}
																						title="Reset password"
																						className="hover:bg-muted hover:text-foreground"
																					>
																						<KeyRound className="h-4 w-4" />
																					</Button>
																				)}
																				<AlertDialog>
																					<AlertDialogTrigger asChild>
																						<Button
																							variant="ghost"
																							size="icon"
																							className="hover:bg-muted hover:text-destructive"
																							title="Delete user"
																							onClick={() =>
																								setUserToDelete(user)
																							}
																						>
																							<Trash2 className="h-4 w-4" />
																						</Button>
																					</AlertDialogTrigger>
																					<AlertDialogContent>
																						<AlertDialogHeader>
																							<AlertDialogTitle>
																								Delete User
																							</AlertDialogTitle>
																							<AlertDialogDescription>
																								Are you sure you want to
																								delete{' '}
																								<b>
																									{
																										userToDelete?.fullName
																									}
																								</b>{' '}
																								(
																								{userToDelete?.username}
																								)? This action cannot be
																								undone.
																							</AlertDialogDescription>
																						</AlertDialogHeader>
																						<AlertDialogFooter>
																							<AlertDialogCancel
																								disabled={deleting}
																								onClick={() =>
																									setUserToDelete(
																										null
																									)
																								}
																							>
																								Cancel
																							</AlertDialogCancel>
																							<AlertDialogAction
																								className="bg-red-600 hover:bg-red-700 focus:ring-red-400"
																								disabled={deleting}
																								onClick={() =>
																									handleDeleteUser(
																										userToDelete!.id
																									)
																								}
																							>
																								{deleting
																									? 'Deleting...'
																									: 'Delete'}
																							</AlertDialogAction>
																						</AlertDialogFooter>
																					</AlertDialogContent>
																				</AlertDialog>
																			</>
																		)}
																	</div>
																</TableCell>
															</TableRow>
														))}
													</TableBody>
												</Table>
											</CardContent>
										</Card>
										{/* Directory login decides who can become a user, so it lives with them. */}
										{isAdmin && <LdapSettings defaultOpen={location.hash === '#ldap'} />}
									</TabsContent>

									<TabsContent value="audit" className="space-y-6">
										<SettingsSectionHeader
											title="Audit Log"
											description="View activity logs for all dashboard operations and user actions."
										/>
										<Card>
											<CardHeader>
												<CardTitle>Activity Logs</CardTitle>
											</CardHeader>
											<CardContent>
												<AuditLogTable />
											</CardContent>
										</Card>
									</TabsContent>

									<TabsContent value="retention" className="space-y-6">
										<RetentionSettings />
									</TabsContent>

									<TabsContent value="daily-reset" className="space-y-6">
										<DailyResetSettings />
									</TabsContent>

									<TabsContent value="ai" className="space-y-4">
										<AiSettings />
										<div className="space-y-2 pt-2 border-t">
											<RootCauseGuide />
											<McpGuide />
										</div>
									</TabsContent>

									<CallbacksTabContent isAdmin={isAdmin} />

									<TabsContent value="secrets" className="space-y-6">
										<div className="flex justify-between items-center">
											<div>
												<h2 className="text-2xl font-semibold">Secrets</h2>
												<p className="text-muted-foreground">
													Manage SSH keys and kubeconfig files used to access providers and
													services securely.
												</p>
											</div>
											<AddSecretButton />
										</div>

										<Card>
											<CardHeader>
												<CardTitle>Secrets</CardTitle>
											</CardHeader>
											<CardContent>
												<SslKeysTable />
											</CardContent>
										</Card>
									</TabsContent>

									<TabsContent value="custom-fields" className="space-y-6">
										<div>
											<h2 className="text-2xl font-semibold">Custom Service Fields</h2>
											<p className="text-muted-foreground">
												Create and manage custom fields for your services. These fields can
												store additional information like environment, version, or any other
												metadata.
											</p>
										</div>
										<Card>
											<CardHeader>
												<CardTitle>Custom Fields</CardTitle>
											</CardHeader>
											<CardContent>
												<CustomFieldsTable />
											</CardContent>
										</Card>
									</TabsContent>
								</div>
							</div>
						</Tabs>
					</div>
				</div>
			</div>
			{/* Add User Modal */}
			<AddUserModal
				isOpen={showAddUserModal}
				onClose={() => setShowAddUserModal(false)}
				onUserCreated={handleUserCreated}
			/>

			{/* Edit User Modal */}
			<EditUserModal
				user={userToEdit}
				isOpen={showEditModal}
				onClose={() => {
					setShowEditModal(false);
					setUserToEdit(null);
				}}
				onUserUpdated={handleUserUpdated}
			/>

			{/* Reset Password Modal */}
			<ResetPasswordModal
				user={userToResetPassword}
				isOpen={showResetPasswordModal}
				onClose={() => {
					setShowResetPasswordModal(false);
					setUserToResetPassword(null);
				}}
			/>

			{/* Bulk Delete Confirmation */}
			<AlertDialog open={showBulkDeleteConfirm} onOpenChange={setShowBulkDeleteConfirm}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete Multiple Users</AlertDialogTitle>
						<AlertDialogDescription>
							Are you sure you want to delete {selectedUsers.length}{' '}
							{pluralize(selectedUsers.length, 'user')}? This action cannot be undone.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={handleBulkDelete}>
							Delete {selectedUsers.length} {pluralize(selectedUsers.length, 'user')}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</DashboardLayout>
	);
};

export default Settings;
