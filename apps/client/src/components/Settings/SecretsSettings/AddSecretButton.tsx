import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@/components/ui/dialog';
import { FileDropzone } from '@/components/ui/file-dropzone';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { createSecretOnServer } from '@/lib/sslKeys';
import { Logger, SecretType } from '@OpsiMate/shared';
import { Check, Plus, X } from 'lucide-react';
import React, { useId, useState } from 'react';

const logger = new Logger('Settings');

interface AddSecretButtonProps {
	triggerText?: string;
	secretType?: SecretType;
	onSecretCreated?: (secretId?: number) => void;
	children?: React.ReactNode;
	className?: string;
}

export const AddSecretButton: React.FC<AddSecretButtonProps> = ({
	triggerText = 'Add Secret',
	secretType: defaultSecretType = SecretType.SSH,
	onSecretCreated,
	children,
	className,
}) => {
	const secretTypeId = useId();
	const [open, setOpen] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [fileName, setFileName] = useState<string | null>(null);
	const [displayName, setDisplayName] = useState<string>('');
	const [secretType, setSecretType] = useState<SecretType>(defaultSecretType);
	const [selectedFile, setSelectedFile] = useState<File | null>(null);
	const [isFileValid, setIsFileValid] = useState<boolean | null>(null);
	const { toast } = useToast();

	const handleFile = async (file: File) => {
		setIsFileValid(true);
		setSelectedFile(file);
		setFileName(file.name);
	};

	const handleSave = async () => {
		if (!selectedFile) return;

		setUploading(true);
		try {
			const name = displayName.trim() || fileName || 'key';
			const result = await createSecretOnServer(name, selectedFile, secretType);

			if (result.success) {
				toast({
					title: 'Success',
					description: 'Secret created successfully',
				});

				if (onSecretCreated) {
					onSecretCreated(result.id);
				}

				window.dispatchEvent(new Event('secrets-updated'));
				setOpen(false);
				resetForm();
			} else {
				toast({
					title: 'Error',
					description: result.error || 'Failed to create secret',
					variant: 'destructive',
				});
			}
		} catch (error) {
			logger.error('Error creating SSL key:', error);
			toast({
				title: 'Error',
				description: 'An unexpected error occurred while creating the secret',
				variant: 'destructive',
			});
		} finally {
			setUploading(false);
		}
	};

	const resetForm = () => {
		setFileName(null);
		setDisplayName('');
		setSecretType(defaultSecretType);
		setSelectedFile(null);
		setIsFileValid(null);
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(newOpen) => {
				setOpen(newOpen);
				if (!newOpen) {
					resetForm();
				}
			}}
		>
			<DialogTrigger asChild>
				{children || (
					<Button className={className}>
						<Plus className="h-4 w-4 mr-2" />
						{triggerText}
					</Button>
				)}
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Add Secret</DialogTitle>
					<DialogDescription>
						Upload a secret file (SSH key or kubeconfig). It will be encrypted and stored securely.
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
					<FileDropzone
						id="secret-upload"
						accept="*"
						loading={uploading}
						onFile={handleFile}
						multiple={false}
					/>
					{fileName && (
						<div className="space-y-2">
							<div className="flex items-center gap-2 text-sm">
								<span>
									Selected: <b>{fileName}</b>
								</span>
								{isFileValid !== null &&
									(isFileValid ? (
										<Check className="h-4 w-4 text-green-600" />
									) : (
										<X className="h-4 w-4 text-red-600" />
									))}
							</div>
							{isFileValid === false && (
								<div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded-md">
									<X className="h-4 w-4 text-red-500 mt-0.5 shrink-0" />
									<div className="text-sm text-red-700">
										<p className="font-medium">Invalid file format</p>
										<p className="text-red-600 mt-1">
											This file doesn't appear to be a valid secret file. Please ensure you're
											uploading an SSH key or kubeconfig file.
										</p>
									</div>
								</div>
							)}
						</div>
					)}
				</div>
				<DialogFooter>
					<Button variant="ghost" onClick={() => setOpen(false)}>
						Cancel
					</Button>
					<Button disabled={!fileName || isFileValid === false} onClick={handleSave}>
						Save
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
