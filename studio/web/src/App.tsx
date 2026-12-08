/** Shell: sidebar, top bar, page switch, and the sign-in gate. */
import { Suspense, lazy, useEffect, useState } from 'react';
import { useApp } from './lib/state';
import { Spinner, Toasts } from './components/ui';
import LoginPage from './pages/Login';
import DashboardPage from './pages/Dashboard';

const StudioPage = lazy(() => import('./pages/Studio'));
const BuilderPage = lazy(() => import('./pages/Builder'));
const WorkbenchPage = lazy(() => import('./pages/Workbench'));
const NetworkPage = lazy(() => import('./pages/NetworkLab'));
const CloudflarePage = lazy(() => import('./pages/Cloudflare'));
const ConnectionsPage = lazy(() => import('./pages/Connections'));
const AutomationsPage = lazy(() => import('./pages/Automations'));
const TemplatesPage = lazy(() => import('./pages/Templates'));
const SettingsPage = lazy(() => import('./pages/Settings'));

const NAV = [
  { id: 'dashboard', key: 'nav.dashboard', icon: '◉' },
  { id: 'studio', key: 'nav.studio', icon: '⌘' },
  { id: 'builder', key: 'nav.builder', icon: '⌗' },
  { id: 'workbench', key: 'nav.workbench', icon: '▤' },
  { id: 'network', key: 'nav.network', icon: '⇄' },
  { id: 'cloudflare', key: 'nav.cloudflare', icon: '☁' },
  { id: 'connections', key: 'nav.connections', icon: '⚿' },
  { id: 'automations', key: 'nav.automations', icon: '⏱' },
  { id: 'templates', key: 'nav.templates', icon: '❏' },
  { id: 'settings', key: 'nav.settings', icon: '⚙' },
];

const readHash = (): string => (window.location.hash.replace('#/', '').split('?')[0] || 'dashboard');

export const App = () => {
  const { user, loading, needsSetup, t, lang, signOut } = useApp();
  const [page, setPage] = useState(readHash);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onHash = () => setPage(readHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = (next: string) => {
    window.location.hash = `#/${next}`;
    setPage(next);
    setMenuOpen(false);
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label={t('common.loading')} />
      </div>
    );
  }

  if (!user) return <LoginPage />;

  const render = () => {
    switch (page) {
      case 'studio':
        return <StudioPage />;
      case 'builder':
        return <BuilderPage />;
      case 'workbench':
        return <WorkbenchPage />;
      case 'network':
        return <NetworkPage />;
      case 'cloudflare':
        return <CloudflarePage />;
      case 'connections':
        return <ConnectionsPage />;
      case 'automations':
        return <AutomationsPage />;
      case 'templates':
        return <TemplatesPage />;
      case 'settings':
        return <SettingsPage />;
      default:
        return <DashboardPage onNavigate={navigate} />;
    }
  };

  return (
    <div className="min-h-screen bg-ink text-text">
      <div className="flex min-h-screen">
        <aside
          className={`no-print fixed inset-y-0 z-40 w-60 shrink-0 border-e border-line bg-surface/95 p-3 backdrop-blur transition-transform lg:static lg:translate-x-0 ${
            menuOpen ? 'translate-x-0' : 'translate-x-full rtl:-translate-x-full lg:translate-x-0'
          }`}
        >
          <div className="mb-4 flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent/40 bg-accent/10 text-lg text-accent">∞</div>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold">{t('app.name')}</p>
              <p className="truncate text-[10px] text-muted">{t('app.edition')}</p>
            </div>
          </div>

          <nav className="space-y-0.5">
            {NAV.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors ${
                  page === item.id ? 'bg-accent/15 text-accent' : 'text-muted hover:bg-ink/60 hover:text-text'
                }`}
              >
                <span className="w-4 text-center opacity-80">{item.icon}</span>
                <span className="truncate">{t(item.key)}</span>
              </button>
            ))}
          </nav>

          <div className="mt-4 rounded-xl border border-line/70 bg-ink/50 p-2.5">
            <p className="truncate text-xs">{user.name}</p>
            <p className="truncate text-[10px] text-muted">{user.email}</p>
            <div className="mt-2 flex gap-1">
              <button type="button" onClick={() => navigate('settings')} className="rounded border border-line px-1.5 py-0.5 text-[10px] text-muted hover:text-text">
                {t('nav.settings')}
              </button>
              <button type="button" onClick={signOut} className="rounded border border-line px-1.5 py-0.5 text-[10px] text-muted hover:text-danger">
                {t('auth.signout')}
              </button>
            </div>
          </div>

          <p className="mt-3 text-center text-[10px] text-muted/60">
            {lang === 'fa' ? '۲۸ قالب · ۱۸ مولد · ۱۰ سینتکس' : '28 formats · 18 generators · 10 syntaxes'}
          </p>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="no-print sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-line bg-ink/85 px-3 py-2 backdrop-blur">
            <div className="flex items-center gap-2">
              <button type="button" className="rounded border border-line px-2 py-1 text-xs text-muted lg:hidden" onClick={() => setMenuOpen(!menuOpen)}>
                ☰
              </button>
              <span className="text-xs text-muted">{t(NAV.find((item) => item.id === page)?.key ?? 'nav.dashboard')}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="hidden text-[10px] text-muted sm:inline">{t('app.tagline')}</span>
              <button
                type="button"
                onClick={() => navigate('settings')}
                className="rounded-lg border border-line px-2 py-1 text-[11px] text-muted hover:border-accent/50 hover:text-accent"
                title={t('settings.theme')}
              >
                ◐
              </button>
            </div>
          </header>

          <main className="flex-1 p-3 sm:p-4">
            <Suspense fallback={<Spinner label={t('common.loading')} />}>{render()}</Suspense>
          </main>

          <footer className="no-print border-t border-line px-4 py-2 text-center text-[10px] text-muted/60">
            AMIN CONFIG STUDIO · Cloudflare Workers + D1 + KV + R2 + Workers AI ·{' '}
            {needsSetup ? 'setup pending' : lang === 'fa' ? 'همه چیز واقعی است' : 'everything is real'}
          </footer>
        </div>
      </div>
      <Toasts />
    </div>
  );
};

export default App;
