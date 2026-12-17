import type { DeliveryPole, ServiceOrderStatus } from '../../generated/prisma/client';
import { getSettings } from '../settings/settings.service';
import { prisma } from '../../lib/prisma';
import { ApiError } from '../../utils/apiResponse';
import { activateMember, ensureMemberAccount } from './activation.service';
import {
  CHECKLISTS,
  PLAN_CHECKLIST,
  POLE_CHECKLIST,
  POLE_LABEL,
  addMonths,
  addPeriod,
  creationChecklist,
  poleAssignee,
} from './fulfilment.service';
import { getLead, logActivity, memberIdForEmail } from './leads.service';
import { formatAmount } from './money';
import { assertLeadAccess, type StaffScope } from './scope';
import { notifyUsers } from './staff';

// Client existant (demande du 09/12/2026) : parmi les prospects repris d'Odoo,
// certains sont déjà clients. L'Office Manager les enregistre directement,
// sans devis, proforma ni facture : la fiche passe à « Payé », les services en
// cours (formule, bureau, domiciliation…) sont ajoutés au panier du membre avec
// leurs dates, et son espace membre est créé et activé (accès envoyés par
// e-mail). Aucune facture n'est émise ni aucune commission calculée : ces
// ventes ont été faites avant la plateforme. Les services repris n'ont pas de
// facture (ServiceOrder.invoiceId = null).

export interface ExistingServiceInput {
  description: string;
  serviceId?: string | null;
  planId?: string | null;
  spaceId?: string | null;
  tierLabel?: string | null;
  quantity?: number;
  /** Montant HT déjà réglé par le client (pour mémoire). */
  amount?: number | null;
  startsAt: Date;
  /** Échéance ; à défaut, calculée d'après la formule ou la durée du service. */
  expiresAt?: Date | null;
  /** ACTIVE = en place ; IN_PROGRESS = encore en cours de mise en place. */
  state: 'ACTIVE' | 'IN_PROGRESS';
}

export interface ExistingClientInput {
  clientSince: Date;
  vatExempt: boolean;
  createAccount: boolean;
  /** false : espace créé sans envoyer les accès (import en masse). */
  sendAccess?: boolean;
  history?: string | null;
  services: ExistingServiceInput[];
}

const dateFr = (date: Date) => date.toLocaleDateString('fr-FR', { timeZone: 'Africa/Algiers' });

export async function registerExistingClient(leadId: string, input: ExistingClientInput, actorId: string, scope?: StaffScope) {
  await assertLeadAccess(scope, leadId);
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) throw ApiError.notFound('Lead introuvable');
  if (lead.stage === 'PAID') throw ApiError.conflict('Ce prospect est déjà enregistré comme client.');
  if (input.clientSince > new Date()) throw ApiError.badRequest('La date « client depuis le » ne peut pas être dans le futur.');
  for (const service of input.services) {
    if (service.expiresAt && service.expiresAt <= service.startsAt) {
      throw ApiError.badRequest(`« ${service.description} » : l’échéance doit être après la date de début.`);
    }
  }

  // --- Espace membre : vérifié avant toute écriture.
  if (input.createAccount) {
    if (!lead.email) {
      throw ApiError.badRequest('Ajoutez l’adresse e-mail du client sur la fiche pour lui créer son espace membre, ou décochez la création de l’espace.');
    }
    const owner = await prisma.user.findUnique({ where: { email: lead.email }, select: { role: true } });
    if (owner && owner.role !== 'MEMBER') throw ApiError.conflict('Cette adresse e-mail appartient à un compte de l’équipe : indiquez l’adresse du client.');
  }

  await prisma.lead.update({
    where: { id: leadId },
    data: {
      vatExempt: input.vatExempt,
      circuit: lead.circuit ?? 'OFFICE_MANAGER',
      assignedToId: lead.assignedToId ?? actorId,
      assignedAt: lead.assignedAt ?? new Date(),
    },
  });

  let memberId = lead.userId;
  if (input.createAccount) {
    memberId = await ensureMemberAccount(leadId, {
      silent: input.sendAccess === false,
      intro: 'Vous êtes client d’IN NETWORK : votre espace membre est ouvert. Vous y retrouvez vos services, leurs échéances, vos documents et l’équipe IN NETWORK.',
    });
  } else if (!memberId) {
    // Pas de création, mais un compte qui existe déjà à cette adresse est rattaché.
    memberId = await memberIdForEmail(lead.email);
    if (memberId) await prisma.lead.update({ where: { id: leadId }, data: { userId: memberId } });
  }
  const member = memberId ? await prisma.user.findUnique({ where: { id: memberId }, select: { referentId: true } }) : null;

  // --- Services en cours : ajoutés au panier du membre avec leurs dates.
  const serviceIds = input.services.map((s) => s.serviceId).filter((id): id is string => Boolean(id));
  const planIds = input.services.map((s) => s.planId).filter((id): id is string => Boolean(id));
  const [catalogue, plans] = await Promise.all([
    serviceIds.length ? prisma.serviceCatalogItem.findMany({ where: { id: { in: serviceIds } }, select: { id: true, slug: true, pole: true, subsidiary: true, durationMonths: true } }) : [],
    planIds.length ? prisma.membershipPlan.findMany({ where: { id: { in: planIds } } }) : [],
  ]);

  const now = new Date();
  // Import sans e-mail : les alertes d'échéance dont la date est déjà passée
  // (contrat à 20 jours de la fin : J-60 et J-30) sont notées comme faites, sinon
  // les automatisations écriraient au client dans l'heure. Les suivantes partent normalement.
  const alertDays = input.sendAccess === false ? [...(await getSettings()).expiryAlertDays].sort((a, b) => b - a) : [];
  const alreadyDue = (expiresAt: Date | null, index: number) =>
    expiresAt && alertDays[index] !== undefined && expiresAt.getTime() <= now.getTime() + alertDays[index] * 86_400_000 ? now : null;
  const owner = lead.assignedToId ?? actorId;
  const summary: string[] = [];
  for (const line of input.services) {
    const plan = line.planId ? plans.find((p) => p.id === line.planId) : undefined;
    const service = line.serviceId ? catalogue.find((s) => s.id === line.serviceId) : undefined;
    const pole: DeliveryPole = plan || line.spaceId ? 'SPACES' : service?.pole ?? 'SPACES';
    const quantity = Math.max(1, Math.round(line.quantity ?? 1));
    const expiresAt =
      line.expiresAt ?? (plan ? addPeriod(line.startsAt, plan.billingCycle, quantity) : service?.durationMonths ? addMonths(line.startsAt, service.durationMonths) : null);
    const active = line.state === 'ACTIVE';
    const status: ServiceOrderStatus = active ? 'DONE' : 'IN_PROGRESS';
    const title = line.description.length > 180 ? `${line.description.slice(0, 177)}...` : line.description;

    let subscriptionId: string | undefined;
    if (plan && memberId) {
      const subscription = await prisma.subscription.create({
        data: { userId: memberId, planId: plan.id, status: expiresAt && expiresAt < now ? 'EXPIRED' : 'ACTIVE', startDate: line.startsAt, endDate: expiresAt ?? addPeriod(line.startsAt, plan.billingCycle, quantity) },
      });
      subscriptionId = subscription.id;
    }

    // Un service déjà en place n'a plus de checklist de livraison ; un service
    // encore en cours reprend celle d'un service vendu sur la plateforme.
    const checklist = active
      ? []
      : plan
        ? PLAN_CHECKLIST
        : service?.slug === 'creation-entreprise'
          ? creationChecklist(line.tierLabel)
          : (service?.slug && CHECKLISTS[service.slug]) || POLE_CHECKLIST[pole];
    const assignedToId = active ? owner : await poleAssignee(pole, owner, member?.referentId ?? null);

    await prisma.serviceOrder.create({
      data: {
        leadId,
        userId: memberId,
        title,
        pole,
        subsidiary: service?.subsidiary,
        amount: line.amount ?? null,
        spaceId: line.spaceId ?? null,
        status,
        assignedToId,
        startedAt: line.startsAt,
        completedAt: active ? line.startsAt : null,
        startsAt: line.startsAt,
        expiresAt,
        alert60At: alreadyDue(expiresAt, 0),
        alert30At: alreadyDue(expiresAt, 1),
        alert7At: alreadyDue(expiresAt, 2),
        subscriptionId,
        notes: `Service repris lors de l’enregistrement du client existant (client depuis le ${dateFr(input.clientSince)}).`,
        tasks: {
          create: [
            { title: 'Service repris (client existant, sans facture sur la plateforme)', position: 0, isDone: true, doneAt: now },
            ...checklist.map((taskTitle, index) => ({ title: taskTitle, position: index + 1 })),
          ],
        },
      },
    });
    if (!active && assignedToId && assignedToId !== actorId) {
      await notifyUsers([assignedToId], 'service_to_deliver', `Service à finaliser · ${POLE_LABEL[pole]}`, title, '/admin/lancements');
    }
    summary.push(
      `• ${title} — du ${dateFr(line.startsAt)}${expiresAt ? ` au ${dateFr(expiresAt)}` : ', sans échéance'}${active ? '' : ' (en cours de mise en place)'}${line.amount ? ` — ${formatAmount(line.amount)} HT réglés` : ''}`,
    );
  }

  // --- La fiche devient fiche client, sans passer par devis et facture.
  await prisma.lead.update({
    where: { id: leadId },
    data: { stage: 'PAID', wonAt: input.clientSince, nextActionAt: null, followUpReturnedAt: null },
  });
  await logActivity(leadId, {
    content: [
      `Client existant enregistré directement (sans devis ni facture) — client depuis le ${dateFr(input.clientSince)}.`,
      summary.length ? `Services en cours :\n${summary.join('\n')}` : 'Aucun service en cours repris.',
      input.vatExempt ? 'Client non assujetti à la TVA : il recevra des bons au lieu de factures.' : '',
    ]
      .filter(Boolean)
      .join('\n'),
    authorId: actorId,
  });
  if (input.history?.trim()) {
    await logActivity(leadId, { type: 'NOTE', content: `Historique du client :\n${input.history.trim()}`, authorId: actorId });
  }

  if (memberId) {
    await activateMember(memberId, leadId, actorId, { welcome: false });
    if (input.services.length) {
      await notifyUsers([memberId], 'service_launched', 'Vos services IN NETWORK', 'Retrouvez vos services en cours et leurs échéances dans « Mes services ».', '/dashboard/services');
    }
  }
  return getLead(leadId, scope);
}
