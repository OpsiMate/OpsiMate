import { EditSecretDialog } from '@/components/EditSecretDialog';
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
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { deleteSecretOnServer, getSecretsFromServer } from '@/lib/sslKeys';
import { Logger, SecretMetadata } from '@OpsiMate/shared';
import { Edit, Trash2 } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';

const logger = new Logger('Settings');

export const SslKeysTable: React.FC = () => {
	const [secrets, setSecrets] = useState<SecretMetadata[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<number | null>(null);
	const [editingSecret, setEditingSecret] = useState<SecretMetadata | null>(null);
	const { toast } = useToast();
	const [searchQuery, setSearchQuery] = useState('');

	const filteredSecrets = useMemo(() => {
		const query = searchQuery.trim().toLowerCase();
		if (!query) return secrets;

		return secrets.filter((secret) => {
			const nameMatch = secret.name.toLowerCase().includes(query);
			return nameMatch;
		});
	}, [secrets, searchQuery]);

	const loadSecrets = async () => {
		setLoading(true);
		try {
			const secretsData = await getSecretsFromServer();
			setSecrets(secretsData);
			setError(null);
		} catch (error) {
			logger.error('Error loading secrets:', error);
			setError('Failed to load secrets');
		} finally {
			setLoading(false);
		}
	};

	const handleDeleteSecret = async (secretId: number) => {
		setDeleting(secretId);
		try {
			const result = await deleteSecretOnServer(secretId);
			if (result.success) {
				toast({
					title: 'Success',
					description: 'Secret deleted successfully',
				});
				loadSecrets(); // Refresh the list
			} else {
				toast({
					title: 'Error',
					description: result.error || 'Failed to delete secret',
					variant: 'destructive',
				});
			}
		} catch (error) {
			logger.error('Error deleting SSL key:', error);
			toast({
				title: 'Error',
				description: 'An unexpected error occurred while deleting the secret',
				variant: 'destructive',
			});
		} finally {
			setDeleting(null);
		}
	};

	useEffect(() => {
		loadSecrets();

		// Listen for updates
		const handleSecretsUpdated = () => {
			loadSecrets();
		};

		window.addEventListener('secrets-updated', handleSecretsUpdated);
		return () => window.removeEventListener('secrets-updated', handleSecretsUpdated);
	}, []);

	if (loading) return <div className="py-6 text-center">Loading secrets...</div>;
	if (error) return <div className="py-6 text-center text-red-600">{error}</div>;
	if (!secrets.length) return <div className="py-6 text-center text-muted-foreground">No secrets added yet.</div>;

	return (
		<>
			<div className="relative w-full md:w-96 mb-4">
				<Input
					placeholder="Search by secret name or provider..."
					value={searchQuery}
					onChange={(e) => setSearchQuery(e.target.value)}
					className="pr-8"
				/>

				{searchQuery && (
					<button
						onClick={() => setSearchQuery('')}
						className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
						aria-label="Clear search"
					>
						×
					</button>
				)}
			</div>

			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Secret Name</TableHead>
						<TableHead>Type</TableHead>
						<TableHead>Actions</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{filteredSecrets.length === 0 ? (
						<TableRow>
							<TableCell colSpan={4} className="text-center text-muted-foreground">
								No secrets match your search.
							</TableCell>
						</TableRow>
					) : (
						filteredSecrets.map((secret) => (
							<TableRow key={secret.id}>
								<TableCell>
									<b>{secret.name}</b>
								</TableCell>
								<TableCell>
									<Badge variant={secret.type === 'kubeconfig' ? 'secondary' : 'default'}>
										{secret.type === 'kubeconfig' ? 'Kubeconfig' : 'SSH Key'}
									</Badge>
								</TableCell>
								<TableCell>
									<div className="flex items-center gap-2">
										<Button
											variant="ghost"
											size="sm"
											className="text-muted-foreground hover:text-blue-600 hover:bg-blue-50 transition-colors"
											title="Edit secret"
											onClick={() => setEditingSecret(secret)}
										>
											<Edit className="h-4 w-4" />
										</Button>
										<AlertDialog>
											<AlertDialogTrigger asChild>
												<Button
													variant="ghost"
													size="sm"
													className="text-muted-foreground hover:text-red-600 hover:bg-red-50 transition-colors"
													title="Delete SSL key"
													disabled={deleting === secret.id}
												>
													<Trash2 className="h-4 w-4" />
												</Button>
											</AlertDialogTrigger>
											<AlertDialogContent>
												<AlertDialogHeader>
													<AlertDialogTitle>Delete Secret</AlertDialogTitle>
													<AlertDialogDescription>
														Are you sure you want to delete "<b>{secret.name}</b>"? This
														action cannot be undone and will permanently remove the secret
														file.
													</AlertDialogDescription>
												</AlertDialogHeader>
												<AlertDialogFooter>
													<AlertDialogCancel disabled={deleting === secret.id}>
														Cancel
													</AlertDialogCancel>
													<AlertDialogAction
														className="bg-red-600 hover:bg-red-700 focus:ring-red-400"
														disabled={deleting === secret.id}
														onClick={() => handleDeleteSecret(secret.id)}
													>
														{deleting === secret.id ? 'Deleting...' : 'Delete'}
													</AlertDialogAction>
												</AlertDialogFooter>
											</AlertDialogContent>
										</AlertDialog>
									</div>
								</TableCell>
							</TableRow>
						))
					)}
				</TableBody>
			</Table>

			{editingSecret && (
				<EditSecretDialog
					secret={editingSecret}
					open={!!editingSecret}
					onClose={() => setEditingSecret(null)}
					onSuccess={() => {
						loadSecrets();
						setEditingSecret(null);
					}}
				/>
			)}
		</>
	);
};
