import { ErrorAlert } from '@/components/ErrorAlert';
import { Card, CardContent } from '@/components/ui/card';
import { User } from '@OpsiMate/shared';
import { BrowserDiagnosticsSection } from '../BrowserDiagnosticsSection';
import { EditProfileForm } from '../EditProfileForm';
import { ProfileHeader } from '../ProfileHeader';
import { ProfileInformation } from '../ProfileInformation';
import { ProfileFormData } from '../../Profile.types';

interface ProfileContentProps {
	profile: User;
	isEditing: boolean;
	saving: boolean;
	formData: ProfileFormData;
	errors: Record<string, string>;
	generalError: string | null;
	onFormDataChange: (formData: ProfileFormData) => void;
	onSave: () => void;
	onCancel: () => void;
	onEdit: () => void;
}

// The account details and the browser check. Theme and log out are not here: they live
// in the sidebar's account menu (UserMenu), reachable without leaving the dashboard.
export const ProfileContent = ({
	profile,
	isEditing,
	saving,
	formData,
	errors,
	generalError,
	onFormDataChange,
	onSave,
	onCancel,
	onEdit,
}: ProfileContentProps) => {
	return (
		<div className="flex-1 overflow-auto p-6">
			<div className="max-w-4xl mx-auto">
				<Card>
					<ProfileHeader fullName={profile.fullName} username={profile.username} email={profile.email} />
					<CardContent className="space-y-6">
						{generalError && <ErrorAlert message={generalError} />}

						<ProfileInformation
							username={profile.username}
							email={profile.email}
							role={profile.role}
							createdAt={profile.createdAt}
							phoneNumber={profile.phoneNumber}
						/>

						<EditProfileForm
							isEditing={isEditing}
							saving={saving}
							formData={formData}
							errors={errors}
							onFormDataChange={onFormDataChange}
							onSave={onSave}
							onCancel={onCancel}
							onEdit={onEdit}
							isDirectoryAccount={profile.authSource === 'ldap'}
						/>

						<BrowserDiagnosticsSection />
					</CardContent>
				</Card>
			</div>
		</div>
	);
};
