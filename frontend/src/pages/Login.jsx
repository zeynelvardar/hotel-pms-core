/**
 * Login Sayfası
 * Kullanıcı giriş formunu, form doğrulamasını ve HTTP hata geri bildirimlerini yönetir.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { KeyRound, User, Hotel, Loader2 } from 'lucide-react';
import toast, { Toaster } from 'react-hot-toast';

// Ortak alan sınıfları (brief: h-10, rounded-lg, border-control, mürekkep focus)
const FIELD_BASE =
  'w-full h-10 rounded-lg border border-control bg-surface pl-10 pr-3 text-sm text-ink placeholder:text-ink-faint outline-none transition duration-150 motion-reduce:transition-none focus:border-ink focus:ring-1 focus:ring-ink disabled:bg-paper-100 disabled:text-paper-500';
const LABEL = 'mb-1.5 block text-xs font-medium text-ink-muted';

function formatWaitDuration(seconds) {
  if (!seconds || seconds <= 0) return null;
  if (seconds < 60) {
    return `${seconds} saniye`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} dakika`;
}

function extractRateLimitMessage(err) {
  const retrySeconds = err?.retryAfterSeconds;
  const formattedWait = formatWaitDuration(retrySeconds);

  const detail = err?.response?.data?.errors?.detail;
  if (typeof detail === 'string' && detail.trim()) {
    return formattedWait ? `${detail} (Yaklaşık ${formattedWait})` : detail;
  }

  if (formattedWait) {
    return `Çok fazla giriş denemesi yapıldı. Lütfen ${formattedWait} sonra tekrar deneyin.`;
  }

  return 'Çok fazla giriş denemesi yapıldı. Lütfen bir süre bekleyip tekrar deneyin.';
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
      toast.error(`Lütfen ${waitText} bekledikten sonra tekrar deneyin.`);
      return;
    }

    const cleanUsername = username.trim();
    const cleanPassword = password.trim();

    if (!cleanUsername || !cleanPassword) {
      toast.error('Lütfen tüm alanları doldurun.');
      return;
    }

    setIsSubmitting(true);

    try {
      await login(cleanUsername, cleanPassword);
      setCooldownSeconds(0);
      toast.success('Giriş başarılı! Yönlendiriliyorsunuz...');
      setTimeout(() => {
        navigate('/rack');
      }, 600);
    } catch (err) {
      const status = err.response?.status;
      let errorMsg = 'Kullanıcı adı veya şifre hatalı!';

      if (status === 429) {
        if (err.retryAfterSeconds && err.retryAfterSeconds > 0) {
          setCooldownSeconds(err.retryAfterSeconds);
        }
        errorMsg = extractRateLimitMessage(err);
      } else if (status === 401) {
        errorMsg = 'Kullanıcı adı veya şifre hatalı!';
      } else if (typeof err.response?.data?.detail === 'string') {
        if (err.response.data.detail.includes('No active account')) {
          errorMsg = 'Kullanıcı adı veya şifre hatalı!';
        } else {
          errorMsg = err.response.data.detail;
        }
      } else if (Array.isArray(err.response?.data?.non_field_errors)) {
        errorMsg = err.response.data.non_field_errors[0];
      } else if (err.message && !err.response) {
        errorMsg = 'Sunucuya bağlanılamadı. Lütfen internet bağlantınızı kontrol edin.';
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
            Lütfen yetkili kullanıcı bilgilerinizle giriş yapın.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className={LABEL}>Kullanıcı Adı</label>
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-ink-faint">
                <User size={16} strokeWidth={1.75} />
              </span>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="örn: admin veya recep"
                className={FIELD_BASE}
                disabled={isFormLocked}
                autoFocus
              />
            </div>
          </div>

          <div>
            <label className={LABEL}>Şifre</label>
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
                Doğrulanıyor...
              </>
            ) : cooldownSeconds > 0 ? (
              `Bekleyin (${formatWaitDuration(cooldownSeconds)})`
            ) : (
              'Sisteme Giriş Yap'
            )}
          </button>
        </form>
      </div>
    </div>
  );
};

export default Login;