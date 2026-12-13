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
// • Tous les prospects Odoo sont archivés (décision du 13/12/2026), y compris
//   sans nom complet (l'e-mail reprend le nom disponible) ou sans e-mail
//   valable (archivés sans envoi, noté au journal).
// • Les dossiers déjà avancés (visite, devis, facture) ne partent que si on le
//   demande explicitement : ce sont des ventes en cours.
// • Jamais deux fois : `offerSentAt` est posé AVANT l'envoi (et retiré si
//   l'envoi échoue). Une fiche dont l'e-mail est refusé n'est pas archivée, sauf
//   demande explicite (`skipEmail`).
// • L'envoi est lancé par un humain, destinataires sous les yeux, et espacé
//   pour ne pas passer pour du spam auprès du serveur de l'hébergeur.

/** Marque posée par prisma/import-odoo.ts sur les fiches reprises. */
const ODOO_TAG = 'Import Odoo';
export const OFFER_RATE = 15;
const DELAY_MS = 3_000;
const MAX_CONSECUTIVE_FAILURES = 5;
const ELIGIBLE_STAGES: LeadStage[] = ['REGISTERED', 'ASSIGNED', 'QUALIFIED', 'FOLLOW_UP'];

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;

/** Nom à écrire dans l'e-mail ; null si la fiche n'en a pas (e-mail ou téléphone à la place du nom). */
export function displayName(contactName: string): string | null {
  const name = contactName.trim().replace(/\s+/g, ' ');
  return !/\p{L}{2,}/u.test(name) || name.includes('@') || /^contact odoo$/i.test(name) ? null : name;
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

const hasValidEmail = (lead: Candidate) => Boolean(lead.email && EMAIL.test(lead.email.trim()));
const isInProgress = (lead: Candidate) => !ELIGIBLE_STAGES.includes(lead.stage) || Boolean(lead._count.quotes || lead._count.invoices || lead._count.serviceOrders);

// Fiches Odoo encore ouvertes. Une fiche rouverte après l'offre garde
// `archivedAt` : elle ne revient pas dans la campagne.
const pendingWhere: Prisma.LeadWhereInput = { channelDetail: ODOO_TAG, stage: { notIn: ['PAID', 'LOST', 'ARCHIVED'] }, archivedAt: null };

export function offerEmail(lead: { contactName: string; reference: string }) {
  const plainName = displayName(lead.contactName);
  const name = plainName ? escapeHtml(plainName) : null;
  return {
    subject: plainName ? `${plainName}, ${OFFER_RATE} % de réduction chez IN NETWORK` : `${OFFER_RATE} % de réduction chez IN NETWORK`,
    html: [
      name ? `<p>Bonjour <strong>${name}</strong>,</p>` : '<p>Bonjour,</p>',
      `<p>Vous avez déjà été en contact avec IN NETWORK. Pour vous accueillir dans nos espaces à Hydra, nous vous offrons <strong>${OFFER_RATE} % de réduction</strong>.</p>`,
      emailPanel(
        `<p style="margin:0 0 4px;font-size:34px;line-height:1.1;font-weight:bold;color:#D44835;">−${OFFER_RATE} %</p>`
          + `<p style="margin:0;">${name ? `Offre personnelle réservée à <strong>${name}</strong>` : 'Offre personnelle'}<br>Référence : <strong>${escapeHtml(lead.reference)}</strong></p>`,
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
  /** Fiches à traiter, archivées, et e-mails partis. */
  total: number;
  archived: number;
  sent: number;
  failures: { id: string; reference: string; contactName: string; email: string | null; error: string }[];
  stoppedReason: string | null;
  startedAt: string;
}
let run: Run | null = null;

export async function getOfferCampaign() {
  const [leads, archived] = await Promise.all([
    prisma.lead.findMany({ where: pendingWhere, select: SELECT, orderBy: { contactName: 'asc' } }),
    prisma.lead.count({ where: { channelDetail: ODOO_TAG, stage: 'ARCHIVED' } }),
  ]);
  const prospects = leads.map((lead) => ({
    id: lead.id,
    reference: lead.reference,
    contactName: lead.contactName,
    email: lead.email,
    phone: lead.phone,
    stageLabel: stageLabel(lead.stage, lead.circuit),
    inProgress: isInProgress(lead),
    // Déjà reçu (envoi interrompu juste avant l'archivage) : on archive sans renvoyer.
    willEmail: hasValidEmail(lead) && !lead.offerSentAt,
  }));
  return { rate: OFFER_RATE, prospects, archived, emailConfigured: isEmailConfigured(), run };
}

async function sampleEmail() {
  const { prospects } = await getOfferCampaign();
  return offerEmail(prospects.find((l) => l.willEmail && !l.inProgress) ?? { contactName: 'Prénom Nom', reference: 'LD-0000-0000' });
}

/** Aperçu : l'e-mail du premier destinataire, tel qu'il partira. */
export async function previewOffer() {
  const mail = await sampleEmail();
  return { subject: mail.subject, html: renderEmail(mail) };
}

/** Envoi de test, au compte connecté uniquement. */
export async function sendOfferTest(userId: string) {
  const [user, mail] = await Promise.all([prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } }), sampleEmail()]);
  await sendEmail({ to: user.email, subject: `[Test] ${mail.subject}`, html: mail.html });
  return { to: user.email };
}

export interface OfferOptions {
  ids: string[];
  /** Traiter aussi les dossiers avancés (visite, devis, facture). */
  includeInProgress?: boolean;
  /** Archiver sans écrire (adresses refusées par la messagerie). */
  skipEmail?: boolean;
}

export async function startOfferCampaign(options: OfferOptions, actorId: string) {
  if (run?.running) throw ApiError.conflict('Un envoi est déjà en cours.');
  const previous = run;
  const current: Run = { running: true, total: 0, archived: 0, sent: 0, failures: [], stoppedReason: null, startedAt: new Date().toISOString() };
  run = current;
  try {
    const { prospects } = await getOfferCampaign();
    const wanted = new Set(options.ids);
    const targets = prospects.filter((lead) => wanted.has(lead.id) && (options.includeInProgress || !lead.inProgress));
    if (!targets.length) throw ApiError.badRequest('Aucune fiche à traiter.');
    // Sans messagerie, sendEmail se contente d'écrire dans les logs : les fiches
    // seraient archivées sans que personne n'ait rien reçu.
    if (!options.skipEmail && targets.some((lead) => lead.willEmail) && env.nodeEnv === 'production' && !isEmailConfigured()) {
      throw ApiError.badRequest('Aucune messagerie n’est configurée sur le serveur : rien n’a été envoyé ni archivé.');
    }
    current.total = targets.length;
    void deliver(current, targets.map((lead) => lead.id), options, actorId)
      .catch((err) => {
        console.error('[offre Odoo] envoi interrompu', err);
        current.stoppedReason = 'L’envoi s’est interrompu. Les fiches non traitées restent dans la liste.';
      })
      .finally(() => {
        current.running = false;
      });
    return current;
  } catch (err) {
    run = previous;
    throw err;
  }
}

async function deliver(current: Run, ids: string[], options: OfferOptions, actorId: string) {
  let consecutive = 0;
  let emailed = false;
  for (const id of ids) {
    // Relue juste avant l'envoi : la fiche a pu avancer ou être close entre-temps.
    const read = () => prisma.lead.findFirst({ where: { id, ...pendingWhere }, select: SELECT });
    let lead = await read();
    if (lead && !options.skipEmail && hasValidEmail(lead) && !lead.offerSentAt && emailed) {
      await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
      lead = await read();
    }
    if (!lead || (isInProgress(lead) && !options.includeInProgress)) {
      current.total -= 1;
      continue;
    }

    let note = 'Fiche archivée sans e-mail : pas d’adresse valable.';
    if (lead.offerSentAt) note = `Fiche archivée (offre −${OFFER_RATE} % déjà envoyée).`;
    else if (options.skipEmail) note = 'Fiche archivée sans e-mail : adresse refusée par la messagerie.';
    else if (hasValidEmail(lead)) {
      const claimed = await prisma.lead.updateMany({ where: { id, offerSentAt: null }, data: { offerSentAt: new Date() } });
      if (!claimed.count) {
        current.total -= 1;
        continue;
      }
      const to = lead.email!.trim();
      emailed = true;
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
      note = `Offre −${OFFER_RATE} % envoyée à ${to}, puis fiche archivée. Réduction à appliquer si le client montre l’e-mail sur place.`;
    }
    await prisma.lead.update({ where: { id }, data: { stage: 'ARCHIVED', archivedAt: new Date(), nextActionAt: null, followUpReturnedAt: null } });
    await logActivity(id, { type: note.startsWith('Offre') ? 'EMAIL' : 'SYSTEM', content: `${note} Étape précédente : ${stageLabel(lead.stage, lead.circuit)}.`, authorId: actorId });
    current.archived += 1;
  }
}
