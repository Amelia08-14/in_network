import type { Prisma } from '../../generated/prisma/client';
import { prisma } from '../../lib/prisma';

// Publics d'une campagne. Une adresse n'est retenue qu'une fois (la même
// adresse peut figurer sur plusieurs fiches, ex. un comptable pour plusieurs
// sociétés domiciliées), et jamais si elle s'est désinscrite.

export const AUDIENCES = {
  clients_actifs: { label: 'Clients actifs', hint: 'Clients avec au moins un service en cours (domiciliation, bureau, abonnement…)' },
  clients_tous: { label: 'Tous les clients', hint: 'Y compris les contrats échus, à renouveler' },
  membres: { label: 'Membres inscrits', hint: 'Comptes actifs de l’espace membre' },
  prospects: { label: 'Prospects en cours', hint: 'Fiches ouvertes du CRM, pas encore clientes' },
} as const;
export type AudienceKey = keyof typeof AUDIENCES;
export const AUDIENCE_KEYS = Object.keys(AUDIENCES) as [AudienceKey, ...AudienceKey[]];

export interface Recipient {
  email: string;
  name: string | null;
  company: string | null;
  leadId: string | null;
  /** D'où vient l'adresse : un public, ou « Ajoutée à la main ». */
  source: string;
}

const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/;
export const normalizeEmail = (value: string) => value.trim().toLowerCase();
export const isValidEmail = (value: string) => EMAIL.test(value.trim());

const LEAD_SELECT = { id: true, email: true, contactName: true, companyName: true } satisfies Prisma.LeadSelect;

async function audienceRecipients(key: AudienceKey): Promise<Recipient[]> {
  const source = AUDIENCES[key].label;
  const fromLead = (lead: { id: string; email: string | null; contactName: string; companyName: string | null }): Recipient => ({
    email: lead.email ?? '',
    name: lead.contactName || null,
    company: lead.companyName,
    leadId: lead.id,
    source,
  });
  switch (key) {
    case 'clients_actifs': {
      const now = new Date();
      const leads = await prisma.lead.findMany({
        where: {
          stage: 'PAID',
          email: { not: null },
          serviceOrders: { some: { status: { not: 'CANCELLED' }, OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] } },
        },
        select: LEAD_SELECT,
        orderBy: { companyName: 'asc' },
      });
      return leads.map(fromLead);
    }
    case 'clients_tous': {
      const leads = await prisma.lead.findMany({ where: { stage: 'PAID', email: { not: null } }, select: LEAD_SELECT, orderBy: { companyName: 'asc' } });
      return leads.map(fromLead);
    }
    case 'prospects': {
      const leads = await prisma.lead.findMany({
        where: { stage: { notIn: ['PAID', 'LOST', 'ARCHIVED'] }, email: { not: null } },
        select: LEAD_SELECT,
        orderBy: { createdAt: 'desc' },
      });
      return leads.map(fromLead);
    }
    case 'membres': {
      const users = await prisma.user.findMany({
        where: { role: 'MEMBER', isActive: true },
        select: { email: true, displayName: true, profile: { select: { firstName: true, lastName: true } } },
        orderBy: { email: 'asc' },
      });
      return users.map((user) => ({
        email: user.email,
        name: [user.profile?.firstName, user.profile?.lastName].filter(Boolean).join(' ') || user.displayName || null,
        company: null,
        leadId: null,
        source,
      }));
    }
  }
}

/** « Nom <adresse> », « adresse ; Nom » ou une adresse seule, une par ligne (ou séparées par des virgules). */
export function parseExtraEmails(raw: string | null | undefined): { recipients: Recipient[]; invalid: string[] } {
  const recipients: Recipient[] = [];
  const invalid: string[] = [];
  for (const line of (raw ?? '').split(/[\n,]+/)) {
    const value = line.trim();
    if (!value) continue;
    const angle = value.match(/^(.*)<([^>]+)>$/);
    const [emailPart, namePart] = angle ? [angle[2], angle[1]] : value.split(/[;\t]/).map((p) => p.trim());
    const email = (emailPart ?? '').trim();
    if (!isValidEmail(email)) {
      invalid.push(value);
      continue;
    }
    recipients.push({ email, name: namePart?.replace(/^"|"$/g, '').trim() || null, company: null, leadId: null, source: 'Ajoutée à la main' });
  }
  return { recipients, invalid };
}

export interface AudienceInput {
  audiences: AudienceKey[];
  extraEmails?: string | null;
  excludedEmails?: string[] | null;
}

/** Destinataires dédoublonnés, sans les désinscrits ; les adresses décochées sont signalées. */
export async function buildRecipients(input: AudienceInput) {
  const lists = await Promise.all(input.audiences.map(audienceRecipients));
  const extra = parseExtraEmails(input.extraEmails);
  const unsubscribed = new Set((await prisma.emailUnsubscribe.findMany({ select: { email: true } })).map((u) => u.email));
  const excluded = new Set((input.excludedEmails ?? []).map(normalizeEmail));

  const byEmail = new Map<string, Recipient & { excluded: boolean }>();
  const skipped: { email: string; reason: string }[] = [];
  for (const recipient of [...lists.flat(), ...extra.recipients]) {
    const email = normalizeEmail(recipient.email);
    if (!isValidEmail(email)) continue;
    if (byEmail.has(email)) continue;
    if (unsubscribed.has(email)) {
      if (!skipped.some((s) => s.email === email)) skipped.push({ email, reason: 'Désinscrit' });
      continue;
    }
    byEmail.set(email, { ...recipient, email, excluded: excluded.has(email) });
  }
  const all = [...byEmail.values()];
  return { recipients: all, selected: all.filter((r) => !r.excluded), invalid: extra.invalid, skipped };
}

/** Nombre d'adresses de chaque public (avant dédoublonnage entre publics). */
export async function audienceCounts() {
  const entries = await Promise.all(
    AUDIENCE_KEYS.map(async (key) => {
      const list = await audienceRecipients(key);
      return [key, new Set(list.map((r) => normalizeEmail(r.email)).filter(isValidEmail)).size] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<AudienceKey, number>;
}
