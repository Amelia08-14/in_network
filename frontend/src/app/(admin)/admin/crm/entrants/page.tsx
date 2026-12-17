'use client';

import { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, ClipboardList, Clock, Inbox, Lock, Mail, Plus, RotateCcw, UserCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { AssignControl } from '@/components/admin/AssignControl';
import { DispatchControl, LoseModal } from '@/components/admin/LeadFlowControls';
import { OdooOfferPanel } from '@/components/admin/OdooOfferPanel';
import { LeadFormModal } from '@/components/admin/LeadFormModal';
import { KindBadge, PageTitle, Pill, PriorityBadge, useCrmAccess } from '@/components/admin/crm-ui';
import { api } from '@/lib/admin-api';
import { CLOSED_STAGES, dateTimeFr, dayLabel, LATE_STYLE, lateness, money, originLabel, PIPELINE, staffName, waitingFor } from '@/lib/crm';
import { useNow } from '@/lib/use-now';
import { cn } from '@/lib/utils';
import type { LeadListItem } from '@/types/crm';

// Nouveaux prospects. Depuis le 22/11/2026 chaque prospect arrive chez
// l'Office Manager ; retour du 24/11/2026 : c'est elle qui gère, la répartition
// sur les commerciaux n'est PAS obligatoire. La page est donc sa file des
// nouveaux arrivés à traiter ; confier à un commercial reste une option
// repliée. Les files « commercial à choisir » (dossiers confiés à l'équipe
// sans commercial) et « revenus sans réponse » n'apparaissent que lorsqu'elles
// contiennent quelque chose.
//
// Demande du 13/12/2026 : classement visible par date d'arrivée (un titre par
// jour), et tout prospect non traité depuis 24 h passe à l'orange, puis au
// rouge au-delà de 48 h (demande du 16/12/2026).

type Tab = 'nouveaux' | 'attribuer' | 'relances';

const WORKING = ['ASSIGNED', 'QUALIFIED', 'FOLLOW_UP'];

function LeadCard({ lead, children, accent, now = 0 }: { lead: LeadListItem; children: React.ReactNode; accent: 'blue' | 'orange' | 'yellow'; now?: number }) {
  // `now` n'est donné que pour les prospects à traiter : eux seuls ont un délai.
  // Orange franc, distinct de l'orange rouge de la charte (déjà celui des boutons).
  const level = lateness(lead.createdAt, now);
  const late = level !== 'none' ? LATE_STYLE[level] : null;
  return (
    <Card accent={late ? 'none' : accent} className={cn(late?.card)}>
      <CardContent className="relative space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold tracking-wide text-ink-500">
              {lead.reference} · reçu le {dateTimeFr(lead.createdAt)}
            </p>
            {now > 0 && (
              <p className={cn('mt-1 inline-flex items-center gap-1 rounded-pill px-2.5 py-0.5 text-xs font-semibold', late ? late.chip : 'bg-ink-900/6 text-ink-600')}>
                {late ? <AlertTriangle className="h-3 w-3" /> : <Clock className="h-3 w-3" />} {late ? 'Non traité depuis' : 'Attend depuis'} {waitingFor(lead.createdAt, now)}
              </p>
            )}
            <Link href={`/admin/crm/leads/${lead.id}`} className="mt-0.5 block font-semibold leading-snug text-ink-900 hover:underline">
              {lead.title}
            </Link>
            <p className="mt-1 truncate text-sm text-ink-600">
              {lead.contactName}
              {lead.companyName ? ` · ${lead.companyName}` : ''}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            {lead.expectedAmount && <span className="text-sm font-bold tabular-nums text-ink-900">{money(lead.expectedAmount)}</span>}
            <PriorityBadge priority={lead.priority} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {lead.pipeline && <Pill tone={PIPELINE[lead.pipeline].tone}>{PIPELINE[lead.pipeline].label}</Pill>}
          <Pill tone="gray">{originLabel({ ...lead, pipeline: null })}</Pill>
          <KindBadge kind={lead.kind} />
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

function IncomingLeads() {
  const access = useCrmAccess();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const canAttribute = access.salesManager || access.direction;
  const requested = params.get('tab');
  const tab: Tab = requested === 'attribuer' || requested === 'relances' ? requested : 'nouveaux';
  const now = useNow();
  const [order, setOrder] = useState<'recent' | 'old'>('recent');
  const [creating, setCreating] = useState(false);
  const [closing, setClosing] = useState<string | null>(null);

  const { data: leads, isLoading } = useQuery({
    queryKey: ['crm-leads', 'incoming'],
    queryFn: () => api.get<{ data: LeadListItem[] }>('/api/admin/crm/leads').then((r) => r.data),
    enabled: access.manageLeads,
  });

  const { fresh, toAssign, returned, workload } = useMemo(() => {
    const load = new Map<string, number>();
    const oldestFirst = (a: LeadListItem, b: LeadListItem) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    const all = leads ?? [];
    for (const lead of all) {
      if (lead.salesAgentId && WORKING.includes(lead.stage) && !lead.handedOverAt) load.set(lead.salesAgentId, (load.get(lead.salesAgentId) ?? 0) + 1);
    }
    return {
      // Arrivés et pas encore traités : sans intervenant, ou « Pris en charge »
      // par l'Office Manager sans qualification ni relance encore.
      fresh: all
        .filter((l) => (!l.circuit && !CLOSED_STAGES.includes(l.stage)) || (l.circuit === 'OFFICE_MANAGER' && l.stage === 'ASSIGNED' && !l.followUpReturnedAt))
        .sort(oldestFirst),
      toAssign: all.filter((l) => l.circuit === 'SALES_TEAM' && l.stage === 'REGISTERED' && !l.salesAgentId).sort(oldestFirst),
      returned: all.filter((l) => l.followUpReturnedAt && !CLOSED_STAGES.includes(l.stage) && (canAttribute ? l.circuit === 'SALES_TEAM' : l.circuit === 'OFFICE_MANAGER')),
      workload: load,
    };
  }, [leads, canAttribute]);

  // Classement par date d'arrivée, un groupe par jour.
  const days = useMemo(() => {
    const groups: { label: string; leads: LeadListItem[] }[] = [];
    for (const lead of order === 'old' ? fresh : [...fresh].reverse()) {
      const label = dayLabel(lead.createdAt, now);
      const last = groups[groups.length - 1];
      if (last?.label === label) last.leads.push(lead);
      else groups.push({ label, leads: [lead] });
    }
    return groups;
  }, [fresh, order, now]);
  const redCount = fresh.filter((l) => lateness(l.createdAt, now) === 'red').length;
  const orangeCount = fresh.filter((l) => lateness(l.createdAt, now) === 'orange').length;

  if (!access.manageLeads) {
    return (
      <div className="space-y-6">
        <PageTitle hue="blue" title="Nouveaux prospects" />
        <EmptyState
          icon={Lock}
          title="Réservé à l’Office Manager et au responsable commercial"
          description="Les nouveaux prospects arrivent chez l’Office Manager. Vos dossiers sont dans le pipeline."
          action={
            <Link href="/admin/crm/pipeline?assignee=me" className="text-sm font-semibold text-brand-blue hover:underline">
              Ouvrir mon pipeline
            </Link>
          }
        />
      </div>
    );
  }

  const tabs: { key: Tab; label: string; count: number; icon: typeof Inbox; show: boolean }[] = [
    { key: 'nouveaux', label: 'À traiter', count: fresh.length, icon: Inbox, show: true },
    { key: 'attribuer', label: 'Commercial à choisir', count: toAssign.length, icon: UserCheck, show: canAttribute && (toAssign.length > 0 || tab === 'attribuer') },
    { key: 'relances', label: 'Revenus sans réponse', count: returned.length, icon: RotateCcw, show: returned.length > 0 || tab === 'relances' },
  ];
  const go = (key: Tab) => router.replace(`${pathname}?tab=${key}`);

  return (
    <div className="space-y-6">
      <PageTitle
        hue="blue"
        title="Nouveaux prospects"
        description="Chaque nouveau prospect arrive chez l’Office Manager, qui le traite elle-même : appel, besoin, visite, devis. Le confier à un commercial est possible, jamais obligatoire. Un prospect quitte cette liste dès qu’il est qualifié ou relancé."
        actions={
          <>
            <Link href="/admin/services-demandes" className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-600 hover:text-ink-900">
              <ClipboardList className="h-4 w-4" /> Demandes du site
            </Link>
            <Link href="/admin/contact" className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-600 hover:text-ink-900">
              <Mail className="h-4 w-4" /> Messages de contact
            </Link>
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" /> Enregistrer un lead
            </Button>
          </>
        }
      />

      {access.allLeads && <OdooOfferPanel />}

      <div role="tablist" aria-label="Files d’attente" className="flex flex-wrap gap-2">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.key}
              role="tab"
              type="button"
              aria-selected={tab === t.key}
              onClick={() => go(t.key)}
              className={cn('inline-flex items-center gap-2 rounded-pill px-4 py-2 text-sm font-semibold transition-colors', tab === t.key ? 'bg-ink-900 text-white' : 'bg-white text-ink-700 ring-1 ring-ink-900/10 hover:bg-ink-900/5')}
            >
              <t.icon className="h-4 w-4" /> {t.label}
              <span className={cn('rounded-pill px-2 text-xs tabular-nums', tab === t.key ? 'bg-white/20' : 'bg-ink-900/8')}>{t.count}</span>
            </button>
          ))}
      </div>

      {isLoading ? (
        <p className="text-sm text-ink-500">Chargement…</p>
      ) : tab === 'nouveaux' ? (
        fresh.length === 0 ? (
          <EmptyState icon={Inbox} title="Aucun nouveau prospect à traiter" description="Les inscriptions, demandes de devis, messages et recommandations arrivent ici, chez l’Office Manager." className="py-12" />
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {redCount + orangeCount > 0 ? (
                <div role="status" className="flex flex-wrap gap-2">
                  {redCount > 0 && (
                    <p className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white">
                      <AlertTriangle className="h-4 w-4" /> {redCount} non traité{redCount > 1 ? 's' : ''} depuis plus de 48 h
                    </p>
                  )}
                  {orangeCount > 0 && (
                    <p className="inline-flex items-center gap-2 rounded-xl bg-orange-400 px-4 py-2 text-sm font-semibold text-ink-900">
                      <AlertTriangle className="h-4 w-4" /> {orangeCount} non traité{orangeCount > 1 ? 's' : ''} depuis plus de 24 h
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-ink-600">Aucun prospect en attente depuis plus de 24 h.</p>
              )}
              <div className="inline-flex rounded-xl border border-ink-900/10 bg-white p-1" role="group" aria-label="Classement par date">
                {([['recent', 'Plus récents'], ['old', 'Plus anciens']] as const).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={order === value}
                    onClick={() => setOrder(value)}
                    className={cn('rounded-lg px-3 py-1.5 text-sm font-medium', order === value ? 'bg-ink-900 text-white' : 'text-ink-600 hover:bg-ink-900/5')}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {days.map((day) => (
              <section key={day.label} aria-label={day.label}>
                <h2 className="mb-3 flex items-center gap-2 font-heading text-base font-bold text-ink-900">
                  <span className="inline-block first-letter:uppercase">{day.label}</span>
                  <span className="rounded-pill bg-ink-900/8 px-2 text-xs tabular-nums">{day.leads.length}</span>
                </h2>
                <ul className="grid gap-4 xl:grid-cols-2">
                  {day.leads.map((lead) => (
                    <li key={lead.id}>
                      <LeadCard lead={lead} accent="blue" now={now}>
                        {!lead.circuit ? (
                          <>
                            <p className="text-xs text-ink-500">Aucune Office Manager active à son arrivée : prenez-le en charge.</p>
                            <DispatchControl lead={lead} compact />
                          </>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs text-ink-500">Suivi par {staffName(lead.assignedTo)}</p>
                              <Link href={`/admin/crm/leads/${lead.id}`} className="inline-flex items-center gap-1.5 rounded-pill bg-ink-900 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-ink-800">
                                Traiter le prospect <ArrowRight className="h-4 w-4" />
                              </Link>
                            </div>
                            <details className="rounded-lg bg-ink-900/[0.03] px-3 py-2">
                              <summary className="cursor-pointer text-xs font-semibold text-ink-600">Confier à un commercial (facultatif)</summary>
                              <div className="pt-2">
                                <AssignControl leadId={lead.id} current={null} workload={workload} />
                              </div>
                            </details>
                          </>
                        )}
                      </LeadCard>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )
      ) : tab === 'attribuer' ? (
        toAssign.length === 0 ? (
          <EmptyState icon={UserCheck} title="Aucun dossier en attente d’un commercial" description="Un dossier confié à l’équipe commerciale sans commercial désigné attendrait ici." className="py-12" />
        ) : (
          <ul className="grid gap-4 xl:grid-cols-2">
            {toAssign.map((lead) => (
              <li key={lead.id}>
                <LeadCard lead={lead} accent="blue">
                  <AssignControl leadId={lead.id} current={null} workload={workload} />
                </LeadCard>
              </li>
            ))}
          </ul>
        )
      ) : returned.length === 0 ? (
        <EmptyState icon={RotateCcw} title="Aucun lead revenu sans réponse" description="Après le nombre de relances fixé dans les paramètres, un lead revient ici pour être réattribué ou clôturé." className="py-12" />
      ) : (
        <ul className="grid gap-4 xl:grid-cols-2">
          {returned.map((lead) => (
            <li key={lead.id}>
              <LeadCard lead={lead} accent="yellow">
                <p className="text-xs text-ink-500">
                  {lead.followUpCount} relance{lead.followUpCount > 1 ? 's' : ''} sans réponse · suivi par {staffName(lead.assignedTo)}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {canAttribute && lead.circuit === 'SALES_TEAM' && <AssignControl leadId={lead.id} current={lead.salesAgentId} workload={workload} className="flex-1" />}
                  <Button size="sm" variant="outline" onClick={() => setClosing(lead.id)}>
                    Clôturer
                  </Button>
                </div>
              </LeadCard>
            </li>
          ))}
        </ul>
      )}

      <LeadFormModal open={creating} onClose={() => setCreating(false)} />
      {closing && <LoseModal leadId={closing} open onClose={() => setClosing(null)} />}
    </div>
  );
}

export default function IncomingLeadsPage() {
  return (
    <Suspense fallback={<p className="text-sm text-ink-500">Chargement…</p>}>
      <IncomingLeads />
    </Suspense>
  );
}
