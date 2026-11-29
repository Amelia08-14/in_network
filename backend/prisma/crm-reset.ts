import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../src/generated/prisma/client';
import { env } from '../src/config/env';
import { CHANNEL_LABEL, PIPELINE_LABEL, STAGE_LABEL } from '../src/modules/crm/workflow';

// Remise à zéro COMPLÈTE du CRM et des clients (décision du 29/11/2026) :
// l'équipe repart de zéro ; l'Office Manager ressaisit ensuite les vrais
// clients à partir du classeur Excel produit ici.
//
//   npm run crm:reset
//
// 1. SAUVEGARDE dans backups/crm-reset-<date>/ :
//      • base-complete.sql   dump MySQL complet (si mysqldump est installé)
//      • crm.json            toutes les lignes supprimées, telles quelles
//      • crm.xlsx            classeur pour l'Office Manager : 1er onglet
//                            « Contacts à reprendre » (une ligne par personne,
//                            dédoublonnée, avec une colonne À reprendre oui/non),
//                            puis le détail (prospects, membres, devis,
//                            factures, journal, agenda, reçus, services…)
//    Si la sauvegarde échoue, rien n'est supprimé.
// 2. REMISE À ZÉRO, dans une transaction (tout ou rien) :
//      • tout le circuit commercial, PAYÉ COMPRIS : prospects, journal, agenda,
//        devis, proformas et factures, reçus, services lancés, commissions ;
//      • demandes de devis du site et messages de contact ;
//      • tous les comptes MEMBRE avec leur profil, entreprise, abonnements,
//        réservations, paiements, inscriptions aux événements, mises en
//        relation, messages et notifications ;
//      • les notifications de l'équipe.
//    Conservés : comptes de l'équipe, catalogue, espaces, événements, experts
//    (un compte membre rattaché à une fiche expert est gardé), contenu du site.
//    La numérotation des devis / factures continue (DocumentSequence intact)
//    pour ne jamais réutiliser un numéro déjà remis à un client.
//    Les fichiers déposés (avatars, pièces d'identité, reçus) restent sur le
//    disque dans uploads/ et private-uploads/.

const prisma = new PrismaClient({ adapter: new PrismaMariaDb(env.databaseUrl) });

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}h${p(d.getMinutes())}`;
};
const fmtDate = (value: Date | null | undefined) => (value ? value.toLocaleString('fr-FR', { timeZone: 'Africa/Algiers' }) : '');
const amount = (value: unknown) => (value === null || value === undefined ? null : Number(value));

function mysqldump(file: string) {
  const url = new URL(env.databaseUrl);
  const result = spawnSync(
    'mysqldump',
    [
      `--host=${url.hostname}`,
      `--port=${url.port || '3306'}`,
      `--user=${decodeURIComponent(url.username)}`,
      '--single-transaction',
      '--routines',
      `--result-file=${file}`,
      decodeURIComponent(url.pathname.replace(/^\//, '')),
    ],
    // Mot de passe par variable d'environnement : jamais visible dans la liste des processus.
    { env: { ...process.env, MYSQL_PWD: decodeURIComponent(url.password) }, encoding: 'utf8' },
  );
  if (result.error) return `non fait (${result.error.message}) — la sauvegarde JSON + Excel reste complète pour le CRM`;
  if (result.status !== 0) return `ÉCHEC (${result.stderr.trim()}) — la sauvegarde JSON + Excel reste complète pour le CRM`;
  return 'ok';
}

async function loadAll() {
  const [leads, activities, appointments, circuitChanges, quotes, invoices, serviceOrders, commissions, proofs, serviceRequests, contactMessages, notifications, members, staff] =
    await Promise.all([
      prisma.lead.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.leadActivity.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.appointment.findMany({ orderBy: { startAt: 'asc' } }),
      prisma.leadCircuitChange.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.quote.findMany({ include: { lines: true }, orderBy: { createdAt: 'asc' } }),
      prisma.invoice.findMany({ include: { lines: true }, orderBy: { createdAt: 'asc' } }),
      prisma.serviceOrder.findMany({ include: { tasks: true }, orderBy: { createdAt: 'asc' } }),
      prisma.commission.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.paymentProof.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.serviceRequest.findMany({ include: { items: true }, orderBy: { createdAt: 'asc' } }),
      prisma.contactMessage.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.notification.findMany({ orderBy: { createdAt: 'asc' } }),
      prisma.user.findMany({
        where: { role: 'MEMBER' },
        include: {
          company: { select: { name: true } },
          profile: { select: { firstName: true, lastName: true, memberType: true, companyName: true, jobTitle: true, city: true, website: true, linkedinUrl: true } },
          expertProfile: { select: { id: true } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.user.findMany({ where: { role: { not: 'MEMBER' } }, select: { id: true, displayName: true, email: true, role: true } }),
    ]);
  const [subscriptions, bookings, payments, eventRegistrations, companies, profiles, connectionRequests] = await Promise.all([
    prisma.subscription.findMany({ where: { user: { role: 'MEMBER' } }, include: { plan: { select: { name: true } } } }),
    prisma.booking.findMany({ where: { user: { role: 'MEMBER' } }, include: { space: { select: { name: true } } } }),
    prisma.payment.findMany({ where: { user: { role: 'MEMBER' } } }),
    prisma.eventRegistration.findMany({ where: { user: { role: 'MEMBER' } } }),
    prisma.company.findMany({ where: { owner: { role: 'MEMBER' } } }),
    prisma.memberProfile.findMany({ where: { user: { role: 'MEMBER' } } }),
    prisma.connectionRequest.findMany({ include: { messages: true } }),
  ]);
  return {
    leads, activities, appointments, circuitChanges, quotes, invoices, serviceOrders, commissions, proofs, serviceRequests, contactMessages, notifications, members, staff,
    subscriptions, bookings, payments, eventRegistrations, companies, profiles, connectionRequests,
  };
}

type Data = Awaited<ReturnType<typeof loadAll>>;

function planReset(data: Data) {
  // Plus rien n'est conservé côté CRM (décision du 29/11/2026). Seuls les
  // comptes membres rattachés à une fiche expert restent (contenu du site).
  const empty = new Set<string>();
  const keptMembers = data.members.filter((m) => m.expertProfile);
  const deletedMemberIds = data.members.filter((m) => !m.expertProfile).map((m) => m.id);
  return { keptInvoiceIds: empty, keptQuoteIds: empty, keptLeadIds: empty, keptProofIds: empty, keptMembers, deletedMemberIds };
}

async function writeWorkbook(file: string, data: Data, plan: ReturnType<typeof planReset>) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'IN NETWORK — sauvegarde CRM';
  wb.created = new Date();

  const staffName = (id: string | null | undefined) => {
    if (!id) return '';
    const u = data.staff.find((s) => s.id === id) ?? data.members.find((m) => m.id === id);
    return u ? u.displayName || u.email : id;
  };
  const leadRef = (id: string | null | undefined) => (id ? data.leads.find((l) => l.id === id)?.reference ?? '' : '');
  const quoteNum = (id: string | null | undefined) => (id ? data.quotes.find((q) => q.id === id)?.number ?? '' : '');
  const invoiceNum = (id: string | null | undefined) => {
    const inv = id ? data.invoices.find((i) => i.id === id) : undefined;
    return inv ? inv.number ?? inv.proformaNumber ?? '' : '';
  };
  const kept = (yes: boolean) => (yes ? 'Conservé (payé)' : 'Supprimé');

  function sheet(name: string, columns: { header: string; key: string; width?: number }[], rows: Record<string, unknown>[]) {
    // Tout est supprimé : la colonne « Après remise à zéro » n'apporte plus rien.
    columns = columns.filter((c) => c.key !== 'kept');
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = columns.map((c) => ({ ...c, width: c.width ?? 18 }));
    ws.addRows(rows);
    const header = ws.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF001042' } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
    return ws;
  }

  // --- Onglet 1 : Contacts à reprendre (une ligne par personne) ----------------
  // Toutes les sources fusionnées et dédoublonnées par e-mail, sinon téléphone,
  // sinon nom : l'Office Manager coche « À reprendre » et ressaisit.
  type Contact = {
    name: string; company: string; email: string; phone: string; city: string; job: string;
    kinds: Set<string>; sources: Set<string>; stage: string; owner: string; paid: number; services: Set<string>;
    refs: Set<string>; first: Date | null; last: Date | null; notes: string[];
  };
  const contacts = new Map<string, Contact>();
  const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '').replace(/^213/, '0');
  const keyOf = (email?: string | null, phone?: string | null, name?: string | null) =>
    email?.trim() ? `e:${email.trim().toLowerCase()}` : digits(phone).length >= 8 ? `p:${digits(phone)}` : `n:${(name ?? '').trim().toLowerCase()}`;
  const touch = (c: Contact, date: Date | null | undefined) => {
    if (!date) return;
    if (!c.first || date < c.first) c.first = date;
    if (!c.last || date > c.last) c.last = date;
  };
  function contact(input: { email?: string | null; phone?: string | null; name?: string | null; company?: string | null; kind: string; source?: string; date?: Date | null }) {
    const key = keyOf(input.email, input.phone, input.name);
    if (key === 'n:') return null;
    let c = contacts.get(key);
    if (!c) {
      c = { name: '', company: '', email: '', phone: '', city: '', job: '', kinds: new Set(), sources: new Set(), stage: '', owner: '', paid: 0, services: new Set(), refs: new Set(), first: null, last: null, notes: [] };
      contacts.set(key, c);
    }
    c.name ||= input.name?.trim() ?? '';
    c.company ||= input.company?.trim() ?? '';
    c.email ||= input.email?.trim() ?? '';
    c.phone ||= input.phone?.trim() ?? '';
    c.kinds.add(input.kind);
    if (input.source) c.sources.add(input.source);
    touch(c, input.date);
    return c;
  }
  for (const m of data.members) {
    const name = m.profile ? `${m.profile.firstName} ${m.profile.lastName}`.trim() : m.displayName ?? '';
    const c = contact({ email: m.email, phone: m.phone, name, company: m.company?.name ?? m.profile?.companyName, kind: 'Membre inscrit', source: 'Inscription', date: m.createdAt });
    if (!c) continue;
    c.city ||= m.profile?.city ?? '';
    c.job ||= m.profile?.jobTitle ?? '';
  }
  for (const l of data.leads) {
    const c = contact({ email: l.email, phone: l.phone, name: l.contactName, company: l.companyName, kind: 'Prospect', source: l.channel ? CHANNEL_LABEL[l.channel] : l.pipeline ? PIPELINE_LABEL[l.pipeline] : undefined, date: l.createdAt });
    if (!c) continue;
    touch(c, l.updatedAt);
    if (!c.stage || l.stage === 'PAID') c.stage = STAGE_LABEL[l.stage] ?? l.stage;
    c.owner ||= staffName(l.assignedToId);
    c.refs.add(l.reference);
    if (l.title) c.notes.push(l.title);
    if (l.notes) c.notes.push(l.notes);
    if (l.lostReason) c.notes.push(`Perdu : ${l.lostReason}`);
  }
  for (const i of data.invoices) {
    const c = contact({ email: i.customerEmail, phone: i.customerPhone, name: i.customerName, company: i.customerCompany, kind: i.status === 'PAID' ? 'Client payé' : 'Client (proforma)', date: i.createdAt });
    if (!c) continue;
    if (i.status === 'PAID') c.paid += Number(i.total);
    const num = i.number ?? i.proformaNumber;
    if (num) c.refs.add(num);
  }
  for (const o of data.serviceOrders) {
    const member = o.userId ? data.members.find((m) => m.id === o.userId) : undefined;
    if (!member) continue;
    const c = contacts.get(keyOf(member.email, member.phone, member.displayName));
    if (c) c.services.add(o.title);
  }
  for (const r of data.serviceRequests) {
    const member = r.userId ? data.members.find((m) => m.id === r.userId) : undefined;
    const c = contact({ email: r.guestEmail ?? member?.email, phone: r.guestPhone ?? member?.phone, name: r.guestName ?? member?.displayName, company: r.guestCompany, kind: 'Demande de devis du site', source: 'Site web', date: r.createdAt });
    if (c && r.items.length) c.notes.push(`Demande : ${r.items.map((it) => it.title).join(', ')}`);
  }
  for (const msg of data.contactMessages) {
    const c = contact({ email: msg.email, phone: msg.phone, name: msg.name, kind: 'Message de contact', source: 'Formulaire de contact', date: msg.createdAt });
    if (c) c.notes.push(`Message${msg.subject ? ` « ${msg.subject} »` : ''} : ${msg.message.slice(0, 200)}`);
  }

  const rank = (c: Contact) => (c.paid > 0 ? 0 : c.kinds.has('Membre inscrit') ? 1 : c.kinds.has('Prospect') ? 2 : 3);
  const rows = [...contacts.values()].sort((a, b) => rank(a) - rank(b) || (b.last?.getTime() ?? 0) - (a.last?.getTime() ?? 0));
  const ws = sheet(
    'Contacts à reprendre',
    [
      { header: 'À reprendre (oui / non)', key: 'todo', width: 14 },
      { header: 'Commentaire Office Manager', key: 'comment', width: 30 },
      { header: 'Nom', key: 'name', width: 26 },
      { header: 'Entreprise', key: 'company', width: 24 },
      { header: 'E-mail', key: 'email', width: 30 },
      { header: 'Téléphone', key: 'phone', width: 16 },
      { header: 'Ville', key: 'city', width: 14 },
      { header: 'Fonction', key: 'job', width: 20 },
      { header: 'Type', key: 'kinds', width: 26 },
      { header: 'Origine', key: 'sources', width: 22 },
      { header: 'Dernière étape', key: 'stage', width: 16 },
      { header: 'Suivi par', key: 'owner', width: 20 },
      { header: 'Total payé (DA)', key: 'paid', width: 14 },
      { header: 'Services achetés', key: 'services', width: 36 },
      { header: 'Références (prospect, factures)', key: 'refs', width: 28 },
      { header: 'Premier contact', key: 'first', width: 18 },
      { header: 'Dernier contact', key: 'last', width: 18 },
      { header: 'Notes et demandes', key: 'notes', width: 70 },
    ],
    rows.map((c) => ({
      todo: '',
      comment: '',
      name: c.name,
      company: c.company,
      email: c.email,
      phone: c.phone,
      city: c.city,
      job: c.job,
      kinds: [...c.kinds].join(', '),
      sources: [...c.sources].join(', '),
      stage: c.stage,
      owner: c.owner,
      paid: c.paid || null,
      services: [...c.services].join(', '),
      refs: [...c.refs].join(', '),
      first: fmtDate(c.first),
      last: fmtDate(c.last),
      notes: [...new Set(c.notes)].join(' | '),
    })),
  );
  // Liste déroulante oui / non et colonnes à remplir mises en évidence.
  for (let row = 2; row <= rows.length + 1; row++) {
    const todo = ws.getCell(row, 1);
    todo.dataValidation = { type: 'list', allowBlank: true, formulae: ['"oui,non"'] };
    todo.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCE9E6' } };
    ws.getCell(row, 2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFCE9E6' } };
    ws.getCell(row, 18).alignment = { wrapText: true, vertical: 'top' };
  }
  ws.getColumn('paid').numFmt = '#,##0';
  ws.views = [{ state: 'frozen', xSplit: 3, ySplit: 1 }];
  ws.getRow(1).getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD44835' } };
  ws.getRow(1).getCell(2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD44835' } };

  sheet(
    'Clients et prospects',
    [
      { header: 'Référence', key: 'ref', width: 14 },
      { header: 'Contact', key: 'contact', width: 26 },
      { header: 'Entreprise', key: 'company', width: 24 },
      { header: 'E-mail', key: 'email', width: 30 },
      { header: 'Téléphone', key: 'phone', width: 16 },
      { header: 'Objet', key: 'title', width: 36 },
      { header: 'Étape', key: 'stage', width: 18 },
      { header: 'Offre', key: 'pipeline', width: 22 },
      { header: 'Canal', key: 'channel', width: 18 },
      { header: 'Suivi par', key: 'owner', width: 22 },
      { header: 'Commercial', key: 'agent', width: 22 },
      { header: 'Montant attendu (DA)', key: 'expected', width: 16 },
      { header: 'Devis', key: 'quotes', width: 24 },
      { header: 'Factures / proformas', key: 'invoices', width: 26 },
      { header: 'Total payé (DA)', key: 'paid', width: 16 },
      { header: 'Notes', key: 'notes', width: 40 },
      { header: 'Motif de perte', key: 'lost', width: 26 },
      { header: 'Créé le', key: 'created', width: 18 },
      { header: 'Après remise à zéro', key: 'kept', width: 18 },
    ],
    data.leads.map((l) => {
      const invoices = data.invoices.filter((i) => i.leadId === l.id);
      return {
        ref: l.reference,
        contact: l.contactName,
        company: l.companyName ?? '',
        email: l.email ?? '',
        phone: l.phone ?? '',
        title: l.title,
        stage: STAGE_LABEL[l.stage] ?? l.stage,
        pipeline: l.pipeline ? PIPELINE_LABEL[l.pipeline] : '',
        channel: l.channel ? CHANNEL_LABEL[l.channel] : '',
        owner: staffName(l.assignedToId),
        agent: staffName(l.salesAgentId),
        expected: amount(l.expectedAmount),
        quotes: data.quotes.filter((q) => q.leadId === l.id).map((q) => `${q.number} (${q.status})`).join(', '),
        invoices: invoices.map((i) => `${i.number ?? i.proformaNumber ?? '—'} (${i.status})`).join(', '),
        paid: invoices.filter((i) => i.status === 'PAID').reduce((t, i) => t + Number(i.total), 0) || null,
        notes: l.notes ?? '',
        lost: l.lostReason ?? '',
        created: fmtDate(l.createdAt),
        kept: kept(plan.keptLeadIds.has(l.id)),
      };
    }),
  );

  sheet(
    'Membres',
    [
      { header: 'Nom', key: 'name', width: 26 },
      { header: 'E-mail', key: 'email', width: 30 },
      { header: 'Téléphone', key: 'phone', width: 16 },
      { header: 'Type', key: 'type', width: 14 },
      { header: 'Entreprise', key: 'company', width: 24 },
      { header: 'Fonction', key: 'job', width: 20 },
      { header: 'Ville', key: 'city', width: 14 },
      { header: 'Site web', key: 'website', width: 24 },
      { header: 'LinkedIn', key: 'linkedin', width: 24 },
      { header: 'Actif', key: 'active', width: 8 },
      { header: 'Inscrit le', key: 'created', width: 18 },
      { header: 'Abonnements', key: 'subs', width: 30 },
      { header: 'Prospect lié', key: 'lead', width: 14 },
      { header: 'Compte', key: 'account', width: 22 },
    ],
    data.members.map((m) => ({
      name: m.profile ? `${m.profile.firstName} ${m.profile.lastName}`.trim() : m.displayName ?? '',
      email: m.email,
      phone: m.phone ?? '',
      type: m.profile?.memberType ?? '',
      company: m.company?.name ?? m.profile?.companyName ?? '',
      job: m.profile?.jobTitle ?? '',
      city: m.profile?.city ?? '',
      website: m.profile?.website ?? '',
      linkedin: m.profile?.linkedinUrl ?? '',
      active: m.isActive ? 'oui' : 'non',
      created: fmtDate(m.createdAt),
      subs: data.subscriptions.filter((sub) => sub.userId === m.id).map((sub) => `${sub.plan.name} (${sub.status}, jusqu’au ${fmtDate(sub.endDate)})`).join(', '),
      lead: data.leads.filter((l) => l.userId === m.id).map((l) => l.reference).join(', '),
      account: m.expertProfile ? 'Conservé (fiche expert)' : 'Supprimé',
    })),
  );

  sheet(
    'Devis',
    [
      { header: 'Numéro', key: 'number', width: 16 },
      { header: 'Prospect', key: 'lead', width: 14 },
      { header: 'Client', key: 'client', width: 26 },
      { header: 'Statut', key: 'status', width: 16 },
      { header: 'Sous-total (DA)', key: 'subtotal', width: 16 },
      { header: 'Remise (DA)', key: 'discount', width: 14 },
      { header: 'Total TTC (DA)', key: 'total', width: 16 },
      { header: 'Lignes', key: 'lines', width: 60 },
      { header: 'Envoyé le', key: 'sent', width: 18 },
      { header: 'Accepté le', key: 'accepted', width: 18 },
      { header: 'Créé par', key: 'by', width: 22 },
      { header: 'Après remise à zéro', key: 'kept', width: 18 },
    ],
    data.quotes.map((q) => ({
      number: q.number,
      lead: leadRef(q.leadId),
      client: data.leads.find((l) => l.id === q.leadId)?.contactName ?? '',
      status: q.status,
      subtotal: amount(q.subtotal),
      discount: amount(q.discountAmount),
      total: amount(q.total),
      lines: q.lines.map((li) => `${li.description} × ${Number(li.quantity)} @ ${Number(li.unitPrice)}`).join(' | '),
      sent: fmtDate(q.sentAt),
      accepted: fmtDate(q.acceptedAt),
      by: staffName(q.createdById),
      kept: kept(plan.keptQuoteIds.has(q.id)),
    })),
  );

  sheet(
    'Proformas et factures',
    [
      { header: 'Facture', key: 'number', width: 16 },
      { header: 'Proforma', key: 'proforma', width: 16 },
      { header: 'Prospect', key: 'lead', width: 14 },
      { header: 'Devis', key: 'quote', width: 16 },
      { header: 'Client', key: 'client', width: 26 },
      { header: 'Entreprise', key: 'company', width: 22 },
      { header: 'E-mail', key: 'email', width: 28 },
      { header: 'Téléphone', key: 'phone', width: 16 },
      { header: 'NIF', key: 'nif', width: 16 },
      { header: 'RC', key: 'rc', width: 16 },
      { header: 'Statut', key: 'status', width: 12 },
      { header: 'HT (DA)', key: 'subtotal', width: 14 },
      { header: 'TVA (DA)', key: 'vat', width: 12 },
      { header: 'TTC (DA)', key: 'total', width: 14 },
      { header: 'Payée le', key: 'paidAt', width: 18 },
      { header: 'Moyen', key: 'method', width: 14 },
      { header: 'Référence paiement', key: 'ref', width: 18 },
      { header: 'Lignes', key: 'lines', width: 60 },
      { header: 'Après remise à zéro', key: 'kept', width: 18 },
    ],
    data.invoices.map((i) => ({
      number: i.number ?? '',
      proforma: i.proformaNumber ?? '',
      lead: leadRef(i.leadId),
      quote: quoteNum(i.quoteId),
      client: i.customerName,
      company: i.customerCompany ?? '',
      email: i.customerEmail ?? '',
      phone: i.customerPhone ?? '',
      nif: i.customerNif ?? '',
      rc: i.customerRc ?? '',
      status: i.status,
      subtotal: amount(i.subtotal),
      vat: amount(i.vatAmount),
      total: amount(i.total),
      paidAt: fmtDate(i.paidAt),
      method: i.paymentMethod ?? '',
      ref: i.paymentRef ?? '',
      lines: i.lines.map((li) => `${li.description} × ${Number(li.quantity)} @ ${Number(li.unitPrice)}`).join(' | '),
      kept: kept(plan.keptInvoiceIds.has(i.id)),
    })),
  );

  sheet(
    'Journal',
    [
      { header: 'Date', key: 'date', width: 18 },
      { header: 'Prospect', key: 'lead', width: 14 },
      { header: 'Type', key: 'type', width: 12 },
      { header: 'Auteur', key: 'author', width: 22 },
      { header: 'Contenu', key: 'content', width: 90 },
    ],
    data.activities.map((a) => ({ date: fmtDate(a.createdAt), lead: leadRef(a.leadId), type: a.type, author: staffName(a.authorId), content: a.content })),
  );

  sheet(
    'Agenda',
    [
      { header: 'Date', key: 'date', width: 18 },
      { header: 'Prospect', key: 'lead', width: 14 },
      { header: 'Type', key: 'type', width: 12 },
      { header: 'Statut', key: 'status', width: 12 },
      { header: 'Intervenant', key: 'who', width: 22 },
      { header: 'Lieu', key: 'location', width: 20 },
      { header: 'Notes', key: 'notes', width: 70 },
    ],
    data.appointments.map((a) => ({ date: fmtDate(a.startAt), lead: leadRef(a.leadId), type: a.type, status: a.status, who: staffName(a.assigneeId), location: a.location ?? '', notes: a.notes ?? '' })),
  );

  sheet(
    'Reçus de paiement',
    [
      { header: 'Déposé le', key: 'date', width: 18 },
      { header: 'Membre', key: 'member', width: 26 },
      { header: 'Devis', key: 'quote', width: 16 },
      { header: 'Facture', key: 'invoice', width: 16 },
      { header: 'Montant (DA)', key: 'amount', width: 14 },
      { header: 'Référence', key: 'ref', width: 18 },
      { header: 'Statut', key: 'status', width: 12 },
      { header: 'Fichier (private-uploads)', key: 'file', width: 50 },
      { header: 'Après remise à zéro', key: 'kept', width: 18 },
    ],
    data.proofs.map((p) => ({
      date: fmtDate(p.createdAt),
      member: staffName(p.userId),
      quote: quoteNum(p.quoteId),
      invoice: invoiceNum(p.invoiceId),
      amount: amount(p.amount),
      ref: p.reference ?? '',
      status: p.status,
      file: p.filePath,
      kept: kept(plan.keptProofIds.has(p.id)),
    })),
  );

  sheet(
    'Services lancés',
    [
      { header: 'Créé le', key: 'date', width: 18 },
      { header: 'Membre', key: 'member', width: 26 },
      { header: 'Facture', key: 'invoice', width: 16 },
      { header: 'Libellé', key: 'label', width: 40 },
      { header: 'Statut', key: 'status', width: 16 },
      { header: 'Montant (DA)', key: 'amount', width: 14 },
      { header: 'Expire le', key: 'expires', width: 18 },
      { header: 'Après remise à zéro', key: 'kept', width: 18 },
    ],
    data.serviceOrders.map((o) => ({
      date: fmtDate(o.createdAt),
      member: staffName(o.userId),
      invoice: invoiceNum(o.invoiceId),
      label: o.title,
      status: o.status,
      amount: amount(o.amount),
      expires: fmtDate(o.expiresAt),
      kept: kept(plan.keptInvoiceIds.has(o.invoiceId)),
    })),
  );

  sheet(
    'Commissions',
    [
      { header: 'Date', key: 'date', width: 18 },
      { header: 'Bénéficiaire', key: 'who', width: 24 },
      { header: 'Facture', key: 'invoice', width: 16 },
      { header: 'Montant (DA)', key: 'amount', width: 14 },
      { header: 'Statut', key: 'status', width: 12 },
      { header: 'Après remise à zéro', key: 'kept', width: 18 },
    ],
    data.commissions.map((c) => ({
      date: fmtDate(c.createdAt),
      who: staffName(c.beneficiaryId),
      invoice: invoiceNum(c.invoiceId),
      amount: amount(c.amount),
      status: c.status,
      kept: kept(plan.keptInvoiceIds.has(c.invoiceId)),
    })),
  );

  sheet(
    'Demandes du site',
    [
      { header: 'Date', key: 'date', width: 18 },
      { header: 'Nom', key: 'name', width: 24 },
      { header: 'E-mail', key: 'email', width: 28 },
      { header: 'Téléphone', key: 'phone', width: 16 },
      { header: 'Entreprise', key: 'company', width: 22 },
      { header: 'Statut', key: 'status', width: 14 },
      { header: 'Lignes', key: 'items', width: 50 },
      { header: 'Notes', key: 'notes', width: 50 },
    ],
    data.serviceRequests.map((r) => {
      const member = r.userId ? data.members.find((m) => m.id === r.userId) : undefined;
      return {
        date: fmtDate(r.createdAt),
        name: r.guestName ?? member?.displayName ?? '',
        email: r.guestEmail ?? member?.email ?? '',
        phone: r.guestPhone ?? member?.phone ?? '',
        company: r.guestCompany ?? member?.company?.name ?? '',
        status: r.status,
        items: r.items.map((it) => it.title + (it.tierLabel ? ` (${it.tierLabel})` : '')).join(' | '),
        notes: r.notes ?? '',
      };
    }),
  );

  sheet(
    'Messages de contact',
    [
      { header: 'Date', key: 'date', width: 18 },
      { header: 'Nom', key: 'name', width: 24 },
      { header: 'E-mail', key: 'email', width: 28 },
      { header: 'Téléphone', key: 'phone', width: 16 },
      { header: 'Objet', key: 'subject', width: 28 },
      { header: 'Message', key: 'message', width: 80 },
    ],
    data.contactMessages.map((m) => ({ date: fmtDate(m.createdAt), name: m.name, email: m.email, phone: m.phone ?? '', subject: m.subject ?? '', message: m.message })),
  );

  await wb.xlsx.writeFile(file);
}

async function reset(data: Data, plan: ReturnType<typeof planReset>) {
  const memberIds = plan.deletedMemberIds;
  const staffIds = data.staff.map((s) => s.id);

  return prisma.$transaction(
    async (tx) => {
      const counts: Record<string, number> = {};
      const count = async (label: string, run: Promise<{ count: number }>) => {
        counts[label] = (counts[label] ?? 0) + (await run).count;
      };
      // Circuit commercial (les dépendants d'abord ; lignes, tâches, journal,
      // agenda et changements de suivi partent en cascade).
      await count('Commissions', tx.commission.deleteMany({}));
      await count('Reçus de paiement', tx.paymentProof.deleteMany({}));
      await count('Documents remis aux membres', tx.memberDocument.deleteMany({ where: { userId: { in: memberIds } } }));
      await count('Services lancés', tx.serviceOrder.deleteMany({}));
      await count('Proformas et factures', tx.invoice.deleteMany({}));
      await count('Devis', tx.quote.deleteMany({}));
      await count('Prospects', tx.lead.deleteMany({}));
      await count('Demandes de devis du site', tx.serviceRequest.deleteMany({}));
      await count('Messages de contact', tx.contactMessage.deleteMany({}));

      // Comptes membres et tout ce qui leur est rattaché sans suppression en cascade.
      await count('Paiements', tx.payment.deleteMany({ where: { userId: { in: memberIds } } }));
      await count('Réservations', tx.booking.deleteMany({ where: { userId: { in: memberIds } } }));
      await count('Abonnements', tx.subscription.deleteMany({ where: { userId: { in: memberIds } } }));
      await count('Inscriptions aux événements', tx.eventRegistration.deleteMany({ where: { userId: { in: memberIds } } }));
      await count('Suggestions de mise en relation', tx.connectionSuggestion.deleteMany({ where: { OR: [{ userId: { in: memberIds } }, { suggestedUserId: { in: memberIds } }] } }));
      await count('Mises en relation', tx.connectionRequest.deleteMany({ where: { OR: [{ fromUserId: { in: memberIds } }, { toUserId: { in: memberIds } }] } }));
      await count('Notifications', tx.notification.deleteMany({ where: { userId: { in: [...memberIds, ...staffIds] } } }));
      await tx.user.updateMany({ where: { id: { in: memberIds } }, data: { companyId: null } });
      await count('Entreprises', tx.company.deleteMany({ where: { ownerId: { in: memberIds } } }));
      await count('Comptes membres', tx.user.deleteMany({ where: { id: { in: memberIds }, role: 'MEMBER' } }));
      return counts;
    },
    { timeout: 180_000, maxWait: 30_000 },
  );
}

async function main() {
  const dir = path.resolve(__dirname, '..', 'backups', `crm-reset-${stamp()}`);
  mkdirSync(dir, { recursive: true });
  console.log(`\n1/3 Sauvegarde dans ${dir}`);

  const dump = mysqldump(path.join(dir, 'base-complete.sql'));
  console.log(`   • base-complete.sql : ${dump}`);

  const data = await loadAll();
  const plan = planReset(data);
  writeFileSync(path.join(dir, 'crm.json'), JSON.stringify({ exportedAt: new Date(), ...data }, null, 2), 'utf8');
  console.log('   • crm.json : ok');
  await writeWorkbook(path.join(dir, 'crm.xlsx'), data, plan);
  console.log('   • crm.xlsx : ok');

  console.log('\n2/3 Ce qui est conservé :');
  console.log('   • comptes de l’équipe, catalogue, espaces, événements, experts, numérotation des documents');
  if (plan.keptMembers.length) console.log(`   • ${plan.keptMembers.length} compte(s) membre rattaché(s) à une fiche expert`);

  console.log('\n3/3 Remise à zéro…');
  const counts = await reset(data, plan);
  for (const [label, count] of Object.entries(counts)) console.log(`   • ${label} supprimé(e)s : ${count}`);
  console.log('\nTerminé. Le CRM et les clients repartent à zéro ; la numérotation des devis et factures continue.');
  console.log('Classeur pour l’Office Manager : crm.xlsx, onglet « Contacts à reprendre ».\n');
}

main()
  .catch((err) => {
    console.error('\nÉchec — si l’erreur survient pendant la remise à zéro, rien n’a été supprimé (transaction annulée).\n', err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
