/**
 * Login page.
 * Handles the user sign-in form, form validation, and HTTP error feedback.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { KeyRound, User, Hotel, Loader2 } from 'lucide-react';
import toast, { Toaster } from 'react-hot-toast';

// Shared field classes (brief: h-10, rounded-lg, border-control, ink focus)
const FIELD_BASE =
  'w-full h-10 rounded-lg border border-control bg-surface pl-10 pr-3 text-sm text-ink placeholder:text-ink-faint outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-paper-100 disabled:text-paper-500';
const LABEL = 'mb-1.5 block text-xs font-medium text-ink-muted';

function formatWaitDuration(seconds) {
  if (!seconds || seconds <= 0) return null;
  if (seconds < 60) {
    return `${seconds} seconds`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minutes`;
}

function extractRateLimitMessage(err) {
  const retrySeconds = err?.retryAfterSeconds;
  const formattedWait = formatWaitDuration(retrySeconds);

  const detail = err?.response?.data?.errors?.detail;
  if (typeof detail === 'string' && detail.trim()) {
    return formattedWait ? `${detail} (approx. ${formattedWait})` : detail;
  }

  if (formattedWait) {
    return `Too many login attempts. Please try again in ${formattedWait}.`;
  }

  return 'Too many login attempts. Please wait a while and try again.';
}

const Login = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const { login } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (cooldownSeconds <= 0) return;

    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);

    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const isFormLocked = isSubmitting || cooldownSeconds > 0;

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (cooldownSeconds > 0) {
      const waitText = formatWaitDuration(cooldownSeconds);
      toast.error(`Please wait ${waitText} before trying again.`);
      return;
    }

    const cleanUsername = username.trim();
    const cleanPassword = password.trim();

    if (!cleanUsername || !cleanPassword) {
      toast.error('Please fill in all fields.');
      return;
    }

    setIsSubmitting(true);

    try {
      await login(cleanUsername, cleanPassword);
      setCooldownSeconds(0);
      toast.success('Login successful! Redirecting...');
      setTimeout(() => {
        navigate('/rack');
      }, 600);
    } catch (err) {
      const status = err.response?.status;
      let errorMsg = 'Invalid username or password!';

      if (status === 429) {
        if (err.retryAfterSeconds && err.retryAfterSeconds > 0) {
          setCooldownSeconds(err.retryAfterSeconds);
        }
        errorMsg = extractRateLimitMessage(err);
      } else if (status === 401) {
        errorMsg = 'Invalid username or password!';
      } else if (typeof err.response?.data?.detail === 'string') {
        if (err.response.data.detail.includes('No active account')) {
          errorMsg = 'Invalid username or password!';
        } else {
          errorMsg = err.response.data.detail;
        }
      } else if (Array.isArray(err.response?.data?.non_field_errors)) {
        errorMsg = err.response.data.non_field_errors[0];
      } else if (err.message && !err.response) {
        errorMsg = 'Could not connect to the server. Please check your internet connection.';
      }

      toast.error(errorMsg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex h-screen w-full items-center justify-center bg-canvas px-4">
      <Toaster
        position="top-right"
        toastOptions={{
          duration: 3500,
          style: {
            borderRadius: '10px',
            background: '#2E2A24',
            color: '#F8F5EF',
            fontSize: '13px',
            fontWeight: '500',
          },
        }}
      />

      <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-8 shadow-overlay">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-4 inline-flex size-12 items-center justify-center rounded-xl border border-line bg-sunken text-ink">
            <Hotel size={22} strokeWidth={1.75} />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Hotel PMS Core
          </h1>
          <span className="mt-2 block h-px w-8 bg-brass-600" aria-hidden="true" />
          <p className="mt-3 text-sm text-ink-muted">
            Please sign in with your authorized user credentials.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={LABEL}>Username</label>
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-ink-faint">
                <User size={16} strokeWidth={1.75} />
              </span>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. admin or jsmith"
                className={FIELD_BASE}
                disabled={isFormLocked}
                autoFocus
              />
            </div>
          </div>

          <div>
            <label className={LABEL}>Password</label>
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-ink-faint">
                <KeyRound size={16} strokeWidth={1.75} />
              </span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className={FIELD_BASE}
                disabled={isFormLocked}
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={isFormLocked}
            className="mt-2 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-ink text-sm font-medium text-paper-50 transition duration-150 motion-reduce:transition-none hover:bg-paper-800 disabled:cursor-not-allowed disabled:bg-paper-200 disabled:text-paper-500 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2
                  size={15}
                  strokeWidth={1.75}
                  className="animate-spin motion-reduce:animate-none"
                />
                Verifying...
              </>
            ) : cooldownSeconds > 0 ? (
              `Wait (${formatWaitDuration(cooldownSeconds)})`
            ) : (
              'Sign In'
            )}
          </button>
        </form>
      </div>
    </div>
  );
};

export default Login;