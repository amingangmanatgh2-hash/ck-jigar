/** Marketplace: browse the seeded templates, read the file, install it as a configuration. */
import { useEffect, useState } from 'react';
import { api, type Template } from '../lib/api';
import { useApp } from '../lib/state';
import { Badge, Button, Card, CodeBlock, EmptyState, Label, Modal, Select, Spinner, TextArea, TextInput } from '../components/ui';

const CATEGORIES = ['network', 'cloudflare', 'devops', 'security', 'data'];

export const TemplatesPage = () => {
  const { t, notify, lang } = useApp();
  const [items, setItems] = useState<Template[]>([]);
  const [pending, setPending] = useState(true);
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [preview, setPreview] = useState<{ template: Template & { body: string } } | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newFormat, setNewFormat] = useState('json');
  const [newCategory, setNewCategory] = useState('data');
  const [newBody, setNewBody] = useState('');
  const [newTags, setNewTags] = useState('');
  const [formats, setFormats] = useState<string[]>([]);

  const load = async () => {
    setPending(true);
    try {
      const query = new URLSearchParams();
      if (category) query.set('category', category);
      if (search) query.set('q', search);
      const response = await api.get<{ templates: Template[] }>(`/api/templates?${query.toString()}`);
      setItems(response.templates);
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setPending(false);
    }
  };

  useEffect(() => {
    void load();
    api.get<{ formats: { id: string }[] }>('/api/formats').then((response) => setFormats(response.formats.map((format) => format.id))).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, search]);

  const install = async (template: Template) => {
    try {
      await api.post(`/api/templates/${template.slug}/install`, {});
      notify(`${t('templates.installed')}: ${template.name}`, 'ok');
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  const openPreview = async (template: Template) => {
    try {
      const response = await api.get<{ template: Template & { body: string } }>(`/api/templates/${template.slug}`);
      setPreview(response);
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{t('templates.title')}</h1>
          <p className="text-xs text-muted">{t('templates.subtitle')}</p>
        </div>
        <Button onClick={() => setPublishOpen(true)}>+ {t('templates.publish')}</Button>
      </header>

      <div className="flex flex-wrap gap-2">
        <div className="w-40">
          <Select value={category} onChange={setCategory} options={[{ value: '', label: t('common.all') }, ...CATEGORIES.map((entry) => ({ value: entry, label: entry }))]} />
        </div>
        <div className="min-w-[220px] flex-1">
          <TextInput value={search} onChange={setSearch} placeholder={t('common.search')} />
        </div>
      </div>

      {pending ? (
        <Spinner label={t('common.loading')} />
      ) : items.length === 0 ? (
        <EmptyState title={t('common.empty')} />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {items.map((template) => (
            <Card key={template.id} title={template.name} subtitle={template.description}>
              <div className="mb-2 flex flex-wrap gap-1">
                <Badge tone="accent">{template.format}</Badge>
                <Badge>{template.category}</Badge>
                {template.tags.slice(0, 3).map((tag) => (
                  <Badge key={tag}>{tag}</Badge>
                ))}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-muted">{template.downloads} {t('templates.downloads')}</span>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => openPreview(template)}>
                    {t('common.preview')}
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => install(template)}>
                    {t('templates.install')}
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.template.name ?? ''} wide>
        {preview && (
          <div className="space-y-2">
            <p className="text-[11px] text-muted">{preview.template.description}</p>
            <CodeBlock text={preview.template.body} maxHeight={420} />
            <div className="flex justify-end">
              <Button
                variant="primary"
                onClick={async () => {
                  await install(preview.template);
                  setPreview(null);
                }}
              >
                {t('templates.install')}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={publishOpen} onClose={() => setPublishOpen(false)} title={t('templates.publish')} wide>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label>{t('common.name')}</Label>
              <TextInput value={newName} onChange={setNewName} />
            </div>
            <div>
              <Label>{t('common.format')}</Label>
              <Select value={newFormat} onChange={setNewFormat} options={formats.map((format) => ({ value: format, label: format }))} />
            </div>
            <div>
              <Label>category</Label>
              <Select value={newCategory} onChange={setNewCategory} options={CATEGORIES.map((entry) => ({ value: entry, label: entry }))} />
            </div>
          </div>
          <div>
            <Label>{lang === 'fa' ? 'برچسب‌ها (با کاما)' : 'tags (comma separated)'}</Label>
            <TextInput value={newTags} onChange={setNewTags} placeholder="nginx, tls" />
          </div>
          <div>
            <Label>body</Label>
            <TextArea mono dir="ltr" rows={10} value={newBody} onChange={setNewBody} />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPublishOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!newName.trim() || !newBody.trim()}
              onClick={async () => {
                try {
                  await api.post('/api/templates', {
                    name: newName,
                    format: newFormat,
                    category: newCategory,
                    body: newBody,
                    tags: newTags.split(',').map((entry) => entry.trim()).filter(Boolean),
                  });
                  notify(t('toast.created'), 'ok');
                  setPublishOpen(false);
                  setNewName('');
                  setNewBody('');
                  await load();
                } catch (error) {
                  notify((error as Error).message, 'error');
                }
              }}
            >
              {t('common.create')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default TemplatesPage;
