/** Connection profiles. The API redacts secrets by default; revealing is an explicit per-click choice. */
import { useEffect, useState } from 'react';
import { api, type Profile } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, EmptyState, Label, Modal, Select, Spinner, TextArea, TextInput } from '../components/ui';

const KINDS = ['wireguard', 'openvpn', 'ssh', 'socks5', 'http-proxy', 'tls', 'dns', 'reverse-proxy'];

const TEMPLATES: Record<string, string> = {
  wireguard: '[Interface]\nAddress = 10.66.66.2/32\nPrivateKey = <CLIENT_PRIVATE_KEY>\nDNS = 1.1.1.1\n\n[Peer]\nPublicKey = <SERVER_PUBLIC_KEY>\nPresharedKey = <PRESHARED_KEY>\nEndpoint = vpn.example.com:51820\nAllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n',
  openvpn: 'client\ndev tun\nproto udp\nremote vpn.example.com 1194\nresolv-retry infinite\nnobind\npersist-key\npersist-tun\nremote-cert-tls server\nauth SHA256\ntls-version-min 1.2\nverb 3\n<ca>\n-----BEGIN CERTIFICATE-----\n<CA_CERTIFICATE>\n-----END CERTIFICATE-----\n</ca>\n',
  ssh: 'Host app\n  HostName 203.0.113.10\n  User deploy\n  Port 22\n  IdentityFile ~/.ssh/id_ed25519\n  IdentitiesOnly yes\n  ServerAliveInterval 30\n  StrictHostKeyChecking accept-new\n',
  socks5: 'socks5 127.0.0.1 1080\n# username/password authentication (optional)\n# socks5 127.0.0.1 1080 user pass\n',
  'http-proxy': 'https_proxy=http://127.0.0.1:8080\nhttp_proxy=http://127.0.0.1:8080\nno_proxy=localhost,127.0.0.1,.internal\n',
  tls: 'tls_min_version: "1.2"\ntls_max_version: "1.3"\ncipher_suites:\n  - TLS_AES_256_GCM_SHA384\n  - TLS_CHACHA20_POLY1305_SHA256\nprefer_server_ciphers: false\nstapling: true\nhsts_max_age: 31536000\n',
  dns: 'nameserver 1.1.1.1\nnameserver 9.9.9.9\noptions edns0 trust-ad\nsearch internal.example.com\n',
  'reverse-proxy': 'upstream app {\n  server 10.0.0.11:8080 max_fails=3 fail_timeout=10s;\n  server 10.0.0.12:8080 max_fails=3 fail_timeout=10s;\n  keepalive 32;\n}\nserver {\n  listen 443 ssl;\n  http2 on;\n  location / { proxy_pass http://app; proxy_next_upstream error timeout http_502; }\n}\n',
};

export const ConnectionsPage = () => {
  const { t, notify, lang } = useApp();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [pending, setPending] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Profile | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('wireguard');
  const [body, setBody] = useState('');
  const [revealed, setRevealed] = useState<Record<number, string>>({});

  const load = async () => {
    setPending(true);
    try {
      const response = await api.get<{ profiles: Profile[] }>('/api/profiles');
      setProfiles(response.profiles);
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setPending(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    try {
      if (editing) await api.put(`/api/profiles/${editing.id}`, { name, body });
      else await api.post('/api/profiles', { name, kind, body });
      notify(t('toast.saved'), 'ok');
      setOpen(false);
      setEditing(null);
      setName('');
      setBody('');
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const reveal = async (profile: Profile) => {
    if (revealed[profile.id]) {
      setRevealed((current) => {
        const next = { ...current };
        delete next[profile.id];
        return next;
      });
      return;
    }
    try {
      const response = await api.get<{ profile: Profile }>(`/api/profiles/${profile.id}?raw=1`);
      setRevealed((current) => ({ ...current, [profile.id]: response.profile.body }));
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const remove = async (profile: Profile) => {
    if (!window.confirm(t('common.confirmDelete'))) return;
    try {
      await api.del(`/api/profiles/${profile.id}`);
      notify(t('toast.deleted'), 'ok');
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t('connections.title')}</h1>
          <p className="text-xs text-muted">{t('connections.subtitle')}</p>
        </div>
        <Button
          variant="primary"
          onClick={() => {
            setEditing(null);
            setName('');
            setKind('wireguard');
            setBody(TEMPLATES.wireguard);
            setOpen(true);
          }}
        >
          + {t('connections.new')}
        </Button>
      </header>

      {pending ? (
        <Spinner label={t('common.loading')} />
      ) : profiles.length === 0 ? (
        <EmptyState title={t('common.empty')} hint={lang === 'fa' ? 'یک پروفایل بسازید؛ محتوا ذخیره می‌شود و رازها در نمایش پوشانده می‌شوند.' : 'Create a profile; the body is stored and secrets are masked when displayed.'} />
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {profiles.map((profile) => (
            <Card
              key={profile.id}
              title={profile.name}
              subtitle={`${profile.kind} · ${new Date(profile.updated_at).toLocaleString(lang === 'fa' ? 'fa-IR' : 'en-GB')}`}
              action={
                <div className="flex gap-1">
                  <Badge tone={profile.secrets ? 'warn' : 'muted'}>{profile.secrets ?? 0} {t('connections.secrets')}</Badge>
                </div>
              }
            >
              <pre className="mono max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line/60 bg-ink/50 p-2 text-[11px] text-text">
                {revealed[profile.id] ?? profile.body}
              </pre>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => reveal(profile)}>
                  {revealed[profile.id] ? t('connections.redacted') : t('connections.reveal')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditing(profile);
                    setName(profile.name);
                    setKind(profile.kind);
                    setBody(revealed[profile.id] ?? profile.body);
                    setOpen(true);
                  }}
                >
                  {t('common.edit')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => remove(profile)}>
                  {t('common.delete')}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? t('common.edit') : t('connections.new')} wide>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label>{t('common.name')}</Label>
              <TextInput value={name} onChange={setName} placeholder="office wireguard" />
            </div>
            <div>
              <Label>{t('connections.kind')}</Label>
              <Select
                value={kind}
                disabled={Boolean(editing)}
                onChange={(next) => {
                  setKind(next);
                  if (!editing) setBody(TEMPLATES[next] ?? '');
                }}
                options={KINDS.map((entry) => ({ value: entry, label: entry }))}
              />
            </div>
          </div>
          <div>
            <Label hint={<span className="text-[10px] text-muted/70">{lang === 'fa' ? 'رازها در نمایش پوشانده می‌شوند' : 'secrets are masked on display'}</span>}>{t('connections.body')}</Label>
            <TextArea mono dir="ltr" rows={12} value={body} onChange={setBody} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" disabled={!name.trim() || !body.trim()} onClick={save}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default ConnectionsPage;
