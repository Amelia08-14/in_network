'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage, Field } from '@/components/admin/crm-ui';
import { CataloguePicker, CatalogueVariant, useCatalogue, type Catalogue } from '@/components/admin/LineItemsEditor';
import { api } from '@/lib/admin-api';
import { dateFr } from '@/lib/crm';
import type { DocLine, LeadDetail } from '@/types/crm';

// Client existant (demande du 09/12/2026) : un prospect déjà client — repris
// d'Odoo par exemple — s'enregistre directement comme client actif, sans devis
// ni facture. Ses services en cours rejoignent son espace avec leurs dates, et
// son espace membre est créé (accès envoyés par e-mail).

type ServiceRow = DocLine & {
  key: number;
  startsAt: string;
  expiresAt: string;
  amount: string;
  state: 'ACTIVE' | 'IN_PROGRESS';
};

const today = () => new Date().toISOString().slice(0, 10);

/** Échéance proposée quand le champ est vide (même règle que le serveur). */
function suggestedExpiry(row: ServiceRow, catalogue: Catalogue | undefined): Date | null {
  if (!row.startsAt) return null;
  const start = new Date(`${row.startsAt}T00:00:00`);
  const count = Math.max(1, Math.round(Number(row.quantity) || 1));
  const plan = row.planId ? catalogue?.plans.find((p) => p.id === row.planId) : undefined;
  if (plan) {
    const end = new Date(start);
    if (plan.billingCycle === 'MONTHLY') end.setMonth(end.getMonth() + count);
    else if (plan.billingCycle === 'ANNUAL') end.setFullYear(end.getFullYear() + count);
    else end.setDate(end.getDate() + count);
    return end;
  }
  const months = row.serviceId ? catalogue?.services.find((s) => s.id === row.serviceId)?.durationMonths : null;
  if (!months) return null;
  const end = new Date(start);
  end.setMonth(end.getMonth() + months);
  return end;
}

export function ExistingClientModal({ lead, open, onClose }: { lead: LeadDetail; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { data: catalogue } = useCatalogue(open);
  const [clientSince, setClientSince] = useState(today());
  const [vatExempt, setVatExempt] = useState(lead.vatExempt);
  const [createAccount, setCreateAccount] = useState(Boolean(lead.email));
  const [history, setHistory] = useState('');
  const [rows, setRows] = useState<ServiceRow[]>([]);
  const [error, setError] = useState<string | null>(null);

  const addRow = (line: DocLine) =>
    setRows((current) => [
      ...current,
      {
        ...line,
        key: Date.now() + current.length,
        startsAt: clientSince,
        expiresAt: '',
        amount: Number(line.unitPrice) > 0 ? String(Number(line.unitPrice) * (Number(line.quantity) || 1)) : '',
        state: 'ACTIVE',
      },
    ]);
  const update = (key: number, patch: Partial<ServiceRow>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const save = useMutation({
    mutationFn: () =>
      api.post(`/api/admin/crm/leads/${lead.id}/existing-client`, {
        clientSince,
        vatExempt,
        createAccount,
        history,
        services: rows.map((row) => ({
          description: row.description,
          serviceId: row.serviceId ?? null,
          planId: row.planId ?? null,
          spaceId: row.spaceId ?? null,
          tierLabel: row.tierLabel ?? null,
          quantity: Number(row.quantity) || 1,
          amount: row.amount === '' ? null : Number(row.amount),
          startsAt: row.startsAt,
          expiresAt: row.expiresAt || null,
          state: row.state,
        })),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['crm-lead', lead.id] });
      queryClient.invalidateQueries({ queryKey: ['crm-leads'] });
      queryClient.invalidateQueries({ queryKey: ['admin-home'] });
      queryClient.invalidateQueries({ queryKey: ['crm-dashboard'] });
      onClose();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const incomplete = !clientSince || rows.some((row) => !row.description.trim() || !row.startsAt);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Enregistrer comme client existant"
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button disabled={save.isPending || incomplete} onClick={() => save.mutate()}>
            {save.isPending ? 'Enregistrement…' : 'Enregistrer le client'}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <p className="rounded-xl bg-ink-900/4 px-4 py-3 text-sm text-ink-700">
          Pour un client <strong>déjà actif</strong> (par exemple repris d’Odoo) : la fiche passe directement à « Payé », <strong>sans devis ni facture</strong>. Ses services en cours sont ajoutés à son espace membre avec leurs dates, et il devient client actif.
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Client depuis le" htmlFor="ec-since">
            <Input id="ec-since" type="date" max={today()} value={clientSince} onChange={(e) => setClientSince(e.target.value)} />
          </Field>
          <label className="flex items-start gap-3 rounded-xl border border-ink-900/10 px-4 py-3 text-sm sm:mt-7">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-orange" checked={vatExempt} onChange={(e) => setVatExempt(e.target.checked)} />
            <span>
              <strong className="block text-ink-900">Non assujetti à la TVA</strong>
              <span className="text-ink-500">Ses prochains documents seront sans TVA, avec un bon au lieu d’une facture.</span>
            </span>
          </label>
        </div>

        <section className="space-y-3">
          <div>
            <h3 className="font-heading text-base font-bold text-ink-900">Services en cours</h3>
            <p className="text-xs text-ink-500">Formule, bureau, domiciliation, création d’entreprise… avec leurs dates. Laissez l’échéance vide pour la calculer d’après la formule.</p>
          </div>

          {rows.length === 0 && <p className="rounded-xl border border-dashed border-ink-900/15 px-4 py-5 text-center text-sm text-ink-500">Aucun service ajouté.</p>}

          {rows.map((row, index) => {
            const suggestion = row.expiresAt ? null : suggestedExpiry(row, catalogue);
            return (
              <div key={row.key} className="space-y-3 rounded-xl border border-ink-900/10 p-4">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <Input aria-label={`Service ${index + 1}`} className="h-9" value={row.description} onChange={(e) => update(row.key, { description: e.target.value })} placeholder="Libellé du service" />
                    <CatalogueVariant line={row} catalogue={catalogue} onChange={(patch) => update(row.key, { ...patch, amount: patch.unitPrice !== undefined ? String(Number(patch.unitPrice) * (Number(row.quantity) || 1)) : row.amount })} />
                  </div>
                  <button type="button" aria-label={`Retirer le service ${index + 1}`} onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))} className="rounded-lg p-2 text-ink-400 hover:bg-brand-orange/10 hover:text-brand-orange">
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field label="Début" htmlFor={`ec-start-${row.key}`}>
                    <Input id={`ec-start-${row.key}`} type="date" className="h-9" value={row.startsAt} onChange={(e) => update(row.key, { startsAt: e.target.value })} />
                  </Field>
                  <Field label="Échéance" htmlFor={`ec-end-${row.key}`}>
                    <Input id={`ec-end-${row.key}`} type="date" className="h-9" value={row.expiresAt} min={row.startsAt || undefined} onChange={(e) => update(row.key, { expiresAt: e.target.value })} />
                    <p className="mt-1 text-[11px] text-ink-500">{row.expiresAt ? '' : suggestion ? `Calculée : ${dateFr(suggestion.toISOString())}` : 'Sans échéance'}</p>
                  </Field>
                  <Field label="Montant réglé (HT)" htmlFor={`ec-amount-${row.key}`}>
                    <Input id={`ec-amount-${row.key}`} type="number" min="0" step="any" className="h-9" value={row.amount} onChange={(e) => update(row.key, { amount: e.target.value })} placeholder="Facultatif" />
                  </Field>
                  <Field label="État" htmlFor={`ec-state-${row.key}`}>
                    <Select id={`ec-state-${row.key}`} className="h-9" value={row.state} onChange={(e) => update(row.key, { state: e.target.value as ServiceRow['state'] })}>
                      <option value="ACTIVE">Actif</option>
                      <option value="IN_PROGRESS">En cours de mise en place</option>
                    </Select>
                  </Field>
                </div>
              </div>
            );
          })}

          <div className="flex flex-wrap items-center gap-2">
            <CataloguePicker catalogue={catalogue} onPick={addRow} />
            <Button type="button" variant="outline" size="sm" onClick={() => addRow({ description: '', quantity: 1, unitPrice: 0 })}>
              <Plus className="h-4 w-4" /> Service hors catalogue
            </Button>
          </div>
        </section>

        <Field label="Historique du client" htmlFor="ec-history">
          <Textarea id="ec-history" rows={4} value={history} onChange={(e) => setHistory(e.target.value)} placeholder="Contrat signé, paiements déjà faits, renouvellements, remarques… (ajouté au journal de la fiche)" />
        </Field>

        <label className="flex items-start gap-3 rounded-xl border border-ink-900/10 px-4 py-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand-orange" checked={createAccount} disabled={!lead.email} onChange={(e) => setCreateAccount(e.target.checked)} />
          <span>
            <strong className="block text-ink-900">Créer son espace membre et lui envoyer ses accès</strong>
            {lead.email ? (
              <span className="text-ink-500">Identifiant et mot de passe envoyés à {lead.email}. Son espace est actif tout de suite.</span>
            ) : (
              <span className="flex items-center gap-1.5 text-brand-orange">
                <AlertTriangle className="h-3.5 w-3.5" /> Aucune adresse e-mail sur la fiche : ajoutez-la d’abord pour créer son espace.
              </span>
            )}
          </span>
        </label>

        {error && (
          <p className="text-sm text-brand-orange" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
