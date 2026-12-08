/** First-run setup and sign-in. One screen, two modes, honest error messages. */
import { useState } from 'react';
import { api, ApiError, type Settings, type User } from '../lib/api';
import { useApp } from '../lib/state';
import { Button, Card, Label, TextInput } from '../components/ui';

export const LoginPage = () => {
  const { needsSetup, signIn, t, notify, lang } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (needsSetup) {
        const response = await api.post<{ user: User; csrf: string }>('/api/auth/setup', { email, password, name });
        signIn(response.user, response.csrf);
        notify(t('auth.welcome'), 'ok');
      } else {
        const response = await api.post<{ user: User; csrf: string; settings: Settings }>('/api/auth/login', { email, password });
        signIn(response.user, response.csrf, response.settings);
        notify(`${t('auth.welcome')}, ${response.user.name}`, 'ok');
      }
    } catch (failure) {
      const message = failure instanceof ApiError ? failure.message : (failure as Error).message;
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid-bg flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md space-y-4">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-accent/40 bg-accent/10 text-2xl text-accent shadow-glow">∞</div>
          <h1 className="text-lg font-semibold">{t('app.name')}</h1>
          <p className="text-xs text-muted">{t('app.tagline')} · {t('app.edition')}</p>
        </div>

        <Card className="sheen">
          <h2 className="mb-1 text-sm font-semibold">{needsSetup ? t('auth.setupTitle') : t('auth.loginTitle')}</h2>
          <p className="mb-4 text-[11px] text-muted">{needsSetup ? t('auth.setupHint') : lang === 'fa' ? 'با همان حساب استودیو وارد شوید.' : 'Sign in with your studio account.'}</p>

          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {needsSetup && (
              <div>
                <Label>{t('auth.name')}</Label>
                <TextInput value={name} onChange={setName} placeholder="Amin" />
              </div>
            )}
            <div>
              <Label>{t('auth.email')}</Label>
              <TextInput value={email} onChange={setEmail} type="email" dir="ltr" placeholder="you@example.com" />
            </div>
            <div>
              <Label hint={<span className="text-[10px] text-muted/70">{needsSetup ? '≥ 10' : ''}</span>}>{t('auth.password')}</Label>
              <TextInput value={password} onChange={setPassword} type="password" dir="ltr" placeholder="••••••••••" />
            </div>

            {error && <div className="rounded-lg border border-danger/40 bg-danger/10 p-2 text-[11px] text-danger">{error}</div>}

            <Button type="submit" variant="primary" disabled={busy || !email || password.length < (needsSetup ? 10 : 1)} className="w-full">
              {busy ? t('common.loading') : needsSetup ? t('auth.createOwner') : t('auth.signin')}
            </Button>
          </form>
        </Card>

        <p className="text-center text-[10px] text-muted/70">
          {lang === 'fa'
            ? 'گذرواژه با PBKDF2 ذخیره می‌شود؛ نشست‌ها کوکی HttpOnly با توکن CSRF دارند.'
            : 'Passwords are hashed with PBKDF2; sessions are HttpOnly cookies with a CSRF token.'}
        </p>
      </div>
    </div>
  );
};

export default LoginPage;
