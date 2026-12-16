import { AUTH_TOKEN_STORAGE_KEY, LOGIN_NEXT_QUERY, SESSION_EXPIRED_QUERY, safeReturnPath } from '../lib/auth';
import { Logger } from '@OpsiMate/shared';
import { Clock } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorAlert } from '../components/ErrorAlert';
import { Alert, AlertDescription } from '../components/ui/alert';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { useFormErrors } from '../hooks/useFormErrors';
import { apiRequest, EMAIL_STATUS_URL } from '../lib/api';
import { isPlaygroundMode } from '../lib/playground';
import { ROUTES } from '@/lib/routes';

const logger = new Logger('Login');

export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Please log in again.';

const Login: React.FC = () => {
	const [searchParams] = useSearchParams();
	// Sent here by an expired session (the token ran out, or the server refused it): say
	// so, rather than leaving the person to guess why they are looking at the login form,
	// and take them back to where they were once they sign in.
	const sessionExpired = searchParams.get(SESSION_EXPIRED_QUERY) === 'true';
	const returnTo = safeReturnPath(searchParams.get(LOGIN_NEXT_QUERY));
	// A username or an email; "@" tells them apart, server-side.
	const [identifier, setIdentifier] = useState('');
	const [password, setPassword] = useState('');
	const [loading, setLoading] = useState(false);
	const [emailEnabled, setEmailEnabled] = useState(false);
	const { generalError, clearErrors, handleApiResponse } = useFormErrors({
		showFieldErrors: false,
	});

	useEffect(() => {
		if (localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) && window.location.pathname === ROUTES.login) {
			window.location.href = ROUTES.home;
		}

		if (isPlaygroundMode()) {
			return;
		}

		const fetchEmailStatus = async () => {
			try {
				const res = await fetch(EMAIL_STATUS_URL);
				const data = await res.json();

				if (data.success) {
					setEmailEnabled(data.data.isEmailEnabled);
				} else {
					logger.error('Failed to fetch email status', data);
					setEmailEnabled(false);
				}
			} catch (err) {
				logger.error('Failed to fetch email status', err);
				setEmailEnabled(false);
			}
		};

		fetchEmailStatus();
	}, []);

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setLoading(true);
		clearErrors();

		try {
			const res = await apiRequest<{
				token: string;
				data: { user: { id: string; email: string; name: string } };
				error?: string;
			}>('/users/login', 'POST', { identifier, password });

			if (res.success) {
				const token = (res.data && res.data.token) || (typeof res.token === 'string' ? res.token : undefined);
				if (token) {
					localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
					window.location.href = returnTo;
				} else {
					logger.error('Login successful but no token received');
					handleApiResponse({
						success: false,
						error: 'Login successful but no token received',
					});
				}
			} else {
				handleApiResponse(res);
			}
		} catch {
			handleApiResponse({
				success: false,
				error: 'Network error. Please check your connection and try again.',
			});
		} finally {
			setLoading(false);
		}
	};

	return (
		<div className="min-h-screen flex items-center justify-center bg-background">
			<form
				onSubmit={handleSubmit}
				className="bg-card text-card-foreground border border-border p-8 rounded shadow-md w-80"
			>
				<h2 className="text-2xl font-bold mb-6 text-center text-foreground">Login</h2>
				{sessionExpired && (
					<Alert className="mb-4">
						<Clock className="h-4 w-4" />
						<AlertDescription>{SESSION_EXPIRED_MESSAGE}</AlertDescription>
					</Alert>
				)}
				<div className="mb-4">
					<Input
						type="text"
						placeholder="Username or email"
						aria-label="Username or email"
						autoComplete="username"
						value={identifier}
						onChange={(e) => setIdentifier(e.target.value)}
						required
					/>
				</div>
				<div className="mb-4">
					<Input
						type="password"
						placeholder="Password"
						value={password}
						onChange={(e) => setPassword(e.target.value)}
						required
					/>
				</div>
				{generalError && <ErrorAlert message={generalError} className="mb-4" />}
				<Button type="submit" className="w-full" disabled={loading}>
					{loading ? 'Logging in...' : 'Login'}
				</Button>
				<div className="mt-4 text-center">
					{emailEnabled && (
						<Link to={ROUTES.forgotPassword} className="text-primary hover:underline text-sm">
							Forgot password?
						</Link>
					)}
				</div>
			</form>
		</div>
	);
};

export default Login;
