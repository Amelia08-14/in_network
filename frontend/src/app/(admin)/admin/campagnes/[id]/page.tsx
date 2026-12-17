'use client';

import { use, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Copy, Pause, Play, Save, Send, Trash2, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Modal } from '@/components/ui/modal';
import { ErrorNote, errorMessage, Field, PageTitle, Pill } from '@/components/admin/crm-ui';
import { BlocksEditor, FormattingHelp } from '@/components/admin/campaigns/BlocksEditor';
import { EmailPreview } from '@/components/admin/campaigns/EmailPreview';
import { api } from '@/lib/admin-api';
import { dateTimeFr } from '@/lib/crm';
import { cn } from '@/lib/utils';
import { CAMPAIGN_STATUS, type AudienceKey, type CampaignDetail, type CampaignRecipientsPreview, type EmailBlock } from '@/types/campaigns';

const RECIPIENT_STATUS = {
  PENDING: { label: 'En attente', tone: 'gray' },
  SENT: { label: 'Envoyé', tone: 'green' },
  FAILED: { label: 'Échec', tone: 'red' },
  SKIPPED: { label: 'Ignoré', tone: 'amber' },
} as const;

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('fr-FR')} ${n > 1 ? many : one}`;

function Recipients({ campaign, onChanged }: { campaign: CampaignDetail; onChanged: () => void }) {
  const queryClient = useQueryClient();
  const [extra, setExtra] = useState(campaign.extraEmails ?? '');
  const [filter, setFilter] = useState('');
  const { data, isFetching } = useQuery({
    queryKey: ['campaign-recipients', campaign.id],
    queryFn: () => api.get<{ data: CampaignRecipientsPreview }>(`/api/admin/crm/campaigns/${campaign.id}/recipients`).then((r) => r.data),
  });
  const patch = useMutation({
    mutationFn: (body: { audiences?: AudienceKey[]; extraEmails?: string; excludedEmails?: string[] }) => api.patch(`/api/admin/crm/campaigns/${campaign.id}`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['campaign-recipients', campaign.id] });
      onChanged();
    },
  });
  const excluded = useMemo(() => new Set(campaign.excludedEmails), [campaign.excludedEmails]);
  const toggleAudience = (key: AudienceKey) =>
    patch.mutate({ audiences: campaign.audiences.includes(key) ? campaign.audiences.filter((a) => a !== key) : [...campaign.audiences, key] });
  const toggleEmail = (email: string) => {
    const next = new Set(excluded);
    if (next.has(email)) next.delete(email);
    else next.add(email);
    patch.mutate({ excludedEmails: [...next] });
  };
  const list = (data?.recipients ?? []).filter((r) => !filter || `${r.email} ${r.name ?? ''} ${r.company ?? ''}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <section aria-labelledby="recipients-title" className="space-y-4 rounded-2xl border border-ink-900/10 bg-white p-5 shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="recipients-title" className="flex items-center gap-2 font-heading text-lg font-bold text-ink-900">
          <Users className="h-5 w-5" /> Destinataires
        </h2>
        <Pill tone="blue">{data ? plural(data.selectedCount, 'destinataire') : '…'}</Pill>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {(data?.audiences ?? []).map((a) => (
          <label key={a.key} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-3', campaign.audiences.includes(a.key) ? 'border-brand-orange bg-brand-orange/5' : 'border-ink-900/10')}>
            <input type="checkbox" className="mt-1" checked={campaign.audiences.includes(a.key)} onChange={() => toggleAudience(a.key)} disabled={patch.isPending} />
            <span>
              <span className="block text-sm font-semibold text-ink-900">
                {a.label} <span className="font-normal text-ink-500">· {plural(a.count, 'adresse')}</span>
              </span>
              <span className="block text-xs text-ink-500">{a.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <Field label="Autres adresses (une par ligne, ex. « Nom <adresse@exemple.dz> »)" htmlFor="extra-emails">
        <Textarea id="extra-emails" rows={3} value={extra} onChange={(e) => setExtra(e.target.value)} onBlur={() => extra !== (campaign.extraEmails ?? '') && patch.mutate({ extraEmails: extra })} placeholder={'contact@entreprise.dz\nAmina Saidi <amina@exemple.com>'} />
      </Field>
      {!!data?.invalid.length && (
        <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> Adresses non reconnues, ignorées : {data.invalid.join(', ')}
        </p>
      )}
      {!!data?.skipped.length && <p className="text-xs text-ink-500">{plural(data.skipped.length, 'adresse désinscrite', 'adresses désinscrites')} : elles ne recevront rien.</p>}

      <details className="rounded-xl border border-ink-900/10" open={Boolean(data && data.recipients.length <= 40)}>
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-ink-900">
          Voir la liste {isFetching && <span className="font-normal text-ink-500">· mise à jour…</span>}
        </summary>
        <div className="border-t border-ink-900/8 p-3">
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Chercher un nom, une société, une adresse" className="mb-2 h-9" />
          <p className="mb-2 text-xs text-ink-500">Décochez une adresse pour ne pas lui écrire.</p>
          <ul className="max-h-80 divide-y divide-ink-900/8 overflow-y-auto text-sm">
            {list.map((r) => (
              <li key={r.email} className="flex items-center gap-3 py-2">
                <input type="checkbox" checked={!r.excluded} onChange={() => toggleEmail(r.email)} aria-label={`Écrire à ${r.email}`} />
                <span className="min-w-0 flex-1">
                  <span className={cn('block truncate font-medium', r.excluded ? 'text-ink-400 line-through' : 'text-ink-900')}>
                    {r.company || r.name || r.email}
                    {r.company && r.name && <span className="font-normal text-ink-500"> · {r.name}</span>}
                  </span>
                  <span className="block truncate text-xs text-ink-500">{r.email}</span>
                </span>
                <span className="hidden text-xs text-ink-400 sm:block">{r.source}</span>
              </li>
            ))}
            {!list.length && <li className="py-3 text-ink-500">Aucun destinataire.</li>}
          </ul>
        </div>
      </details>
    </section>
  );
}

function SendingReport({ campaign }: { campaign: CampaignDetail }) {
  const { stats } = campaign;
  const done = stats.sent + stats.failed + stats.skipped;
  const percent = stats.total ? Math.round((done / stats.total) * 100) : 0;
  return (
    <section className="space-y-4 rounded-2xl border border-ink-900/10 bg-white p-5 shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-heading text-lg font-bold text-ink-900">Suivi de l’envoi</h2>
        <p className="text-sm text-ink-600">
          {campaign.startedAt && `Lancée le ${dateTimeFr(campaign.startedAt)}`}
          {campaign.sentBy && ` par ${campaign.sentBy}`}
          {campaign.finishedAt && ` · terminée le ${dateTimeFr(campaign.finishedAt)}`}
        </p>
      </div>
      <div>
        <div className="h-3 overflow-hidden rounded-full bg-ink-900/8">
          <div className={cn('h-full rounded-full transition-all', campaign.status === 'STOPPED' ? 'bg-orange-400' : 'bg-green-600')} style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-2 flex flex-wrap gap-x-4 text-sm text-ink-700">
          <span><strong>{stats.sent}</strong> envoyé{stats.sent > 1 ? 's' : ''}</span>
          <span><strong>{stats.pending}</strong> en attente</span>
          {stats.failed > 0 && <span className="font-semibold text-red-700">{stats.failed} échec{stats.failed > 1 ? 's' : ''}</span>}
          {stats.skipped > 0 && <span>{stats.skipped} ignoré{stats.skipped > 1 ? 's' : ''} (désinscrits)</span>}
          <span className="text-ink-500">sur {stats.total}</span>
        </p>
        {campaign.status === 'SENDING' && <p className="mt-1 text-xs text-ink-500">Un e-mail toutes les 3 secondes environ, pour ne pas être classé en spam. Vous pouvez quitter cette page : l’envoi continue.</p>}
      </div>
      {campaign.stoppedReason && <p className="rounded-xl bg-orange-50 px-3 py-2 text-sm text-orange-900">{campaign.stoppedReason}</p>}
      <div className="max-h-[28rem] overflow-y-auto rounded-xl border border-ink-900/8">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-ink-900/8">
            {campaign.recipients.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-2">
                  {r.leadId ? (
                    <Link href={`/admin/crm/leads/${r.leadId}`} className="font-medium text-ink-900 hover:underline">{r.company || r.name || r.email}</Link>
                  ) : (
                    <span className="font-medium text-ink-900">{r.company || r.name || r.email}</span>
                  )}
                  <span className="block text-xs text-ink-500">{r.email}</span>
                  {r.error && <span className="block text-xs text-red-700">{r.error}</span>}
                </td>
                <td className="px-3 py-2 text-right">
                  <Pill tone={RECIPIENT_STATUS[r.status].tone}>{RECIPIENT_STATUS[r.status].label}</Pill>
                  {r.sentAt && <span className="block text-xs text-ink-500">{dateTimeFr(r.sentAt)}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: campaign } = useQuery({
    queryKey: ['campaign', id],
    queryFn: () => api.get<{ data: CampaignDetail }>(`/api/admin/crm/campaigns/${id}`).then((r) => r.data),
    refetchInterval: (query) => (query.state.data?.status === 'SENDING' ? 3_000 : false),
  });
  if (!campaign) return <p className="text-sm text-ink-500">Chargement…</p>;
  return <CampaignEditor key={campaign.id} campaign={campaign} />;
}

function CampaignEditor({ campaign }: { campaign: CampaignDetail }) {
  const id = campaign.id;
  const router = useRouter();
  const queryClient = useQueryClient();
  const [content, setContent] = useState<{ name: string; subject: string; blocks: EmailBlock[] }>({ name: campaign.name, subject: campaign.subject, blocks: campaign.blocks });
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: recipients } = useQuery({
    queryKey: ['campaign-recipients', id],
    queryFn: () => api.get<{ data: CampaignRecipientsPreview }>(`/api/admin/crm/campaigns/${id}/recipients`).then((r) => r.data),
    enabled: campaign.status === 'DRAFT',
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['campaign', id] });
  const reset = () => {
    setError(null);
    setMessage(null);
  };
  const saveContent = () => api.patch(`/api/admin/crm/campaigns/${id}`, content).then(() => setDirty(false));
  const save = useMutation({
    mutationFn: saveContent,
    onMutate: reset,
    onSuccess: () => {
      setMessage('Campagne enregistrée.');
      refresh();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ data: { to: string } }>('/api/admin/crm/campaigns/test', { subject: content.subject, blocks: content.blocks }).then((r) => r.data),
    onMutate: reset,
    onSuccess: (r) => setMessage(`E-mail de test envoyé à ${r.to}. Vérifiez-le avant l’envoi.`),
    onError: (err) => setError(errorMessage(err)),
  });
  const send = useMutation({
    mutationFn: async () => {
      if (dirty) await saveContent();
      return api.post(`/api/admin/crm/campaigns/${id}/send`);
    },
    onMutate: reset,
    onSuccess: () => {
      setConfirm(false);
      refresh();
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
    onError: (err) => {
      setConfirm(false);
      setError(errorMessage(err));
    },
  });
  const action = useMutation({
    mutationFn: (kind: 'stop' | 'resume') => api.post(`/api/admin/crm/campaigns/${id}/${kind}`),
    onMutate: reset,
    onSuccess: refresh,
    onError: (err) => setError(errorMessage(err)),
  });
  const duplicate = useMutation({
    mutationFn: () => api.post<{ data: { id: string } }>(`/api/admin/crm/campaigns/${id}/duplicate`).then((r) => r.data),
    onSuccess: (c) => router.push(`/admin/campagnes/${c.id}`),
    onError: (err) => setError(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/admin/crm/campaigns/${id}`),
    onSuccess: () => router.push('/admin/campagnes'),
    onError: (err) => setError(errorMessage(err)),
  });

  const isDraft = campaign.status === 'DRAFT';
  const edit = (patch: Partial<typeof content>) => {
    setContent({ ...content, ...patch });
    setDirty(true);
  };
  const count = recipients?.selectedCount ?? 0;

  return (
    <div className="space-y-6">
      <Link href="/admin/campagnes" className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-600 hover:text-ink-900">
        <ArrowLeft className="h-4 w-4" /> Campagnes e-mailing
      </Link>
      <PageTitle
        hue="orange"
        title={campaign.name}
        description={campaign.template ? `À partir du modèle « ${campaign.template.name} »` : undefined}
        actions={
          isDraft ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => window.confirm('Supprimer ce brouillon ?') && remove.mutate()}>
                <Trash2 className="h-4 w-4" /> Supprimer
              </Button>
              <Button variant="outline" size="sm" onClick={() => test.mutate()} disabled={test.isPending}>
                <Send className="h-4 w-4" /> M’envoyer un test
              </Button>
              <Button variant="secondary" size="sm" onClick={() => save.mutate()} disabled={save.isPending || !dirty}>
                <Save className="h-4 w-4" /> Enregistrer
              </Button>
              <Button size="sm" onClick={() => setConfirm(true)} disabled={!count}>
                <Send className="h-4 w-4" /> Envoyer à {plural(count, 'destinataire')}
              </Button>
            </>
          ) : (
            <>
              <Pill tone={CAMPAIGN_STATUS[campaign.status].tone}>{CAMPAIGN_STATUS[campaign.status].label}</Pill>
              {campaign.status === 'SENDING' && (
                <Button variant="outline" size="sm" onClick={() => action.mutate('stop')} disabled={action.isPending}>
                  <Pause className="h-4 w-4" /> Arrêter l’envoi
                </Button>
              )}
              {(campaign.status === 'STOPPED' || (campaign.status === 'SENT' && campaign.stats.failed > 0)) && (
                <Button variant="outline" size="sm" onClick={() => action.mutate('resume')} disabled={action.isPending}>
                  <Play className="h-4 w-4" /> {campaign.status === 'SENT' ? 'Retenter les échecs' : 'Reprendre l’envoi'}
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={() => duplicate.mutate()} disabled={duplicate.isPending}>
                <Copy className="h-4 w-4" /> Dupliquer
              </Button>
            </>
          )
        }
      />
      <ErrorNote message={error} />
      {message && <p role="status" className="rounded-xl bg-green-50 px-4 py-2 text-sm font-semibold text-green-800">{message}</p>}
      {isDraft && !campaign.emailConfigured && (
        <p className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">Aucune messagerie n’est configurée sur ce serveur : les e-mails sont seulement écrits dans le journal du serveur (environnement de test).</p>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,620px)]">
        <div className="space-y-5">
          {isDraft ? (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Nom de la campagne (pour l’équipe)" htmlFor="c-name">
                  <Input id="c-name" value={content.name} onChange={(e) => edit({ name: e.target.value })} />
                </Field>
                <Field label="Objet de l’e-mail" htmlFor="c-subject">
                  <Input id="c-subject" value={content.subject} onChange={(e) => edit({ subject: e.target.value })} />
                </Field>
              </div>
              <Recipients campaign={campaign} onChanged={refresh} />
              <h2 className="font-heading text-lg font-bold text-ink-900">Message</h2>
              <FormattingHelp />
              <BlocksEditor blocks={content.blocks} onChange={(blocks) => edit({ blocks })} />
            </>
          ) : (
            <SendingReport campaign={campaign} />
          )}
        </div>
        <div className="xl:sticky xl:top-6 xl:self-start">
          <EmailPreview subject={content.subject} blocks={content.blocks} />
        </div>
      </div>

      {confirm && (
        <Modal open onClose={() => setConfirm(false)} title="Envoyer la campagne ?" size="sm">
          <div className="space-y-4 text-sm text-ink-700">
            <p>
              L’e-mail « <strong>{content.subject}</strong> » va partir à <strong>{plural(count, 'destinataire')}</strong>, un toutes les 3 secondes environ
              (soit une petite {Math.max(1, Math.ceil((count * 3) / 60))} min).
            </p>
            <p>Vous avez envoyé un test et relu le message ? Une fois parti, un e-mail ne peut pas être rappelé.</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirm(false)}>Annuler</Button>
              <Button onClick={() => send.mutate()} disabled={send.isPending}>
                <Send className="h-4 w-4" /> Envoyer maintenant
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
