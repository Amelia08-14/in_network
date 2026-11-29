import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient, type LeadPipeline, type LeadPriority, type LeadStage } from '../src/generated/prisma/client';
import { env } from '../src/config/env';

// Reprise des prospects d'Odoo dans le CRM IN NETWORK (demande du 29/11/2026),
// à lancer APRÈS la remise à zéro (npm run crm:reset) :
//
//   npm run crm:import-odoo
//   npm run crm:import-odoo -- "<Pisteopportunité.xlsx>" "<Contact IN NETWORK.xlsx>"
//
// Sans argument, les deux exports sont cherchés à la racine du dépôt.
//
// • Pistes / opportunités (crm.lead) : chacune devient une fiche prospect chez
//   l'Office Manager, à appeler. Étape Odoo → étape et priorité :
//     Qualifié → Besoin identifié (tiède) ; Proposition, proforma envoyé →
//     Besoin identifié (chaud) ; Gagné, fin de contrat → Pris en charge (chaud,
//     anciens clients à recontacter en premier) ; PARTENAIRE → Pris en charge
//     (tiède, origine Partenaires) ; Annulé, Archiver → Pris en charge (froid).
//   L'étape, le vendeur, l'activité et l'échéance Odoo sont notés sur la fiche.
// • Contacts : seuls ceux qui ont un téléphone ou un e-mail deviennent des
//   fiches à appeler ; ceux qui recoupent une piste la complètent. Les contacts
//   sans coordonnées vont dans l'onglet « À compléter » du compte rendu.
// • « Un contact, une fiche » : un e-mail ou un téléphone déjà présent dans le
//   CRM n'ouvre pas de seconde fiche (relancer l'import ne crée pas de doublon).
// • Aucune notification par fiche : une seule, récapitulative, à l'Office Manager.
// Compte rendu : backups/import-odoo-<date>.xlsx (importés, déjà présents, à compléter).

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_LEADS = path.join(ROOT, 'Pisteopportunité (crm.lead).xlsx');
const DEFAULT_CONTACTS = path.join(ROOT, 'Contact IN NETWORK.xlsx');
const TAG = 'Import Odoo';

const prisma = new PrismaClient({ adapter: new PrismaMariaDb(env.databaseUrl) });

type Cell = string | null;
const text = (value: unknown): Cell => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const v = value as { text?: unknown; result?: unknown; richText?: { text: string }[] };
    if (v.richText) return v.richText.map((r) => r.text).join('').trim() || null;
    return text(v.text ?? v.result ?? null);
  }
  const s = String(value).trim();
  return s && !/^-+$/.test(s) ? s : null;
};
const dateOf = (value: unknown): Date | null => {
  if (value instanceof Date) return value;
  const s = text(value);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
const digits = (phone: Cell) => (phone ?? '').replace(/\D/g, '').replace(/^00/, '').replace(/^213/, '0');
const emailKey = (email: Cell) => (email ?? '').trim().toLowerCase();
const frDate = (d: Date) => d.toLocaleDateString('fr-FR', { timeZone: 'Africa/Algiers' });

async function readSheet(file: string, expected: string[]) {
  if (!existsSync(file)) throw new Error(`Fichier introuvable : ${file}`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const header = (ws.getRow(1).values as unknown[]).slice(1).map((v) => text(v) ?? '');
  for (const col of expected) {
    if (!header.includes(col)) throw new Error(`${path.basename(file)} : colonne « ${col} » absente (trouvé : ${header.join(', ')}).`);
  }
  const rows: Record<string, unknown>[] = [];
  ws.eachRow((row, index) => {
    if (index === 1) return;
    const values = (row.values as unknown[]).slice(1);
    const record: Record<string, unknown> = {};
    header.forEach((name, i) => (record[name] = values[i]));
    if (Object.values(record).some((v) => text(v))) rows.push(record);
  });
  return rows;
}

interface Draft {
  title: string;
  contactName: string;
  companyName: Cell;
  email: Cell;
  phone: Cell;
  stage: LeadStage;
  priority: LeadPriority;
  pipeline: LeadPipeline | null;
  odooStage: string;
  notes: string[];
  origin: 'Piste' | 'Contact';
}

const STAGE_MAP: Record<string, { stage: LeadStage; priority: LeadPriority; pipeline?: LeadPipeline; label: string }> = {
  'qualifié': { stage: 'QUALIFIED', priority: 'WARM', label: 'Qualifié' },
  'proposition': { stage: 'QUALIFIED', priority: 'HOT', label: 'Proposition' },
  'proforma envoyé': { stage: 'QUALIFIED', priority: 'HOT', label: 'Proforma envoyée' },
  'gagné': { stage: 'ASSIGNED', priority: 'HOT', label: 'Gagné (client)' },
  'fin de contrat': { stage: 'ASSIGNED', priority: 'HOT', label: 'Fin de contrat (ancien client)' },
  'partenaire': { stage: 'ASSIGNED', priority: 'WARM', pipeline: 'PARTNERS', label: 'Partenaire' },
  'annulé': { stage: 'ASSIGNED', priority: 'COLD', label: 'Annulé' },
  'archiver': { stage: 'ASSIGNED', priority: 'COLD', label: 'Archivé' },
};

function fromLead(row: Record<string, unknown>): Draft | null {
  const opportunity = text(row['Opportunité']);
  const contact = text(row['Nom du contact']);
  const email = text(row['Courriel']);
  const phone = text(row['Téléphone']);
  if (!opportunity && !contact && !email && !phone) return null;
  const odooStage = text(row['Étape']) ?? 'Sans étape';
  const map = STAGE_MAP[odooStage.toLowerCase()] ?? { stage: 'ASSIGNED' as LeadStage, priority: 'WARM' as LeadPriority, label: odooStage };
  // « Opportunité Nom Prénom » : le nom est dans le titre ; sinon le titre est
  // souvent le nom de l'entreprise (« INDEV »).
  const bare = opportunity?.replace(/^opportunit[ée]\s*/i, '').trim() || null;
  const isNamed = Boolean(opportunity && /^opportunit[ée]\s/i.test(opportunity));
  const contactName = contact ?? bare ?? email ?? phone ?? 'Contact Odoo';
  const notes = [`Étape Odoo : ${map.label}.`];
  const seller = text(row['Vendeur']);
  if (seller) notes.push(`Vendeur Odoo : ${seller}.`);
  const activity = text(row['Activités']);
  if (activity) notes.push(`Activité Odoo : ${activity}.`);
  const due = dateOf(row['Mon Échéance']);
  if (due) notes.push(`Échéance Odoo : ${frDate(due)}.`);
  const revenue = text(row['Revenu espéré']);
  if (revenue && Number(revenue)) notes.push(`Revenu espéré Odoo : ${revenue} DA.`);
  return {
    title: bare && isNamed ? `Opportunité ${bare}` : opportunity ?? `Opportunité ${contactName}`,
    contactName,
    companyName: !isNamed && bare && bare !== contact ? bare : null,
    email,
    phone,
    stage: map.stage,
    priority: map.priority,
    pipeline: map.pipeline ?? null,
    odooStage: map.label,
    notes,
    origin: 'Piste',
  };
}

function fromContact(row: Record<string, unknown>): { draft: Draft | null; incomplete: Record<string, Cell> | null } {
  const name = text(row['Nom']);
  const email = text(row['Courriel']);
  const phone = text(row['Téléphone']);
  const city = text(row['Ville']);
  const country = text(row['Pays']);
  const seller = text(row['Vendeur']);
  if (!email && !phone) return { draft: null, incomplete: name ? { name, seller, city, country } : null };
  const notes = ['Contact Odoo (pas de piste ouverte).'];
  if (seller) notes.push(`Vendeur Odoo : ${seller}.`);
  if (city || country) notes.push(`Localisation : ${[city, country].filter(Boolean).join(', ')}.`);
  const activity = text(row['Activités']);
  if (activity) notes.push(`Activité Odoo : ${activity}.`);
  return {
    draft: {
      title: `Contact Odoo — ${name ?? email ?? phone}`,
      contactName: name ?? email ?? phone ?? 'Contact Odoo',
      companyName: null,
      email,
      phone,
      stage: 'ASSIGNED',
      priority: 'COLD',
      pipeline: null,
      odooStage: 'Contact',
      notes,
      origin: 'Contact',
    },
    incomplete: null,
  };
}

async function nextLeadNumber() {
  const key = `LD-${new Date().getFullYear()}`;
  const row = await prisma.documentSequence.upsert({ where: { key }, create: { key, value: 1 }, update: { value: { increment: 1 } } });
  return `${key}-${String(row.value).padStart(4, '0')}`;
}

async function main() {
  const [leadsFile = DEFAULT_LEADS, contactsFile = DEFAULT_CONTACTS] = process.argv.slice(2);
  console.log(`\nImport Odoo\n   • pistes   : ${leadsFile}\n   • contacts : ${contactsFile}`);

  const leadRows = await readSheet(leadsFile, ['Opportunité', 'Nom du contact', 'Courriel', 'Téléphone', 'Étape']);
  const contactRows = await readSheet(contactsFile, ['Nom', 'Téléphone', 'Courriel']);

  // Fiches à créer, dédoublonnées entre les deux fichiers (la piste prime).
  const drafts: Draft[] = [];
  const byEmail = new Map<string, Draft>();
  const byPhone = new Map<string, Draft>();
  const findDraft = (email: Cell, phone: Cell) => (emailKey(email) && byEmail.get(emailKey(email))) || (digits(phone).length >= 8 && byPhone.get(digits(phone))) || undefined;
  const index = (d: Draft) => {
    if (emailKey(d.email)) byEmail.set(emailKey(d.email), d);
    if (digits(d.phone).length >= 8) byPhone.set(digits(d.phone), d);
  };
  for (const row of leadRows) {
    const d = fromLead(row);
    if (!d) continue;
    const twin = (d.email || d.phone) && findDraft(d.email, d.phone);
    if (twin) {
      twin.notes.push(`Autre piste Odoo : ${d.title} (${d.odooStage}).`);
      continue;
    }
    drafts.push(d);
    index(d);
  }
  const incomplete: Record<string, Cell>[] = [];
  let merged = 0;
  for (const row of contactRows) {
    const { draft, incomplete: missing } = fromContact(row);
    if (missing) incomplete.push(missing);
    if (!draft) continue;
    const twin = findDraft(draft.email, draft.phone);
    if (twin) {
      twin.email ??= draft.email;
      twin.phone ??= draft.phone;
      if (!twin.companyName && draft.contactName !== twin.contactName) twin.companyName = draft.contactName;
      twin.notes.push(...draft.notes.filter((n) => n.startsWith('Localisation')));
      merged++;
      continue;
    }
    drafts.push(draft);
    index(draft);
  }

  // « Un contact, une fiche » : ce qui existe déjà dans le CRM n'est pas recréé.
  const existing = await prisma.lead.findMany({ select: { reference: true, email: true, phone: true, title: true, channelDetail: true } });
  // Fiche sans coordonnées : reconnue par son titre parmi les fiches déjà importées d'Odoo.
  const titleKey = (title: string) => title.trim().toLowerCase();
  const existingTitle = new Map(existing.filter((l) => l.channelDetail === TAG).map((l) => [titleKey(l.title), l.reference]));
  const existingEmail = new Map(existing.filter((l) => l.email).map((l) => [emailKey(l.email), l.reference]));
  const existingPhone = new Map(existing.filter((l) => digits(l.phone).length >= 8).map((l) => [digits(l.phone), l.reference]));

  const oms = await prisma.user.findMany({ where: { role: 'OFFICE_MANAGER', isActive: true }, select: { id: true, displayName: true, email: true }, orderBy: { createdAt: 'asc' } });
  const om = oms[0];
  if (!om) console.log('   ! Aucune Office Manager active : les fiches arrivent « sans intervenant » et lui seront remises par l’automatisation horaire.');

  const imported: (Draft & { reference: string })[] = [];
  const skipped: (Draft & { reference: string })[] = [];
  const now = new Date();
  for (const d of drafts) {
    const noContact = !emailKey(d.email) && digits(d.phone).length < 8;
    const already =
      (emailKey(d.email) && existingEmail.get(emailKey(d.email))) ||
      (digits(d.phone).length >= 8 && existingPhone.get(digits(d.phone))) ||
      (noContact && existingTitle.get(titleKey(d.title)));
    if (already) {
      skipped.push({ ...d, reference: already });
      continue;
    }
    const reference = await nextLeadNumber();
    await prisma.lead.create({
      data: {
        reference,
        title: d.title.slice(0, 190),
        contactName: d.contactName.slice(0, 190),
        companyName: d.companyName?.slice(0, 190) ?? null,
        email: d.email,
        phone: d.phone,
        source: 'MANUAL',
        kind: 'NEW_BUSINESS',
        pipeline: d.pipeline,
        channelDetail: TAG,
        priority: d.priority,
        notes: d.notes.join('\n'),
        ...(om
          ? { circuit: 'OFFICE_MANAGER' as const, assignedToId: om.id, assignedAt: now, dispatchedAt: now, stage: d.stage }
          : { stage: 'REGISTERED' as const }),
        ...(om && d.stage === 'QUALIFIED' ? { qualifiedAt: now, qualifiedById: om.id } : {}),
        activities: { create: { type: 'SYSTEM', content: `Fiche reprise depuis Odoo (${d.origin.toLowerCase()}). ${d.notes.join(' ')}` } },
      },
    });
    imported.push({ ...d, reference });
    existingEmail.set(emailKey(d.email), reference);
    existingPhone.set(digits(d.phone), reference);
    existingTitle.set(titleKey(d.title), reference);
  }

  if (om && imported.length) {
    await prisma.notification.create({
      data: {
        userId: om.id,
        type: 'lead_new',
        title: 'Prospects repris depuis Odoo',
        body: `${imported.length} fiches à appeler ont été ajoutées à vos nouveaux prospects.`,
        href: '/admin/crm/entrants',
      },
    });
  }

  // Compte rendu Excel.
  const dir = path.resolve(__dirname, '..', 'backups');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const file = path.join(dir, `import-odoo-${stamp}.xlsx`);
  const wb = new ExcelJS.Workbook();
  const add = (name: string, columns: { header: string; key: string; width: number }[], rows: Record<string, unknown>[]) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = columns;
    ws.addRows(rows);
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF001042' } };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  };
  const cols = [
    { header: 'Référence CRM', key: 'reference', width: 14 },
    { header: 'Titre', key: 'title', width: 36 },
    { header: 'Contact', key: 'contactName', width: 26 },
    { header: 'Entreprise', key: 'companyName', width: 22 },
    { header: 'E-mail', key: 'email', width: 30 },
    { header: 'Téléphone', key: 'phone', width: 18 },
    { header: 'Étape Odoo', key: 'odooStage', width: 22 },
    { header: 'Priorité', key: 'priority', width: 10 },
    { header: 'Origine', key: 'origin', width: 10 },
  ];
  add('Importés', cols, imported.map((d) => ({ ...d })));
  add('Déjà dans le CRM', cols, skipped.map((d) => ({ ...d })));
  add(
    'À compléter (sans coordonnées)',
    [
      { header: 'Nom', key: 'name', width: 36 },
      { header: 'Vendeur Odoo', key: 'seller', width: 14 },
      { header: 'Ville', key: 'city', width: 14 },
      { header: 'Pays', key: 'country', width: 12 },
    ],
    incomplete,
  );
  await wb.xlsx.writeFile(file);

  const count = (stage: LeadStage) => imported.filter((d) => d.stage === stage).length;
  console.log(`\nLu : ${leadRows.length} pistes, ${contactRows.length} contacts (${merged} contacts recoupent une piste).`);
  console.log(`Créées : ${imported.length} fiches chez ${om ? om.displayName || om.email : 'personne'}`);
  console.log(`   • Besoin identifié : ${count('QUALIFIED')}  · Pris en charge : ${count('ASSIGNED')}`);
  console.log(`   • priorité haute : ${imported.filter((d) => d.priority === 'HOT').length}`);
  console.log(`Déjà dans le CRM (non recréées) : ${skipped.length}`);
  console.log(`Contacts sans téléphone ni e-mail (non importés) : ${incomplete.length}`);
  console.log(`Compte rendu : ${file}\n`);
}

main()
  .catch((err) => {
    console.error('\nÉchec de l’import :', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
