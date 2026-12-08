/** Application state: who is signed in, the theme, the language and the toast queue. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError, setCsrf, type Settings, type User } from './api';
import { translate, type Lang } from '../i18n';

export type Toast = { id: number; kind: 'ok' | 'error' | 'info'; message: string };

export const THEMES = [
  { id: 'midnight', label: 'Midnight', labelFa: 'نیمه‌شب' },
  { id: 'amoled', label: 'AMOLED', labelFa: 'آمولد' },
  { id: 'cyberpunk', label: 'Cyberpunk', labelFa: 'سایبرپانک' },
  { id: 'neon', label: 'Neon', labelFa: 'نئون' },
  { id: 'graphite', label: 'Graphite', labelFa: 'گرافیت' },
  { id: 'arctic', label: 'Arctic', labelFa: 'قطبی' },
] as const;

type AppState = {
  user: User | null;
  settings: Settings;
  loading: boolean;
  needsSetup: boolean;
  lang: Lang;
  t: (key: string) => string;
  toasts: Toast[];
  notify: (message: string, kind?: Toast['kind']) => void;
  dismiss: (id: number) => void;
  signIn: (user: User, csrf: string | null, settings?: Settings) => void;
  signOut: () => Promise<void>;
  reload: () => Promise<void>;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
};

const DEFAULT_SETTINGS: Settings = { theme: { preset: 'midnight', accent: '#22d3ee' }, lang: 'fa', density: 'comfortable', sidebar: 'right', widgets: [] };

const AppContext = createContext<AppState | null>(null);

export const useApp = (): AppState => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used inside <AppProvider>');
  return context;
};

export const AppProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const lang: Lang = settings.lang === 'en' ? 'en' : 'fa';
  const t = useCallback((key: string) => translate(lang, key), [lang]);

  const notify = useCallback((message: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current.slice(-3), { id, kind, message }]);
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 4200);
  }, []);

  const dismiss = useCallback((id: number) => setToasts((current) => current.filter((toast) => toast.id !== id)), []);

  const reload = useCallback(async () => {
    try {
      const status = await api.get<{ needsSetup: boolean }>('/api/auth/status');
      setNeedsSetup(status.needsSetup);
      if (status.needsSetup) {
        setUser(null);
        setLoading(false);
        return;
      }
      const me = await api.get<{ user: User; csrf: string | null; settings: Settings }>('/api/auth/me');
      setUser(me.user);
      setCsrf(me.csrf);
      if (me.settings) setSettings({ ...DEFAULT_SETTINGS, ...me.settings });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setUser(null);
        setCsrf('');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  // the theme, language and direction live on <html> so the whole document follows, including the Monaco editor
  useEffect(() => {
    const root = document.documentElement;
    const preset = settings.theme?.preset && settings.theme.preset !== 'custom' ? settings.theme.preset : 'midnight';
    root.dataset.theme = preset;
    const accent = settings.theme?.accent;
    if (accent && /^#[0-9a-f]{3,8}$/i.test(accent)) {
      const hex = accent.length === 4 ? `#${accent[1]}${accent[1]}${accent[2]}${accent[2]}${accent[3]}${accent[3]}` : accent;
      const [r, g, b] = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
      root.style.setProperty('--accent', `${r} ${g} ${b}`);
    } else {
      root.style.removeProperty('--accent');
    }
    root.lang = lang;
    root.dir = lang === 'fa' ? 'rtl' : 'ltr';
    document.title = lang === 'fa' ? 'استودیو کانفیگ امین' : 'AMIN CONFIG STUDIO';
  }, [settings, lang]);

  const signIn = useCallback((nextUser: User, csrf: string | null, nextSettings?: Settings) => {
    setUser(nextUser);
    setCsrf(csrf);
    if (nextSettings) setSettings({ ...DEFAULT_SETTINGS, ...nextSettings });
    setNeedsSetup(false);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      // a failed logout still clears the client
    }
    setUser(null);
    setCsrf('');
    setSettings(DEFAULT_SETTINGS);
  }, []);

  const saveSettings = useCallback(async (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    await api.put('/api/auth/settings', next);
  }, [settings]);

  const value = useMemo<AppState>(() => ({
    user,
    settings,
    loading,
    needsSetup,
    lang,
    t,
    toasts,
    notify,
    dismiss,
    signIn,
    signOut,
    reload,
    saveSettings,
  }), [user, settings, loading, needsSetup, lang, t, toasts, notify, dismiss, signIn, signOut, reload, saveSettings]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};
