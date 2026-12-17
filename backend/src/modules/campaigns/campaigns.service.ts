import crypto from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { isEmailConfigured, sendEmail } from '../../lib/email';
import { escapeHtml, renderEmail } from '../../lib/emailLayout';
import { ApiError } from '../../utils/apiResponse';
import { logActivity } from '../crm/leads.service';
import { blocksSchema, renderBlocks, renderHero, renderSubject, type Block, type MergeValues } from './blocks';
import { BUILT_IN_TEMPLATES } from './builtins';
import { AUDIENCE_KEYS, AUDIENCES, audienceCounts, buildRecipients, normalizeEmail, type AudienceKey } from './audience';

// Campagnes e-mailing (demande du 16/12/2026). Une campagne part d'un modèle,
// se modifie librement tant qu'elle est en brouillon, puis s'envoie aux
// destinataires affichés avant l'envoi. L'envoi est espacé (comme l'offre
// Odoo) pour ne pas passer pour du spam auprès de l'hébergeur, reprend après un
// redémarrage du serveur, et s'arrête de lui-même après plusieurs échecs de
// suite. Chaque e-mail porte un lien de désinscription.

const DELAY_MS = 3_000;
const MAX_CONSECUTIVE_FAILURES = 5;

const asBlocks = (value: Prisma.JsonValue): Block[] => {
  const parsed = blocksSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
};
const asAudiences = (value: Prisma.JsonValue): AudienceKey[] =>
  Array.isArray(value) ? (value.filter((v) => typeof v === 'string' && (AUDIENCE_KEYS as string[]).includes(v)) as AudienceKey[]) : [];
const asStrings = (value: Prisma.JsonValue | null): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

// --- Désinscription -----------------------------------------------------------

const unsubscribeToken = (email: string) =>
  crypto.createHmac('sha256', env.jwt.accessSecret).update(`unsubscribe:${normalizeEmail(email)}`).digest('hex').slice(0, 32);

export const unsubscribeUrl = (email: string) =>
  `${env.publicApiUrl.replace(/\/$/, '')}/api/campaigns/unsubscribe?e=${encodeURIComponent(normalizeEmail(email))}&t=${unsubscribeToken(email)}`;

export async function unsubscribe(email: string, token: string) {
  const address = normalizeEmail(email);
  const expected = unsubscribeToken(address);
  if (!token || token.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return false;
  await prisma.emailUnsubscribe.upsert({ where: { email: address }, update: {}, create: { email: address } });
  // Une campagne en cours ne lui écrit plus.
  await prisma.emailCampaignRecipient.updateMany({ where: { email: address, status: 'PENDING' }, data: { status: 'SKIPPED', error: 'Désinscrit' } });
  return true;
}

// --- Rendu ----------------------------------------------------------------------

function renderFor(content: { subject: string; blocks: Block[] }, values: MergeValues & { email?: string | null }) {
  const footer = values.email
    ? `<p style="margin:28px 0 0;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.5;color:#6B7290;">Vous ne souhaitez plus recevoir nos e-mails d’information ? <a href="${escapeHtml(unsubscribeUrl(values.email))}" style="color:#6B7290;font-weight:normal;">Se désinscrire</a>.</p>`
    : '';
  const subject = renderSubject(content.subject, values) || 'IN NETWORK';
  const [first, ...rest] = content.blocks;
  const hero = first?.type === 'hero' ? renderHero(first, values) : undefined;
  // Document complet : sendEmail n'ajoute plus rien autour.
  return { subject, html: renderEmail({ subject, hero, html: renderBlocks(hero ? rest : content.blocks, values) + footer }) };
}

const SAMPLE: MergeValues = { nom: 'Karim Benali', entreprise: 'EURL Exemple', email: 'client@exemple.dz' };

/** Aperçu du message tel qu'il partira (document complet, dans la charte). */
export function preview(content: { subject: string; blocks: Block[] }, values: MergeValues = SAMPLE) {
  return renderFor(content, values);
}

// --- Modèles ------------------------------------------------------------------

export async function ensureBuiltInTemplates() {
  const existing = new Set((await prisma.emailTemplate.findMany({ where: { builtIn: { not: null } }, select: { builtIn: true } })).map((t) => t.builtIn));
  for (const template of BUILT_IN_TEMPLATES) {
    if (existing.has(template.key)) continue;
    await prisma.emailTemplate.create({
      data: { builtIn: template.key, name: template.name, description: template.description, subject: template.subject, blocks: template.blocks },
    });
  }
}

const ORDER = BUILT_IN_TEMPLATES.map((t) => t.key as string);

export async function listTemplates() {
  await ensureBuiltInTemplates();
  const templates = await prisma.emailTemplate.findMany({ orderBy: { createdAt: 'asc' } });
  return templates
    .sort((a, b) => {
      const ra = a.builtIn ? ORDER.indexOf(a.builtIn) : ORDER.length;
      const rb = b.builtIn ? ORDER.indexOf(b.builtIn) : ORDER.length;
      return ra - rb || a.createdAt.getTime() - b.createdAt.getTime();
    })
    .map((t) => ({ ...t, blocks: asBlocks(t.blocks) }));
}

export async function getTemplate(id: string) {
  const template = await prisma.emailTemplate.findUnique({ where: { id } });
  if (!template) throw ApiError.notFound('Modèle introuvable.');
  return { ...template, blocks: asBlocks(template.blocks) };
}

export interface TemplateInput {
  name: string;
  description?: string | null;
  subject: string;
  blocks: Block[];
}

export async function createTemplate(input: TemplateInput & { fromId?: string | null }, actorId: string) {
  let base: TemplateInput = input;
  if (input.fromId) {
    const source = await getTemplate(input.fromId);
    base = { name: input.name || `${source.name} (copie)`, description: source.description, subject: source.subject, blocks: source.blocks };
  }
  return prisma.emailTemplate.create({
    data: { name: base.name, description: base.description ?? null, subject: base.subject, blocks: base.blocks, createdById: actorId, updatedById: actorId },
  });
}

export async function updateTemplate(id: string, input: Partial<TemplateInput>, actorId: string) {
  await getTemplate(id);
  return prisma.emailTemplate.update({
    where: { id },
    data: { name: input.name, description: input.description, subject: input.subject, blocks: input.blocks, updatedById: actorId },
  });
}

/** Modèle fourni : revenir au texte d'origine. */
export async function restoreTemplate(id: string, actorId: string) {
  const template = await getTemplate(id);
  const original = BUILT_IN_TEMPLATES.find((t) => t.key === template.builtIn);
  if (!original) throw ApiError.badRequest('Seuls les modèles fournis par IN NETWORK peuvent être rétablis.');
  return prisma.emailTemplate.update({
    where: { id },
    data: { name: original.name, description: original.description, subject: original.subject, blocks: original.blocks, updatedById: actorId },
  });
}

export async function deleteTemplate(id: string) {
  const template = await getTemplate(id);
  if (template.builtIn) throw ApiError.badRequest('Ce modèle est fourni par IN NETWORK : il peut être modifié, pas supprimé.');
  await prisma.emailTemplate.delete({ where: { id } });
}

// --- Campagnes ------------------------------------------------------------------

async function counts(campaignIds: string[]) {
  const rows = await prisma.emailCampaignRecipient.groupBy({ by: ['campaignId', 'status'], where: { campaignId: { in: campaignIds } }, _count: { _all: true } });
  const result = new Map<string, { total: number; sent: number; failed: number; pending: number; skipped: number }>();
  for (const id of campaignIds) result.set(id, { total: 0, sent: 0, failed: 0, pending: 0, skipped: 0 });
  for (const row of rows) {
    const entry = result.get(row.campaignId)!;
    entry.total += row._count._all;
    if (row.status === 'SENT') entry.sent += row._count._all;
    if (row.status === 'FAILED') entry.failed += row._count._all;
    if (row.status === 'PENDING') entry.pending += row._count._all;
    if (row.status === 'SKIPPED') entry.skipped += row._count._all;
  }
  return result;
}

async function staffNames(ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, displayName: true, email: true } });
  return new Map(users.map((u) => [u.id, u.displayName || u.email]));
}

export async function listCampaigns() {
  const campaigns = await prisma.emailCampaign.findMany({ orderBy: { createdAt: 'desc' }, include: { template: { select: { name: true } } } });
  const [stats, names] = await Promise.all([counts(campaigns.map((c) => c.id)), staffNames(campaigns.flatMap((c) => [c.createdById, c.sentById]))]);
  return campaigns.map((c) => ({
    id: c.id,
    name: c.name,
    subject: c.subject,
    status: c.status,
    templateName: c.template?.name ?? null,
    audiences: asAudiences(c.audiences),
    createdAt: c.createdAt,
    startedAt: c.startedAt,
    finishedAt: c.finishedAt,
    createdBy: names.get(c.createdById) ?? null,
    sentBy: c.sentById ? names.get(c.sentById) ?? null : null,
    stats: stats.get(c.id)!,
  }));
}

export async function getCampaign(id: string) {
  const campaign = await prisma.emailCampaign.findUnique({ where: { id }, include: { template: { select: { id: true, name: true } } } });
  if (!campaign) throw ApiError.notFound('Campagne introuvable.');
  const [stats, names, recipients] = await Promise.all([
    counts([id]),
    staffNames([campaign.createdById, campaign.sentById]),
    campaign.status === 'DRAFT'
      ? Promise.resolve([])
      : prisma.emailCampaignRecipient.findMany({ where: { campaignId: id }, orderBy: [{ status: 'asc' }, { email: 'asc' }] }),
  ]);
  return {
    ...campaign,
    blocks: asBlocks(campaign.blocks),
    audiences: asAudiences(campaign.audiences),
    excludedEmails: asStrings(campaign.excludedEmails),
    createdBy: names.get(campaign.createdById) ?? null,
    sentBy: campaign.sentById ? names.get(campaign.sentById) ?? null : null,
    stats: stats.get(id)!,
    recipients,
    emailConfigured: isEmailConfigured(),
  };
}

export async function createCampaign(input: { templateId?: string | null; name?: string | null }, actorId: string) {
  await ensureBuiltInTemplates();
  const template = input.templateId
    ? await getTemplate(input.templateId)
    : await prisma.emailTemplate.findUniqueOrThrow({ where: { builtIn: 'standard' } }).then((t) => ({ ...t, blocks: asBlocks(t.blocks) }));
  const date = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  return prisma.emailCampaign.create({
    data: {
      name: input.name?.trim() || `${template.name} — ${date}`,
      subject: template.subject,
      blocks: template.blocks,
      templateId: template.id,
      audiences: ['clients_actifs'],
      createdById: actorId,
    },
  });
}

async function draft(id: string) {
  const campaign = await prisma.emailCampaign.findUnique({ where: { id } });
  if (!campaign) throw ApiError.notFound('Campagne introuvable.');
  if (campaign.status !== 'DRAFT') throw ApiError.conflict('Cette campagne est déjà partie : dupliquez-la pour en préparer une nouvelle.');
  return campaign;
}

export interface CampaignPatch {
  name?: string;
  subject?: string;
  blocks?: Block[];
  audiences?: AudienceKey[];
  extraEmails?: string | null;
  excludedEmails?: string[];
}

export async function updateCampaign(id: string, patch: CampaignPatch) {
  await draft(id);
  return prisma.emailCampaign.update({
    where: { id },
    data: {
      name: patch.name,
      subject: patch.subject,
      blocks: patch.blocks,
      audiences: patch.audiences,
      extraEmails: patch.extraEmails,
      excludedEmails: patch.excludedEmails?.map(normalizeEmail),
    },
  });
}

export async function deleteCampaign(id: string) {
  await draft(id);
  await prisma.emailCampaign.delete({ where: { id } });
}

export async function duplicateCampaign(id: string, actorId: string) {
  const source = await prisma.emailCampaign.findUnique({ where: { id } });
  if (!source) throw ApiError.notFound('Campagne introuvable.');
  return prisma.emailCampaign.create({
    data: {
      name: `${source.name} (copie)`,
      subject: source.subject,
      blocks: source.blocks as Prisma.InputJsonValue,
      templateId: source.templateId,
      audiences: source.audiences as Prisma.InputJsonValue,
      extraEmails: source.extraEmails,
      createdById: actorId,
    },
  });
}

/** Publics (avec leur nombre d'adresses) et destinataires de la campagne, avant l'envoi. */
export async function campaignRecipients(id: string) {
  const campaign = await prisma.emailCampaign.findUnique({ where: { id } });
  if (!campaign) throw ApiError.notFound('Campagne introuvable.');
  const [built, audienceSizes] = await Promise.all([
    buildRecipients({ audiences: asAudiences(campaign.audiences), extraEmails: campaign.extraEmails, excludedEmails: asStrings(campaign.excludedEmails) }),
    audienceCounts(),
  ]);
  return {
    audiences: AUDIENCE_KEYS.map((key) => ({ key, ...AUDIENCES[key], count: audienceSizes[key] })),
    recipients: built.recipients,
    selectedCount: built.selected.length,
    invalid: built.invalid,
    skipped: built.skipped,
  };
}

export async function campaignPreview(id: string) {
  const campaign = await prisma.emailCampaign.findUnique({ where: { id } });
  if (!campaign) throw ApiError.notFound('Campagne introuvable.');
  return preview({ subject: campaign.subject, blocks: asBlocks(campaign.blocks) });
}

/** Envoi de test au compte connecté, avec ses propres nom et adresse. */
export async function sendTest(content: { subject: string; blocks: Block[] }, userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, displayName: true } });
  const mail = renderFor(content, { nom: user.displayName ?? SAMPLE.nom, entreprise: SAMPLE.entreprise, email: user.email });
  await sendEmail({ to: user.email, subject: `[Test] ${mail.subject}`, html: mail.html, replyTo: env.company.email });
  return { to: user.email };
}

export async function startCampaign(id: string, actorId: string) {
  const campaign = await draft(id);
  const blocks = asBlocks(campaign.blocks);
  if (!campaign.subject.trim()) throw ApiError.badRequest('Ajoutez un objet à l’e-mail.');
  if (!blocks.length) throw ApiError.badRequest('Le message est vide.');
  if (env.nodeEnv === 'production' && !isEmailConfigured()) {
    throw ApiError.badRequest('Aucune messagerie n’est configurée sur le serveur : rien n’a été envoyé.');
  }
  // Liens de désinscription et images ajoutées pointent vers cette adresse.
  if (env.nodeEnv === 'production' && /\/\/(localhost|127\.0\.0\.1)/.test(env.publicApiUrl)) {
    throw ApiError.badRequest('L’adresse publique de l’API (PUBLIC_API_URL) n’est pas configurée sur le serveur : rien n’a été envoyé.');
  }
  const { selected } = await buildRecipients({ audiences: asAudiences(campaign.audiences), extraEmails: campaign.extraEmails, excludedEmails: asStrings(campaign.excludedEmails) });
  if (!selected.length) throw ApiError.badRequest('Aucun destinataire : choisissez un public ou ajoutez des adresses.');

  // Passage au statut « envoi » une seule fois, même si l'on clique deux fois.
  const claimed = await prisma.emailCampaign.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SENDING', sentById: actorId, startedAt: new Date() } });
  if (!claimed.count) throw ApiError.conflict('Cette campagne est déjà en cours d’envoi.');
  await prisma.emailCampaignRecipient.createMany({
    data: selected.map((r) => ({ campaignId: id, email: r.email, name: r.name, company: r.company, leadId: r.leadId })),
    skipDuplicates: true,
  });
  kick();
  return getCampaign(id);
}

export async function stopCampaign(id: string, actorId: string) {
  const names = await staffNames([actorId]);
  const stopped = await prisma.emailCampaign.updateMany({
    where: { id, status: 'SENDING' },
    data: { status: 'STOPPED', stoppedReason: `Arrêtée par ${names.get(actorId) ?? 'un membre de l’équipe'} le ${new Date().toLocaleString('fr-FR')}.` },
  });
  if (!stopped.count) throw ApiError.conflict('Cette campagne n’est pas en cours d’envoi.');
  return getCampaign(id);
}

/** Reprendre une campagne arrêtée : les adresses déjà servies ne reçoivent rien de plus ; les échecs sont retentés. */
export async function resumeCampaign(id: string) {
  await prisma.emailCampaignRecipient.updateMany({ where: { campaignId: id, status: 'FAILED' }, data: { status: 'PENDING', error: null } });
  const resumed = await prisma.emailCampaign.updateMany({ where: { id, status: { in: ['STOPPED', 'SENT'] } }, data: { status: 'SENDING', stoppedReason: null, finishedAt: null } });
  if (!resumed.count) throw ApiError.conflict('Cette campagne ne peut pas être reprise.');
  kick();
  return getCampaign(id);
}

// --- Envoi (une seule instance du serveur : un seul envoi à la fois) ----------

let worker: Promise<void> | null = null;

function kick() {
  if (worker) return;
  worker = drain()
    .catch((err) => console.error('[campagnes] envoi interrompu', err))
    .finally(() => {
      worker = null;
    });
}

/** Au démarrage du serveur : reprendre les envois interrompus par un redémarrage. */
export function resumeInterruptedCampaigns() {
  void prisma.emailCampaign
    .count({ where: { status: 'SENDING' } })
    .then((n) => {
      if (n) {
        console.log(`[campagnes] reprise de ${n} envoi(s) interrompu(s)`);
        kick();
      }
    })
    .catch((err) => console.error('[campagnes] reprise impossible', err));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function drain() {
  for (;;) {
    const campaign = await prisma.emailCampaign.findFirst({ where: { status: 'SENDING' }, orderBy: { startedAt: 'asc' } });
    if (!campaign) return;
    await deliver(campaign.id);
  }
}

async function deliver(campaignId: string) {
  let consecutive = 0;
  let first = true;
  for (;;) {
    // La pause vient avant la lecture du statut : un arrêt ou une désinscription
    // pendant ces quelques secondes est pris en compte tout de suite.
    if (!first) await sleep(DELAY_MS);
    first = false;
    const campaign = await prisma.emailCampaign.findUnique({ where: { id: campaignId } });
    if (!campaign || campaign.status !== 'SENDING') return;
    const recipient = await prisma.emailCampaignRecipient.findFirst({ where: { campaignId, status: 'PENDING' }, orderBy: { createdAt: 'asc' } });
    if (!recipient) {
      await prisma.emailCampaign.updateMany({ where: { id: campaignId, status: 'SENDING' }, data: { status: 'SENT', finishedAt: new Date() } });
      return;
    }

    const content = { subject: campaign.subject, blocks: asBlocks(campaign.blocks) };
    const mail = renderFor(content, { nom: recipient.name, entreprise: recipient.company, email: recipient.email });
    try {
      await sendEmail({ to: recipient.email, subject: mail.subject, html: mail.html, replyTo: env.company.email });
      await prisma.emailCampaignRecipient.update({ where: { id: recipient.id }, data: { status: 'SENT', sentAt: new Date(), error: null } });
      consecutive = 0;
      if (recipient.leadId) {
        await logActivity(recipient.leadId, { type: 'EMAIL', content: `E-mail de la campagne « ${campaign.name} » envoyé à ${recipient.email} : « ${mail.subject} ».`, authorId: campaign.sentById }).catch(() => undefined);
      }
    } catch (err) {
      consecutive += 1;
      const message = err instanceof Error ? err.message : String(err);
      await prisma.emailCampaignRecipient.update({ where: { id: recipient.id }, data: { status: 'FAILED', error: message.slice(0, 1000) } });
      if (consecutive >= MAX_CONSECUTIVE_FAILURES) {
        await prisma.emailCampaign.updateMany({
          where: { id: campaignId, status: 'SENDING' },
          data: { status: 'STOPPED', stoppedReason: `Envoi arrêté après ${MAX_CONSECUTIVE_FAILURES} échecs de suite (dernier : ${message.slice(0, 300)}). Vérifiez la messagerie puis reprenez l’envoi.` },
        });
        return;
      }
    }
  }
}
