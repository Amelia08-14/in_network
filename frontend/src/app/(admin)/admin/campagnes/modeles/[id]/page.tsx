'use client';

import { use, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, RotateCcw, Save, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ErrorNote, errorMessage, Field, PageTitle, Pill } from '@/components/admin/crm-ui';
import { BlocksEditor, FormattingHelp } from '@/components/admin/campaigns/BlocksEditor';
import { EmailPreview } from '@/components/admin/campaigns/EmailPreview';
import { api } from '@/lib/admin-api';
import type { EmailBlock, EmailTemplate } from '@/types/campaigns';

// Modification d'un modèle (y compris les modèles fournis : le « Standard »
// porte la charte, chacun peut l'adapter ; « Rétablir » le remet d'origine).
export default function TemplateEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: template } = useQuery({
    queryKey: ['campaign-template', id],
    queryFn: () => api.get<{ data: EmailTemplate }>(`/api/admin/crm/campaigns/templates/${id}`).then((r) => r.data),
  });
  if (!template) return <p className="text-sm text-ink-500">Chargement…</p>;
  // Rechargé (clé) après « Rétablir l'original ».
  return <TemplateEditor key={template.updatedAt} template={template} />;
}

function TemplateEditor({ template }: { template: EmailTemplate }) {
  const id = template.id;
  const router = useRouter();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<{ name: string; description: string; subject: string; blocks: EmailBlock[] }>({
    name: template.name,
    description: template.description ?? '',
    subject: template.subject,
    blocks: template.blocks,
  });
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => api.patch(`/api/admin/crm/campaigns/templates/${id}`, form),
    onMutate: () => {
      setError(null);
      setMessage(null);
    },
    onSuccess: () => {
      setMessage('Modèle enregistré.');
      queryClient.invalidateQueries({ queryKey: ['campaign-templates'] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const restore = useMutation({
    mutationFn: () => api.post(`/api/admin/crm/campaigns/templates/${id}/restore`),
    onSuccess: () => {
      setMessage('Modèle rétabli tel que fourni.');
      queryClient.invalidateQueries({ queryKey: ['campaign-template', id] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ data: { to: string } }>('/api/admin/crm/campaigns/test', { subject: form.subject, blocks: form.blocks }).then((r) => r.data),
    onMutate: () => {
      setError(null);
      setMessage(null);
    },
    onSuccess: (r) => setMessage(`E-mail de test envoyé à ${r.to}.`),
    onError: (err) => setError(errorMessage(err)),
  });
  const use_ = useMutation({
    mutationFn: async () => {
      await api.patch(`/api/admin/crm/campaigns/templates/${id}`, form);
      return api.post<{ data: { id: string } }>('/api/admin/crm/campaigns', { templateId: id }).then((r) => r.data);
    },
    onSuccess: (c) => router.push(`/admin/campagnes/${c.id}`),
    onError: (err) => setError(errorMessage(err)),
  });

  return (
    <div className="space-y-6">
      <Link href="/admin/campagnes" className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900">
        <ArrowLeft className="h-4 w-4" /> Campagnes e-mailing
      </Link>
      <PageTitle
        hue="orange"
        title={`Modèle : ${template.name}`}
        description="Les modifications servent aux prochaines campagnes créées à partir de ce modèle."
        actions={
          <>
            {template.builtIn && (
              <Button variant="ghost" size="sm" onClick={() => window.confirm('Remettre ce modèle tel qu’il était fourni ? Vos modifications seront perdues.') && restore.mutate()}>
                <RotateCcw className="h-4 w-4" /> Rétablir l’original
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => test.mutate()} disabled={test.isPending}>
              <Send className="h-4 w-4" /> M’envoyer un test
            </Button>
            <Button variant="secondary" size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
              <Save className="h-4 w-4" /> Enregistrer
            </Button>
            <Button size="sm" onClick={() => use_.mutate()} disabled={use_.isPending}>
              Créer une campagne
            </Button>
          </>
        }
      />
      {template.builtIn && <Pill tone="orange">Modèle fourni par IN NETWORK — modifiable</Pill>}
      <ErrorNote message={error} />
      {message && <p role="status" className="rounded-xl bg-green-50 px-4 py-2 text-sm font-semibold text-green-800">{message}</p>}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,620px)]">
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Nom du modèle" htmlFor="tpl-name">
              <Input id="tpl-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="Objet de l’e-mail" htmlFor="tpl-subject">
              <Input id="tpl-subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
            </Field>
          </div>
          <Field label="À quoi sert ce modèle (pour l’équipe)" htmlFor="tpl-desc">
            <Textarea id="tpl-desc" rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <FormattingHelp />
          <BlocksEditor blocks={form.blocks} onChange={(blocks) => setForm({ ...form, blocks })} />
        </div>
        <div className="xl:sticky xl:top-6 xl:self-start">
          <EmailPreview subject={form.subject} blocks={form.blocks} />
        </div>
      </div>
    </div>
  );
}
