import { Logger, SecretMetadata, SecretType } from '@OpsiMate/shared';
import { useId, useState } from 'react';
import { useToast } from '../hooks/use-toast';
import { updateSecretOnServer } from '../lib/sslKeys';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { FileDropzone } from './ui/file-dropzone';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

const logger = new Logger('EditSecretDialog');

interface EditSecretDialogProps {
	secret: SecretMetadata;
	open: boolean;
	onClose: () => void;
	onSuccess: () => void;
}

interface EditSecretFormProps {
	secret: SecretMetadata;
	updating: boolean;
	onUpdatingChange: (updating: boolean) => void;
	onClose: () => void;
	onSuccess: () => void;
}

// The form mounts with the dialog and is keyed by secret, so its fields start from the secret being edited.
// The dialog stays open while an update is in flight, so the form that sent it is there for its result.
export const EditSecretDialog = ({ secret, open, onClose, onSuccess }: EditSecretDialogProps) => {
	const [updating, setUpdating] = useState(false);

	const handleOpenChange = () => {
		if (!updating) onClose();
	};

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent className="sm:max-w-[425px]">
				<EditSecretForm
					key={secret.id}
					secret={secret}
					updating={updating}
					onUpdatingChange={setUpdating}
					onClose={onClose}
					onSuccess={onSuccess}
				/>
			</DialogContent>
		</Dialog>
	);
};

const EditSecretForm = ({ secret, updating, onUpdatingChange, onClose, onSuccess }: EditSecretFormProps) => {
	const secretTypeId = useId();
	const [displayName, setDisplayName] = useState(secret.name);
	const [secretType, setSecretType] = useState<SecretType>(secret.type);
	const [selectedFile, setSelectedFile] = useState<File | null>(null);
	const [isFileValid, setIsFileValid] = useState<boolean | null>(null);
	const { toast } = useToast();

	const handleFile = async (file: File) => {
		// todo: implement file validation
		setIsFileValid(true);
		setSelectedFile(file);
	};

	const handleSave = async () => {
		if (!displayName.trim()) {
			toast({
				title: 'Error',
				description: 'Secret name is required',
				variant: 'destructive',
			});
			return;
		}

		onUpdatingChange(true);
		try {
			const result = await updateSecretOnServer(
				secret.id,
				displayName.trim(),
				selectedFile || undefined,
				secretType
			);

			if (result.success) {
				toast({
					title: 'Success',
					description: 'Secret updated successfully',
				});
				onSuccess();
				onClose();
			} else {
				toast({
					title: 'Error',
					description: result.error || 'Failed to update secret',
					variant: 'destructive',
				});
			}
		} catch (error) {
			logger.error('Error updating secret:', error);
			toast({
				title: 'Error',
				description: 'An unexpected error occurred while updating the secret',
				variant: 'destructive',
			});
		} finally {
			onUpdatingChange(false);
		}
	};

	const handleCancel = () => {
		onClose();
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>Edit Secret</DialogTitle>
				<DialogDescription>
					Update the secret name, type, or upload a new file. Leave the file field empty to keep the current
					file.
				</DialogDescription>
			</DialogHeader>
			<div className="space-y-3">
				<div className="space-y-2">
					<Label htmlFor="secret-name">Secret name</Label>
					<Input
						id="secret-name"
						placeholder="My SSH Key"
						value={displayName}
						onChange={(e) => setDisplayName(e.target.value)}
					/>
				</div>
				<div className="space-y-2">
					<Label htmlFor={secretTypeId}>Type</Label>
					<Select value={secretType} onValueChange={(value) => setSecretType(value as SecretType)}>
						<SelectTrigger id={secretTypeId}>
							<SelectValue placeholder="Select type" />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={SecretType.SSH}>SSH Key</SelectItem>
							<SelectItem value={SecretType.KUBECONFIG}>Kubeconfig</SelectItem>
						</SelectContent>
					</Select>
				</div>
				<div className="space-y-2">
					<Label htmlFor="secret-upload">New file (optional)</Label>
					<FileDropzone
						id="secret-upload"
						accept="*"
						loading={updating}
						onFile={handleFile}
						multiple={false}
					/>
					{selectedFile && <p className="text-sm text-muted-foreground">Selected: {selectedFile.name}</p>}
					{!selectedFile && <p className="text-sm text-muted-foreground">Current file: {secret.fileName}</p>}
				</div>
			</div>
			<DialogFooter>
				<Button type="button" variant="outline" onClick={handleCancel} disabled={updating}>
					Cancel
				</Button>
				<Button type="button" onClick={handleSave} disabled={updating || !displayName.trim()}>
					{updating ? 'Updating...' : 'Update Secret'}
				</Button>
			</DialogFooter>
		</>
	);
};
