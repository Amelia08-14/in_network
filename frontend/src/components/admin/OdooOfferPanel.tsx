'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { ErrorNote, errorMessage, Pill } from '@/components/admin/crm-ui';
import { api } from '@/lib/admin-api';

// Offre −15 % aux clients repris d'Odoo, puis archivage (demande du
// 13/12/2026) : les destinataires et l'e-mail sont montrés avant l'envoi, et
// les fiches laissées de côté le sont avec leur motif, à corriger une par une.

type SkipReason = 'IN_PROGRESS' | 'NO_EMAIL' | 'NO_FULL_NAME' | 'INTERRUPTED';
interface Recipient {
  id: string;
  reference: string;
  contactName: string;
  companyName: string | null;
  email: string | null;
}
interface Campaign {
  rate: number;
  ready: Recipient[];
  skipped: (Recipient & { phone: string | null; reason: SkipReason })[];
  archived: number;
  emailConfigured: boolean;
  run: {
    running: boolean;
    total: number;
    sent: number;
    failures: { id: string; reference: string; contactName: string; email: string | null; error: string }[];
    stoppedReason: string | null;
  } | null;
}

const REASON: Record<SkipReason, string> = {
  NO_EMAIL: 'Sans e-mail valable : à appeler, ou e-mail à ajouter',
  NO_FULL_NAME: 'Nom ou prénom à compléter sur la fiche',
  IN_PROGRESS: 'Dossier en cours (visite, devis ou facture) : non archivé',
  INTERRUPTED: 'Envoi interrompu : vérifiez si le client a reçu l’e-mail',
};
const REASONS = Object.keys(REASON) as SkipReason[];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;

export function OdooOfferPanel() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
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
    mutationFn: (ids: string[]) => api.post('/api/admin/crm/odoo-offer/send', { ids }),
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

  if (!data || (!data.ready.length && !data.skipped.length && !data.run)) return null;
  const { ready, skipped, run } = data;

  return (
    <section aria-label="Offre aux clients Odoo" className="rounded-2xl border border-brand-blue/25 bg-brand-blue/[0.05] px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <Mail className="mt-0.5 h-5 w-5 shrink-0 text-brand-blue" />
          <div className="text-sm text-ink-700">
            <h2 className="font-heading text-base font-bold text-ink-900">Clients Odoo : offre −{data.rate} %</h2>
            {running && run ? (
              <p role="status">
                Envoi en cours : <strong className="tabular-nums">{run.sent}</strong> sur {run.total}. Vous pouvez quitter cette page.
              </p>
            ) : (
              <p>
                {ready.length ? `${plural(ready.length, 'client')} à qui envoyer l’e-mail, puis archivage.` : 'Plus aucun e-mail à envoyer.'}
                {skipped.length > 0 && ` ${plural(skipped.length, 'fiche')} à traiter à la main.`}
                {data.archived > 0 && ` ${plural(data.archived, 'fiche déjà archivée', 'fiches déjà archivées')}.`}
              </p>
            )}
          </div>
        </div>
        {!running && (
          <Button size="sm" onClick={() => setOpen(true)}>
            {ready.length ? 'Vérifier et envoyer' : 'Voir les fiches restantes'}
          </Button>
        )}
      </div>
      {!running && run && (run.stoppedReason || run.failures.length > 0) && (
        <div className="mt-3 rounded-xl bg-white px-4 py-3 text-sm text-ink-700" role="alert">
          {run.stoppedReason && <p className="font-semibold text-brand-orange">{run.stoppedReason}</p>}
          {run.failures.length > 0 && (
            <>
              <p>{plural(run.failures.length, 'e-mail refusé', 'e-mails refusés')}, fiches non archivées :</p>
              <ul className="mt-1 list-inside list-disc">
                {run.failures.map((f) => (
                  <li key={f.id}>
                    <Link href={`/admin/crm/leads/${f.id}`} className="font-medium hover:underline">{f.contactName}</Link> ({f.email})
                  </li>
                ))}
              </ul>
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
            <Button disabled={!ready.length || send.isPending} onClick={() => send.mutate(ready.map((l) => l.id))}>
              <Send className="h-4 w-4" /> Envoyer à {plural(ready.length, 'client')} et archiver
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

          <details className="rounded-xl border border-ink-900/10 px-4 py-3" open={ready.length > 0 && ready.length <= 10}>
            <summary className="cursor-pointer text-sm font-semibold text-ink-900">{plural(ready.length, 'destinataire')}</summary>
            <ul className="mt-2 divide-y divide-ink-900/8 text-sm">
              {ready.map((l) => (
                <li key={l.id} className="flex flex-wrap justify-between gap-x-4 py-2">
                  <Link href={`/admin/crm/leads/${l.id}`} className="font-medium text-ink-900 hover:underline">{l.contactName}</Link>
                  <span className="break-all text-ink-500">{l.email}</span>
                </li>
              ))}
            </ul>
          </details>

          {REASONS.map((reason) => {
            const list = skipped.filter((l) => l.reason === reason);
            if (!list.length) return null;
            return (
              <details key={reason} className="rounded-xl border border-ink-900/10 px-4 py-3">
                <summary className="cursor-pointer text-sm font-semibold text-ink-900">
                  {REASON[reason]} <Pill className="ml-1">{list.length}</Pill>
                </summary>
                <ul className="mt-2 divide-y divide-ink-900/8 text-sm">
                  {list.map((l) => (
                    <li key={l.id} className="flex flex-wrap justify-between gap-x-4 py-2">
                      <Link href={`/admin/crm/leads/${l.id}`} className="font-medium text-ink-900 hover:underline">{l.contactName}</Link>
                      <span className="break-all text-ink-500">{l.email || l.phone || 'Sans coordonnées'}</span>
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </div>
      </Modal>
    </section>
  );
}
