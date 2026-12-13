import type { LeadStage, Prisma } from '../../generated/prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { isEmailConfigured, sendEmail } from '../../lib/email';
import { emailButton, emailPanel, escapeHtml, renderEmail } from '../../lib/emailLayout';
import { ApiError } from '../../utils/apiResponse';
import { logActivity } from './leads.service';
import { stageLabel } from './workflow';

// Offre de retour aux clients repris d'Odoo (demande du 13/12/2026) : chacun
// reçoit un e-mail charté à son nom (−15 %), puis sa fiche est archivée. Sur
// place, le client montre l'e-mail ; l'équipe retrouve la fiche par son nom ou
// par la référence imprimée dans le message.
//
// • Jamais deux fois : `offerSentAt` est posé AVANT l'envoi (et retiré si
//   l'envoi échoue). Une fiche n'est archivée qu'une fois l'e-mail accepté.
// • Restent dans le CRM, avec leur motif : les fiches sans e-mail valable, sans
//   nom ET prénom, et les dossiers déjà avancés (visite, devis, facture).
// • L'envoi est lancé par un humain, destinataires sous les yeux, et espacé
//   pour ne pas passer pour du spam auprès du serveur de l'hébergeur.

/** Marque posée par prisma/import-odoo.ts sur les fiches reprises. */
const ODOO_TAG = 'Import Odoo';
export const OFFER_RATE = 15;
const DELAY_MS = 3_000;
const MAX_CONSECUTIVE_FAILURES = 5;
const ELIGIBLE_STAGES: LeadStage[] = ['REGISTERED', 'ASSIGNED', 'QUALIFIED', 'FOLLOW_UP'];

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;
const COMPANY = /(^|[\s.])(sarl|eurl|spa|sasu?|snc|ets|entreprise|soci[ée]t[ée]|agence|cabinet|groupe?|company|consulting)([\s.]|$)/i;

/** Nom et prénom : au moins deux mots, sans chiffre ni forme juridique. */
export function isFullName(name: string) {
  const value = name.trim();
  if (/[\d@]/.test(value) || COMPANY.test(value) || /^contact odoo/i.test(value)) return false;
  return value.split(/\s+/).filter((word) => /\p{L}{2,}/u.test(word)).length >= 2;
}

const SELECT = {
  id: true,
  reference: true,
  contactName: true,
  companyName: true,
  email: true,
  phone: true,
  stage: true,
  circuit: true,
  offerSentAt: true,
  _count: { select: { quotes: true, invoices: true, serviceOrders: true } },
} satisfies Prisma.LeadSelect;
type Candidate = Prisma.LeadGetPayload<{ select: typeof SELECT }>;

export type SkipReason = 'IN_PROGRESS' | 'NO_EMAIL' | 'NO_FULL_NAME' | 'INTERRUPTED';

function skipReason(lead: Candidate): SkipReason | null {
  if (lead.offerSentAt) return 'INTERRUPTED';
  if (!ELIGIBLE_STAGES.includes(lead.stage) || lead._count.quotes || lead._count.invoices || lead._count.serviceOrders) return 'IN_PROGRESS';
  if (!lead.email || !EMAIL.test(lead.email.trim())) return 'NO_EMAIL';
  if (!isFullName(lead.contactName)) return 'NO_FULL_NAME';
  return null;
}

// Fiches Odoo encore ouvertes. Une fiche rouverte après l'offre garde
// `archivedAt` : elle ne revient pas dans la campagne.
const pendingWhere: Prisma.LeadWhereInput = { channelDetail: ODOO_TAG, stage: { notIn: ['PAID', 'LOST', 'ARCHIVED'] }, archivedAt: null };

export function offerEmail(lead: { contactName: string; reference: string }) {
  const plainName = lead.contactName.trim().replace(/\s+/g, ' ');
  const name = escapeHtml(plainName);
  return {
    subject: `${plainName}, ${OFFER_RATE} % de réduction chez IN NETWORK`,
    html: [
      `<p>Bonjour <strong>${name}</strong>,</p>`,
      `<p>Vous avez déjà été en contact avec IN NETWORK. Pour vous accueillir dans nos espaces à Hydra, nous vous offrons <strong>${OFFER_RATE} % de réduction</strong>.</p>`,
      emailPanel(
        `<p style="margin:0 0 4px;font-size:34px;line-height:1.1;font-weight:bold;color:#D44835;">−${OFFER_RATE} %</p>`
          + `<p style="margin:0;">Offre personnelle réservée à <strong>${name}</strong><br>Référence : <strong>${escapeHtml(lead.reference)}</strong></p>`,
      ),
      '<h2>Comment en profiter</h2>',
      '<ol><li>Venez nous voir au N°08, Parc Paradou, Hydra.</li><li>Dites à l’accueil que vous avez reçu cet e-mail.</li><li>Montrez-le, sur votre téléphone ou imprimé.</li></ol>',
      emailButton('Découvrir nos services', `${env.appUrl.replace(/\/$/, '')}/services`),
      `<p>Une question avant de passer ? Appelez-nous au ${escapeHtml(env.company.phone)}.</p>`,
      '<p>À bientôt,<br>L’équipe IN NETWORK</p>',
      '<p style="margin:0;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#6B7290;">Vous ne souhaitez plus recevoir nos offres ? Répondez simplement « STOP » à cet e-mail.</p>',
    ].join(''),
  };
}

// --- Envoi en cours (une seule instance du serveur : état en mémoire) ----------

interface Run {
  running: boolean;
  total: number;
  sent: number;
  failures: { id: string; reference: string; contactName: string; email: string | null; error: string }[];
  stoppedReason: string | null;
  startedAt: string;
}
let run: Run | null = null;

export async function getOfferCampaign() {
  const [leads, archived] = await Promise.all([
    prisma.lead.findMany({ where: pendingWhere, select: SELECT, orderBy: { contactName: 'asc' } }),
    prisma.lead.count({ where: { channelDetail: ODOO_TAG, offerSentAt: { not: null }, archivedAt: { not: null } } }),
  ]);
  const ready: Pick<Candidate, 'id' | 'reference' | 'contactName' | 'companyName' | 'email'>[] = [];
  const skipped: (Pick<Candidate, 'id' | 'reference' | 'contactName' | 'companyName' | 'email' | 'phone'> & { reason: SkipReason })[] = [];
  for (const { id, reference, contactName, companyName, email, phone, ...rest } of leads) {
    const reason = skipReason({ id, reference, contactName, companyName, email, phone, ...rest });
    if (!reason) ready.push({ id, reference, contactName, companyName, email });
    // Pendant un envoi, la fiche en cours de traitement n'est pas une anomalie.
    else if (reason !== 'INTERRUPTED' || !run?.running) skipped.push({ id, reference, contactName, companyName, email, phone, reason });
  }
  return { rate: OFFER_RATE, ready, skipped, archived, emailConfigured: isEmailConfigured(), run };
}

/** Aperçu : l'e-mail du premier destinataire, tel qu'il partira. */
export async function previewOffer() {
  const { ready } = await getOfferCampaign();
  const mail = offerEmail(ready[0] ?? { contactName: 'Prénom Nom', reference: 'LD-0000-0000' });
  return { subject: mail.subject, html: renderEmail(mail) };
}

/** Envoi de test, au compte connecté uniquement. */
export async function sendOfferTest(userId: string) {
  const [user, { ready }] = await Promise.all([prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } }), getOfferCampaign()]);
  const mail = offerEmail(ready[0] ?? { contactName: 'Prénom Nom', reference: 'LD-0000-0000' });
  await sendEmail({ to: user.email, subject: `[Test] ${mail.subject}`, html: mail.html });
  return { to: user.email };
}

export async function startOfferCampaign(ids: string[], actorId: string) {
  if (run?.running) throw ApiError.conflict('Un envoi est déjà en cours.');
  // Sans messagerie, sendEmail se contente d'écrire dans les logs : les fiches
  // seraient archivées sans que personne n'ait rien reçu.
  if (env.nodeEnv === 'production' && !isEmailConfigured()) throw ApiError.badRequest('Aucune messagerie n’est configurée sur le serveur : rien n’a été envoyé.');
  const current: Run = { running: true, total: 0, sent: 0, failures: [], stoppedReason: null, startedAt: new Date().toISOString() };
  run = current;
  try {
    const { ready } = await getOfferCampaign();
    const wanted = new Set(ids);
    const recipients = ready.filter((lead) => wanted.has(lead.id));
    if (!recipients.length) throw ApiError.badRequest('Aucun destinataire à qui envoyer l’offre.');
    current.total = recipients.length;
    void deliver(current, recipients.map((lead) => lead.id), actorId)
      .catch((err) => {
        console.error('[offre Odoo] envoi interrompu', err);
        current.stoppedReason = 'L’envoi s’est interrompu. Les fiches non traitées restent dans la liste.';
      })
      .finally(() => {
        current.running = false;
      });
    return current;
  } catch (err) {
    run = null;
    throw err;
  }
}

async function deliver(current: Run, ids: string[], actorId: string) {
  let consecutive = 0;
  for (const [index, id] of ids.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    // Relue juste avant l'envoi : la fiche a pu avancer entre-temps.
    const lead = await prisma.lead.findUnique({ where: { id }, select: SELECT });
    if (!lead || lead.stage === 'ARCHIVED' || skipReason(lead)) {
      current.total -= 1;
      continue;
    }
    const claimed = await prisma.lead.updateMany({ where: { id, offerSentAt: null }, data: { offerSentAt: new Date() } });
    if (!claimed.count) {
      current.total -= 1;
      continue;
    }
    const to = lead.email!.trim();
    try {
      await sendEmail({ to, ...offerEmail(lead) });
    } catch (err) {
      await prisma.lead.update({ where: { id }, data: { offerSentAt: null } });
      current.failures.push({ id, reference: lead.reference, contactName: lead.contactName, email: to, error: err instanceof Error ? err.message : 'Envoi refusé' });
      consecutive += 1;
      if (consecutive >= MAX_CONSECUTIVE_FAILURES) {
        current.stoppedReason = `Envoi arrêté après ${MAX_CONSECUTIVE_FAILURES} échecs d’affilée : vérifiez la messagerie, puis relancez. Les fiches restantes n’ont pas été touchées.`;
        return;
      }
      continue;
    }
    consecutive = 0;
    current.sent += 1;
    await prisma.lead.update({
      where: { id },
      data: { stage: 'ARCHIVED', archivedAt: new Date(), nextActionAt: null, followUpReturnedAt: null },
    });
    await logActivity(id, {
      type: 'EMAIL',
      content: `Offre −${OFFER_RATE} % envoyée à ${to} au nom de ${lead.contactName}, puis fiche archivée (étape précédente : ${stageLabel(lead.stage, lead.circuit)}). Réduction à appliquer si le client montre l’e-mail sur place.`,
      authorId: actorId,
    });
  }
}
