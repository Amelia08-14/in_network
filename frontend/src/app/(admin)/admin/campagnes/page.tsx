'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Lock, Mail, Megaphone, PenLine, Plus, Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorNote, errorMessage, PageTitle, Pill, useCrmAccess } from '@/components/admin/crm-ui';
import { api } from '@/lib/admin-api';
import { dateTimeFr } from '@/lib/crm';
import { CAMPAIGN_STATUS, type CampaignListItem, type EmailTemplate } from '@/types/campaigns';
import { useState } from 'react';

// Campagnes e-mailing (demande du 16/12/2026) : des modèles aux couleurs
// d'IN NETWORK (standard, mode d'emploi de l'espace client, réduction),
// modifiables, et des envois groupés suivis destinataire par destinataire.

const AUDIENCE_LABEL: Record<string, string> = {
  clients_actifs: 'Clients actifs',
  clients_tous: 'Tous les clients',
  membres: 'Membres',
  prospects: 'Prospects',
};

export default function CampaignsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const access = useCrmAccess();
  const [error, setError] = useState<string | null>(null);

  const { data: campaigns, isLoading } = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => api.get<{ data: CampaignListItem[] }>('/api/admin/crm/campaigns').then((r) => r.data),
    enabled: access.manageLeads,
    refetchInterval: (query) => (query.state.data?.some((c) => c.status === 'SENDING') ? 4_000 : false),
  });
  const { data: templates } = useQuery({
    queryKey: ['campaign-templates'],
    queryFn: () => api.get<{ data: EmailTemplate[] }>('/api/admin/crm/campaigns/templates').then((r) => r.data),
    enabled: access.manageLeads,
  });

  const create = useMutation({
    mutationFn: (templateId: string) => api.post<{ data: { id: string } }>('/api/admin/crm/campaigns', { templateId }).then((r) => r.data),
    onSuccess: (campaign) => router.push(`/admin/campagnes/${campaign.id}`),
    onError: (err) => setError(errorMessage(err)),
  });
  const newTemplate = useMutation({
    mutationFn: (fromId: string) => api.post<{ data: { id: string } }>('/api/admin/crm/campaigns/templates', { fromId }).then((r) => r.data),
    onSuccess: (template) => router.push(`/admin/campagnes/modeles/${template.id}`),
    onError: (err) => setError(errorMessage(err)),
  });
  const removeTemplate = useMutation({
    mutationFn: (id: string) => api.delete(`/api/admin/crm/campaigns/templates/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['campaign-templates'] }),
    onError: (err) => setError(errorMessage(err)),
  });

  if (!access.manageLeads) {
    return (
      <div className="space-y-6">
        <PageTitle hue="orange" title="Campagnes e-mailing" />
        <EmptyState icon={Lock} title="Réservé à l’Office Manager, au responsable commercial et à la Direction" />
      </div>
    );
  }

  const standard = templates?.find((t) => t.builtIn === 'standard');

  return (
    <div className="space-y-8">
      <PageTitle
        hue="orange"
        title="Campagnes e-mailing"
        description="Choisissez un modèle, adaptez le message, puis envoyez-le à vos clients, membres ou à une liste d’adresses."
        actions={
          standard && (
            <Button onClick={() => create.mutate(standard.id)} disabled={create.isPending}>
              <Plus className="h-4 w-4" /> Nouvelle campagne
            </Button>
          )
        }
      />
      <ErrorNote message={error} />

      <section aria-labelledby="templates-title" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="templates-title" className="font-heading text-lg font-bold text-ink-900">Modèles</h2>
          {standard && (
            <Button variant="outline" size="sm" onClick={() => newTemplate.mutate(standard.id)} disabled={newTemplate.isPending}>
              <Plus className="h-4 w-4" /> Nouveau modèle
            </Button>
          )}
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {(templates ?? []).map((template) => (
            <Card key={template.id} accent={template.builtIn ? 'orange' : 'ink'} className="h-full">
              <CardContent className="flex h-full flex-col gap-3">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-heading text-base font-bold text-ink-900">{template.name}</h3>
                    {template.builtIn && <Pill tone="orange">Fourni</Pill>}
                  </div>
                  {template.description && <p className="mt-1 text-sm text-ink-600">{template.description}</p>}
                  <p className="mt-2 flex items-center gap-1.5 truncate text-xs text-ink-500">
                    <Mail className="h-3.5 w-3.5 shrink-0" /> {template.subject}
                  </p>
                </div>
                <div className="mt-auto flex flex-wrap gap-2 border-t border-ink-900/8 pt-3">
                  <Button size="sm" onClick={() => create.mutate(template.id)} disabled={create.isPending}>
                    <Send className="h-4 w-4" /> Utiliser
                  </Button>
                  <Link href={`/admin/campagnes/modeles/${template.id}`} className="inline-flex h-9 items-center gap-1.5 rounded-card border border-ink-900/15 bg-white px-3 text-sm font-semibold text-ink-900 hover:bg-ink-900/4">
                    <PenLine className="h-4 w-4" /> Modifier
                  </Link>
                  <Button size="sm" variant="ghost" onClick={() => newTemplate.mutate(template.id)} disabled={newTemplate.isPending} aria-label={`Dupliquer ${template.name}`}>
                    <Copy className="h-4 w-4" />
                  </Button>
                  {!template.builtIn && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Supprimer ${template.name}`}
                      onClick={() => window.confirm(`Supprimer le modèle « ${template.name} » ?`) && removeTemplate.mutate(template.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>

      <section aria-labelledby="campaigns-title" className="space-y-3">
        <h2 id="campaigns-title" className="font-heading text-lg font-bold text-ink-900">Campagnes</h2>
        {isLoading ? (
          <p className="text-sm text-ink-500">Chargement…</p>
        ) : !campaigns?.length ? (
          <EmptyState icon={Megaphone} title="Aucune campagne pour l’instant" description="Cliquez sur « Utiliser » sous un modèle pour préparer votre première campagne." className="py-10" />
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-ink-900/10 bg-white shadow-soft">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="border-b border-ink-900/8 bg-ink-900/[0.03] text-left text-xs uppercase tracking-wide text-ink-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">Campagne</th>
                  <th className="px-4 py-3 font-semibold">Public</th>
                  <th className="px-4 py-3 font-semibold">État</th>
                  <th className="px-4 py-3 font-semibold">Envoyés</th>
                  <th className="px-4 py-3 font-semibold">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-900/8">
                {campaigns.map((c) => (
                  <tr key={c.id} className="hover:bg-ink-900/[0.02]">
                    <td className="px-4 py-3">
                      <Link href={`/admin/campagnes/${c.id}`} className="font-semibold text-ink-900 hover:underline">{c.name}</Link>
                      <p className="truncate text-xs text-ink-500">{c.subject}</p>
                    </td>
                    <td className="px-4 py-3 text-ink-600">{c.audiences.map((a) => AUDIENCE_LABEL[a]).join(', ') || 'Adresses ajoutées'}</td>
                    <td className="px-4 py-3"><Pill tone={CAMPAIGN_STATUS[c.status].tone}>{CAMPAIGN_STATUS[c.status].label}</Pill></td>
                    <td className="px-4 py-3 tabular-nums text-ink-700">
                      {c.status === 'DRAFT' ? '—' : `${c.stats.sent} / ${c.stats.total}`}
                      {c.stats.failed > 0 && <span className="ml-1 text-xs font-semibold text-red-700">({c.stats.failed} échec{c.stats.failed > 1 ? 's' : ''})</span>}
                    </td>
                    <td className="px-4 py-3 text-ink-600">
                      {c.startedAt ? `Envoyée le ${dateTimeFr(c.startedAt)}` : `Créée le ${dateTimeFr(c.createdAt)}`}
                      {(c.sentBy || c.createdBy) && <p className="text-xs text-ink-500">par {c.sentBy ?? c.createdBy}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
