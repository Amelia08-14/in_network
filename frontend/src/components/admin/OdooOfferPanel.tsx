'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { ErrorNote, errorMessage, Pill } from '@/components/admin/crm-ui';
import { api } from '@/lib/admin-api';

// Offre −15 % aux clients repris d'Odoo, puis archivage de TOUTES leurs fiches
// (décision du 13/12/2026). Ce qui va se passer est montré avant
// l'envoi ; les dossiers avancés ne partent que si on coche la case.

interface Prospect {
  id: string;
  reference: string;
  contactName: string;
  email: string | null;
  phone: string | null;
  stageLabel: string;
  inProgress: boolean;
  willEmail: boolean;
}
interface Campaign {
  rate: number;
  prospects: Prospect[];
  archived: number;
  emailConfigured: boolean;
  run: {
    running: boolean;
    total: number;
    archived: number;
    sent: number;
    failures: { id: string; reference: string; contactName: string; email: string | null; error: string }[];
    stoppedReason: string | null;
  } | null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

function ProspectList({ title, list, stage }: { title: string; list: Prospect[]; stage?: boolean }) {
  if (!list.length) return null;
  return (
    <details className="rounded-xl border border-ink-900/10 px-4 py-3">
      <summary className="cursor-pointer text-sm font-semibold text-ink-900">
        {title} <Pill className="ml-1">{list.length}</Pill>
      </summary>
      <ul className="mt-2 divide-y divide-ink-900/8 text-sm">
        {list.map((l) => (
          <li key={l.id} className="flex flex-wrap justify-between gap-x-4 py-2">
            <Link href={`/admin/crm/leads/${l.id}`} className="font-medium text-ink-900 hover:underline">{l.contactName}</Link>
            <span className="break-all text-ink-500">{stage ? `${l.stageLabel} · ` : ''}{l.email || l.phone || 'Sans coordonnées'}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function OdooOfferPanel() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [withInProgress, setWithInProgress] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ['odoo-offer'],
    queryFn: () => api.get<{ data: Campaign }>('/api/admin/crm/odoo-offer').then((r) => r.data),
    refetchInterval: (query) => (query.state.data?.run?.running ? 3_000 : false),
  });
  const { data: preview } = useQuery({
    queryKey: ['odoo-offer', 'preview'],
    queryFn: () => api.get<{ data: { subject: string; html: string } }>('/api/admin/crm/odoo-offer/preview').then((r) => r.data),
    enabled: open,
  });
  const test = useMutation({
    mutationFn: () => api.post<{ data: { to: string } }>('/api/admin/crm/odoo-offer/test').then((r) => r.data),
    onMutate: () => setError(null),
    onError: (e) => setError(errorMessage(e)),
  });
  const send = useMutation({
    mutationFn: (body: { ids: string[]; includeInProgress?: boolean; skipEmail?: boolean }) => api.post('/api/admin/crm/odoo-offer/send', body),
    onMutate: () => setError(null),
    onSuccess: () => {
      setOpen(false);
      queryClient.invalidateQueries({ queryKey: ['odoo-offer'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });

  // Envoi terminé : les fiches archivées quittent la liste.
  const running = Boolean(data?.run?.running);
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) queryClient.invalidateQueries({ queryKey: ['crm-leads'] });
    wasRunning.current = running;
  }, [running, queryClient]);

  if (!data || (!data.prospects.length && !data.run)) return null;
  const { prospects, run } = data;
  const inProgress = prospects.filter((l) => l.inProgress);
  const regular = prospects.filter((l) => !l.inProgress);
  const selected = withInProgress ? prospects : regular;
  const emails = selected.filter((l) => l.willEmail).length;
  const refused = (run?.failures ?? []).filter((f) => prospects.some((l) => l.id === f.id));

  return (
    <section aria-label="Offre aux clients Odoo" className="rounded-2xl border border-brand-blue/25 bg-brand-blue/[0.05] px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <Mail className="mt-0.5 h-5 w-5 shrink-0 text-brand-blue" />
          <div className="text-sm text-ink-700">
            <h2 className="font-heading text-base font-bold text-ink-900">Clients Odoo : offre −{data.rate} %</h2>
            {running && run ? (
              <p role="status">
                En cours : <strong className="tabular-nums">{run.archived}</strong> fiches archivées sur {run.total}, {plural(run.sent, 'e-mail envoyé', 'e-mails envoyés')}. Vous pouvez quitter cette page.
              </p>
            ) : (
              <p>
                {prospects.length ? `${plural(prospects.length, 'prospect')} Odoo à archiver.` : 'Tous les prospects Odoo sont archivés.'}
                {data.archived > 0 && ` ${plural(data.archived, 'fiche archivée', 'fiches archivées')}, à retrouver dans Pipeline > Archivés.`}
              </p>
            )}
          </div>
        </div>
        {!running && prospects.length > 0 && (
          <Button size="sm" onClick={() => setOpen(true)}>
            Vérifier, envoyer et archiver
          </Button>
        )}
      </div>
      {!running && run && (run.stoppedReason || refused.length > 0) && (
        <div className="mt-3 rounded-xl bg-white px-4 py-3 text-sm text-ink-700" role="alert">
          {run.stoppedReason && <p className="font-semibold text-brand-orange">{run.stoppedReason}</p>}
          {refused.length > 0 && (
            <>
              <p>{plural(refused.length, 'e-mail refusé', 'e-mails refusés')}, fiches non archivées :</p>
              <ul className="mt-1 list-inside list-disc">
                {refused.map((f) => (
                  <li key={f.id}>
                    <Link href={`/admin/crm/leads/${f.id}`} className="font-medium hover:underline">{f.contactName}</Link> ({f.email})
                  </li>
                ))}
              </ul>
              <Button size="sm" variant="outline" className="mt-3" disabled={send.isPending} onClick={() => send.mutate({ ids: refused.map((f) => f.id), includeInProgress: true, skipEmail: true })}>
                Archiver ces fiches sans e-mail
              </Button>
            </>
          )}
        </div>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={`Offre −${data.rate} % aux clients Odoo`}
        size="lg"
        footer={
          <>
            <Button variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
              {test.isPending ? 'Envoi du test…' : 'M’envoyer un test'}
            </Button>
            <Button disabled={!selected.length || send.isPending} onClick={() => send.mutate({ ids: selected.map((l) => l.id), includeInProgress: withInProgress })}>
              <Send className="h-4 w-4" /> Envoyer {plural(emails, 'e-mail')} et archiver {plural(selected.length, 'fiche')}
            </Button>
          </>
        }
      >
        <div className="max-h-[65vh] space-y-5 overflow-y-auto">
          {!data.emailConfigured && <ErrorNote message="Aucune messagerie n’est configurée sur ce serveur : aucun e-mail ne partira réellement." />}
          <ErrorNote message={error} />
          {test.data && <p role="status" className="rounded-xl bg-green-50 px-4 py-2.5 text-sm text-green-900">Test envoyé à {test.data.to}.</p>}

          {preview && (
            <div>
              <p className="mb-2 text-sm text-ink-600">
                Objet : <strong className="text-ink-900">{preview.subject}</strong>
              </p>
              <iframe title="Aperçu de l’e-mail" sandbox="allow-same-origin" srcDoc={preview.html} className="h-[420px] w-full rounded-xl border border-ink-900/10" />
            </div>
          )}

          <ProspectList title="Reçoivent l’e-mail, puis sont archivés" list={regular.filter((l) => l.willEmail)} />
          <ProspectList title="Archivés sans e-mail (pas d’adresse valable)" list={regular.filter((l) => !l.willEmail)} />
          {inProgress.length > 0 && (
            <div className="space-y-2">
              <ProspectList title="Dossiers en cours (visite, devis ou facture)" list={inProgress} stage />
              <label className="flex items-start gap-2 text-sm text-ink-700">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={withInProgress} onChange={(e) => setWithInProgress(e.target.checked)} />
                <span>Archiver aussi ces dossiers en cours. Ils reçoivent la même offre et leurs relances de devis s’arrêtent.</span>
              </label>
            </div>
          )}
        </div>
      </Modal>
    </section>
  );
}
