import { LdapUnavailableError } from '../../../bl/users/ldapAuthenticator';
import { Request, Response } from 'express';
import { isZodError } from '../../../utils/isZodError';
import { routeParam } from '../../../utils/routeParams';
import {
	AMBIGUOUS_EMAIL,
	DirectoryManagedError,
	INVALID_LOGIN,
	NOT_ALLOWED_LOGIN,
	TooManyLoginAttemptsError,
	uniqueViolationMessage,
	UserBL,
} from '../../../bl/users/user.bl';
import {
	CreateUserSchema,
	Logger,
	LoginSchema,
	RegisterSchema,
	UpdateUserRoleSchema,
	UpdateProfileSchema,
	UpdateSessionSettingsSchema,
	ForgotPasswordSchema,
	loginIdentifierOf,
	ValidateResetTokenSchema,
	ResetPasswordSchema,
	AdminUpdateUserSchema,
	AdminResetPasswordSchema,
	positiveIntegerIdSchema,
} from '@OpsiMate/shared';
import jwt, { SignOptions } from 'jsonwebtoken';
import { AuthenticatedRequest } from '../../../middleware/auth';
import { User } from '@OpsiMate/shared';
import {
	SessionSettingsBL,
	SessionSettingsManagedError,
	SessionSettingsValidationError,
} from '../../../bl/auth/sessionSettings.bl';
import { getJwtSecret } from '../../../utils/jwtSecret';

const logger = new Logger('api/v1/users/controller');

export class UsersController {
	constructor(
		private userBL: UserBL,
		private sessionSettingsBL: SessionSettingsBL
	) {}

	// The login token handed out on register, login and a password change. Its lifetime
	// is resolved at each signing (config.yml / AUTH_SESSION_TTL, else the Settings page,
	// else 7h — one shift), so a change on the page applies to the next login; tokens
	// already issued keep the lifetime they were given.
	private signSessionToken = async (user: User): Promise<string> =>
		jwt.sign(user, getJwtSecret(), {
			expiresIn: (await this.sessionSettingsBL.resolveTtl()) as SignOptions['expiresIn'],
		});

	getSessionSettingsHandler = async (_req: AuthenticatedRequest, res: Response) => {
		try {
			return res.status(200).json({ success: true, data: await this.sessionSettingsBL.getSettings() });
		} catch (error) {
			logger.error('Error reading session settings:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	updateSessionSettingsHandler = async (req: AuthenticatedRequest, res: Response) => {
		try {
			const updates = UpdateSessionSettingsSchema.parse(req.body);
			const settings = await this.sessionSettingsBL.updateSettings(updates, req.user);
			return res.status(200).json({ success: true, data: settings });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			if (error instanceof SessionSettingsValidationError) {
				return res.status(400).json({ success: false, error: error.message });
			}
			if (error instanceof SessionSettingsManagedError) {
				return res.status(409).json({ success: false, error: error.message });
			}
			logger.error('Error updating session settings:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	registerHandler = async (req: Request, res: Response) => {
		try {
			const { username, email, fullName, password } = RegisterSchema.parse(req.body);
			const result = await this.userBL.register({ username, email, fullName, password });
			const token = await this.signSessionToken(result);
			return res.status(201).json({ success: true, data: result, token });
		} catch (error) {
			const taken = uniqueViolationMessage(error);
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			} else if (error instanceof Error && error.message === 'Registration is disabled after first admin') {
				return res.status(403).json({ success: false, error: error.message });
			} else if (taken) {
				return res.status(400).json({ success: false, error: taken });
			} else {
				logger.error('Error registering user:', error);
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
		}
	};

	createUserHandler = async (req: AuthenticatedRequest, res: Response) => {
		try {
			const { username, email, fullName, password, role } = CreateUserSchema.parse(req.body);
			const result = await this.userBL.createUser({ username, email, fullName, password }, role);
			return res.status(201).json({ success: true, data: result });
		} catch (error) {
			const taken = uniqueViolationMessage(error);
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			} else if (taken) {
				return res.status(400).json({ success: false, error: taken });
			} else {
				logger.error('Error creating user:', error);
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
		}
	};

	updateUserRoleHandler = async (req: AuthenticatedRequest, res: Response) => {
		try {
			const { username, email, newRole } = UpdateUserRoleSchema.parse(req.body);
			const updated = await this.userBL.updateUserRole(username ?? email ?? '', newRole);
			if (!updated) {
				return res.status(404).json({ success: false, error: 'User not found' });
			}
			return res.status(200).json({ success: true, message: 'User role updated successfully' });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			} else if (error instanceof Error && error.message === AMBIGUOUS_EMAIL) {
				return res.status(409).json({ success: false, error: error.message });
			} else {
				logger.error('Error updating user role:', error);
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
		}
	};

	loginHandler = async (req: Request, res: Response) => {
		try {
			const login = LoginSchema.parse(req.body);
			const user = await this.userBL.login(loginIdentifierOf(login), login.password, {
				legacyEmailField: login.identifier === undefined,
			});
			const token = await this.signSessionToken(user);
			return res.status(200).json({ success: true, data: user, token });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			} else if (error instanceof Error && error.message === INVALID_LOGIN) {
				return res.status(401).json({ success: false, error: error.message });
			} else if (error instanceof Error && error.message === NOT_ALLOWED_LOGIN) {
				return res.status(403).json({ success: false, error: error.message });
			} else if (error instanceof TooManyLoginAttemptsError) {
				return res.status(429).json({ success: false, error: error.message });
			} else if (error instanceof LdapUnavailableError) {
				// Details (host, bind failure) go to the log, not to an anonymous caller.
				logger.error('LDAP login unavailable:', error.message);
				return res
					.status(503)
					.json({ success: false, error: 'Directory login is unavailable right now. Try again later.' });
			} else {
				logger.error('Error logging in:', error);
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
		}
	};

	getAllUsersHandler = async (req: AuthenticatedRequest, res: Response) => {
		// Not admin-gated on purpose: the alerts UI resolves owner and comment-author
		// names for every role. This rejects API-token callers only, which carry no
		// user identity. (Message kept as-is for backward compatibility.)
		if (!req.user) {
			return res.status(403).json({ success: false, error: 'Forbidden: Admins only' });
		}
		try {
			const users = await this.userBL.getAllUsers();
			return res.status(200).json({ success: true, data: users });
		} catch (error) {
			logger.error('Error getting users:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	deleteUserHandler = async (req: AuthenticatedRequest, res: Response) => {
		const parsedUserId = positiveIntegerIdSchema.safeParse(routeParam(req, 'id'));
		if (!parsedUserId.success) {
			return res.status(400).json({ success: false, error: 'Invalid user ID' });
		}
		const userId = parsedUserId.data;
		try {
			const user = await this.userBL.getUserById(userId);
			if (!user) {
				return res.status(404).json({ success: false, error: 'User not found' });
			}
			await this.userBL.deleteUser(userId);
			return res.status(200).json({ success: true, message: 'User deleted successfully' });
		} catch (error) {
			logger.error('Error deleting user:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	/**
	 * Checks if any users exist in the database.
	 * Returns { exists: true } if at least one user exists, otherwise { exists: false }.
	 */
	usersExistHandler = async (req: Request, res: Response) => {
		try {
			const exists = await this.userBL.usersExist();
			return res.status(200).json({ success: true, exists });
		} catch (error) {
			logger.error('Error checking whether users exist:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	getProfileHandler = async (req: AuthenticatedRequest, res: Response) => {
		if (!req.user) {
			return res.status(401).json({ success: false, error: 'Unauthorized' });
		}

		const numericUserId = parseInt(req.user.id, 10);
		if (isNaN(numericUserId)) {
			return res.status(401).json({ success: false, error: 'Invalid user ID in token' });
		}

		try {
			const user = await this.userBL.getUserById(numericUserId);
			if (!user) {
				return res.status(404).json({ success: false, error: 'User not found' });
			}

			return res.status(200).json({ success: true, data: user });
		} catch (error) {
			logger.error('Error fetching profile:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	updateProfileHandler = async (req: AuthenticatedRequest, res: Response) => {
		if (!req.user) {
			return res.status(401).json({ success: false, error: 'Unauthorized' });
		}

		const numericUserId = parseInt(req.user.id, 10);
		if (isNaN(numericUserId)) {
			return res.status(401).json({ success: false, error: 'Invalid user ID in token' });
		}

		try {
			const { fullName, newPassword, phoneNumber } = UpdateProfileSchema.parse(req.body);
			const updatedUser = await this.userBL.updateProfile(numericUserId, fullName, newPassword, phoneNumber);

			const responseData: { user: User; token?: string | undefined } = { user: updatedUser };

			// If password was changed, generate a new token
			if (newPassword) {
				const token = await this.signSessionToken(updatedUser);
				responseData.token = token;
			}

			return res.status(200).json({ success: true, data: responseData });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			} else if (error instanceof Error && error.message === 'User not found') {
				return res.status(404).json({ success: false, error: error.message });
			} else if (error instanceof DirectoryManagedError) {
				return res.status(400).json({ success: false, error: error.message });
			} else {
				logger.error('Error updating profile:', error);
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
		}
	};

	updateUserPasswordHandler = async (req: AuthenticatedRequest, res: Response) => {
		const parsedUserId = positiveIntegerIdSchema.safeParse(routeParam(req, 'id'));
		if (!parsedUserId.success) {
			return res.status(400).json({ success: false, error: 'Invalid user ID' });
		}
		const userId = parsedUserId.data;

		try {
			const { newPassword } = AdminResetPasswordSchema.parse(req.body);

			// Don't allow admin to reset their own password this way.
			// requireAdmin (users/router.ts) guarantees req.user is present.
			if (req.user && userId === parseInt(req.user.id, 10)) {
				return res.status(400).json({
					success: false,
					error: 'Cannot reset your own password. Use profile settings instead.',
				});
			}

			const user = await this.userBL.getUserById(userId);
			if (!user) {
				return res.status(404).json({ success: false, error: 'User not found' });
			}

			await this.userBL.resetUserPassword(userId, newPassword);

			return res.status(200).json({
				success: true,
				message: 'Password reset successfully',
			});
		} catch (error) {
			logger.error('Error resetting user password:', error);
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			if (error instanceof DirectoryManagedError) {
				return res.status(400).json({ success: false, error: error.message });
			}
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	updateUserHandler = async (req: AuthenticatedRequest, res: Response) => {
		const parsedUserId = positiveIntegerIdSchema.safeParse(routeParam(req, 'id'));
		if (!parsedUserId.success) {
			return res.status(400).json({ success: false, error: 'Invalid user ID' });
		}
		const userId = parsedUserId.data;

		try {
			const { fullName, username, email, role } = AdminUpdateUserSchema.parse(req.body);

			const user = await this.userBL.getUserById(userId);
			if (!user) {
				return res.status(404).json({ success: false, error: 'User not found' });
			}

			const updatedUser = await this.userBL.updateUser(userId, { fullName, username, email, role });

			return res.status(200).json({
				success: true,
				data: updatedUser,
				message: 'User updated successfully',
			});
		} catch (error) {
			const taken = uniqueViolationMessage(error);
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			} else if (taken) {
				return res.status(400).json({ success: false, error: taken });
			} else if (error instanceof DirectoryManagedError) {
				return res.status(400).json({ success: false, error: error.message });
			} else {
				logger.error('Error updating user:', error);
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
		}
	};

	forgotPasswordHandler = async (req: Request, res: Response) => {
		try {
			const { email } = ForgotPasswordSchema.parse(req.body);
			await this.userBL.forgotPassword(email);
			return res.status(200).json({ success: true, message: 'Password reset email sent' });
		} catch (error) {
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}

			logger.error('Error processing forgot password request:', error);
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	validateResetPasswordTokenHandler = async (req: Request, res: Response) => {
		try {
			const { token } = ValidateResetTokenSchema.parse(req.body);
			const isValid = await this.userBL.validateResetPasswordToken(token);
			if (!isValid) {
				return res.status(400).json({ success: false, error: 'Invalid or expired token' });
			}
			return res.status(200).json({ success: true, message: 'Token is valid' });
		} catch (error) {
			logger.error('Error validating reset password token:', error);
			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}
			return res.status(500).json({ success: false, error: 'Internal server error' });
		}
	};

	resetPasswordHandler = async (req: Request, res: Response) => {
		try {
			const { token, newPassword } = ResetPasswordSchema.parse(req.body);
			await this.userBL.resetPassword(token, newPassword);
			return res.status(200).json({ success: true, message: 'Password has been reset successfully' });
		} catch (error) {
			logger.error('Error resetting password:', error);

			if (isZodError(error)) {
				return res.status(400).json({ success: false, error: 'Validation error', details: error.issues });
			}

			if (
				error instanceof Error &&
				(error.message === 'Invalid or expired token' ||
					error.message === 'User not found' ||
					error.message === 'You cannot reuse an old password')
			) {
				return res.status(400).json({ success: false, error: error.message });
			} else {
				return res.status(500).json({ success: false, error: 'Internal server error' });
			}
		}
	};
}
