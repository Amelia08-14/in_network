import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { prisma } from '../src/lib/prisma';
import { registerExistingClient, type ExistingServiceInput } from '../src/modules/crm/existingClient.service';

// Reprise des clients actuels d'IN NETWORK (demande du 16/12/2026), depuis la
// « Feuille de suivis clients IN NETWORK 2026 », onglet « Domiciliation » :
//
//   npm run crm:import-clients -- "<Feuille de suivis clients.xlsx>"            (simulation)
//   npm run crm:import-clients -- "<Feuille de suivis clients.xlsx>" --confirmer (écriture)
//
// Sans --confirmer, rien n'est écrit : le compte rendu montre ce qui serait fait.
//
// • Chaque société devient une fiche client (étape « Payé »), comme avec le
//   bouton « Enregistrer comme client existant » : sa domiciliation (formule
//   « Domiciliation », bureau, dates) est ajoutée à ses services ; un contrat
//   échu apparaît « Expiré » et alimente les relances de renouvellement.
// • Situation, « Call situation », observations, secteur et coordonnées
//   multiples vont dans l'historique de la fiche (journal).
// • Renouvellement : si la ligne est « en cours » et porte une période de
//   renouvellement postérieure au contrat, cette période est ajoutée comme
//   second service. Sinon les dates de renouvellement sont seulement notées.
// • Une société présente sur plusieurs lignes (deux bureaux, contrat renouvelé
//   sur une nouvelle ligne) devient une seule fiche avec plusieurs services.
// • Espace membre créé SANS e-mail pour chaque client qui a une adresse
//   valable ; la campagne « Votre espace IN NETWORK » leur présente ensuite
//   leur espace. Une adresse commune à plusieurs sociétés (même gérant, ou un
//   comptable) ouvre un seul espace, qui réunit les services de ces sociétés.
// • Fiche déjà dans le CRM (même société, ou même e-mail sans société) : elle
//   est reprise, pas recréée ; déjà cliente, elle est laissée telle quelle
//   (relancer l'import ne crée pas de doublon).
// • Lignes sans date de début : fiche créée « à compléter » chez l'Office
//   Manager, à enregistrer comme client existant une fois les dates connues.
// Compte rendu : backups/import-clients-<date>.xlsx

const SHEET = 'Domiciliation';
const TAG = 'Import suivi clients 2026';
const confirm = process.argv.includes('--confirmer');

type Cell = string | null;
const text = (value: unknown): Cell => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const v = value as { text?: unknown; result?: unknown; richText?: { text: string }[] };
    if (v.richText) return v.richText.map((r) => r.text).join('').trim() || null;
    return text(v.text ?? v.result ?? null);
  }
  const s = String(value).replace(/\s+/g, ' ').trim();
  return s || null;
};
/** Date Excel, ou « 11 /08/2027 » écrit à la main. */
const dateOf = (value: unknown): Date | null => {
  if (value instanceof Date) return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate(), 12));
  const s = text(value)?.replace(/\s+/g, '');
  const m = s?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  return m ? new Date(Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), 12)) : null;
};
const frDate = (d: Date) => d.toLocaleDateString('fr-FR', { timeZone: 'Africa/Algiers' });
const EMAIL = /[^\s@,;<>/:]+@[^\s@,;<>/:]+\.[a-z]{2,}/gi;
const strip = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
/** « EURL Alpha Beta Conseil » et « ALPHABETA CONSEIL » → même clé. */
const companyKey = (name: string) =>
  strip(name.toLowerCase())
    .replace(/\b(eurl|sarl|spa|snc|sas|sasu|ltd|llc|nv)\b/g, '')
    .replace(/[^a-z0-9؀-ۿ]/g, '');
const officeKey = (office: Cell) => (office ?? '').replace(/\s+/g, '').toUpperCase();
const SITUATION: Record<string, string> = {
  'en cours': 'En cours',
  'fin de contrat': 'Fin de contrat',
  'a renouvler': 'À renouveler',
  'a signer': 'À signer',
  'en attente': 'En attente',
};
const situationLabel = (raw: Cell) => (raw ? SITUATION[strip(raw.toLowerCase())] ?? raw : null);

interface Row {
  line: number;
  company: string;
  manager: Cell;
  phones: Cell;
  emails: string[];
  /** Cellule « Adresse mail » telle que saisie, quand aucune adresse n'y est reconnue. */
  rawEmail: Cell;
  office: Cell;
  start: Date | null;
  end: Date | null;
  paidOn: Cell;
  paymentMethod: Cell;
  observation: Cell;
  situation: Cell;
  call: Cell;
  note: Cell;
  renewStart: Date | null;
  renewEnd: Date | null;
  sector: Cell;
}

interface Client {
  key: string;
  company: string;
  rows: Row[];
}

async function readRows(file: string): Promise<Row[]> {
  if (!existsSync(file)) throw new Error(`Fichier introuvable : ${file}`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets.find((w) => w.name.trim() === SHEET);
  if (!ws) throw new Error(`Onglet « ${SHEET} » absent (trouvé : ${wb.worksheets.map((w) => w.name).join(', ')}).`);
  const header = (ws.getRow(1).values as unknown[]).slice(1).map((v) => strip((text(v) ?? '').toLowerCase()));
  if (!header[0]?.includes('entreprise') || !header[5]?.includes('debut')) {
    throw new Error(`Colonnes inattendues dans « ${SHEET} » : ${header.join(' | ')}`);
  }
  const rows: Row[] = [];
  ws.eachRow((row, line) => {
    if (line === 1) return;
    const v = (row.values as unknown[]).slice(1);
    const company = text(v[0]);
    if (!company) return;
    const mailCells = text(v[3]) ?? '';
    rows.push({
      line,
      company,
      manager: text(v[1]),
      phones: text(v[2]),
      emails: [...new Set((mailCells.match(EMAIL) ?? []).map((e) => e.toLowerCase()))],
      rawEmail: (mailCells.match(EMAIL) ?? []).length ? null : text(v[3]),
      office: text(v[4]),
      start: dateOf(v[5]),
      end: dateOf(v[7]),
      paidOn: text(v[8]),
      paymentMethod: text(v[9]),
      observation: text(v[10]),
      situation: text(v[11]),
      call: text(v[12]),
      note: text(v[13]) && !(v[13] instanceof Date) ? text(v[13]) : v[13] instanceof Date ? `Rappel le ${frDate(dateOf(v[13])!)}` : null,
      renewStart: dateOf(v[14]),
      renewEnd: dateOf(v[15]),
      sector: text(v[16]),
    });
  });
  return rows;
}

/** Regroupe les lignes d'une même société (même nom, ou même bureau et nom proche). */
function groupClients(rows: Row[]): Client[] {
  const clients: Client[] = [];
  for (const row of rows) {
    const key = companyKey(row.company);
    let client = clients.find((c) => c.key === key);
    if (!client && row.office) {
      client = clients.find(
        (c) => c.rows.some((r) => officeKey(r.office) === officeKey(row.office)) && key.length >= 6 && (c.key.startsWith(key.slice(0, 8)) || key.startsWith(c.key.slice(0, 8))),
      );
    }
    if (client) client.rows.push(row);
    else clients.push({ key, company: row.company.replace(/\s+/g, ' ').trim(), rows: [row] });
  }
  return clients;
}

function servicesOf(client: Client): ExistingServiceInput[] {
  const services: ExistingServiceInput[] = [];
  const add = (startsAt: Date, expiresAt: Date | null, office: Cell, renewal: boolean) => {
    if (expiresAt && expiresAt <= startsAt) expiresAt = null;
    // Même période déjà ajoutée (ligne de renouvellement et colonne « renouvellement »).
    if (services.some((s) => Math.abs(s.startsAt.getTime() - startsAt.getTime()) < 5 * 86_400_000)) return;
    services.push({
      description: `Domiciliation${office ? ` — bureau ${office}` : ''}${renewal ? ' (renouvellement)' : ''}`,
      planId: null,
      startsAt,
      expiresAt,
      state: 'ACTIVE',
    });
  };
  for (const row of client.rows) {
    if (!row.start) continue;
    add(row.start, row.end, row.office, false);
    const inProgress = strip((row.situation ?? '').toLowerCase()) === 'en cours';
    if (inProgress && row.renewEnd && (!row.end || row.renewEnd > row.end)) add(row.renewStart ?? row.end ?? row.start, row.renewEnd, row.office, true);
  }
  return services.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
}

function historyOf(client: Client): string {
  return client.rows
    .map((r) => {
      const parts = [
        `Ligne ${r.line} du suivi${r.office ? ` — bureau ${r.office}` : ''}`,
        r.start ? `contrat du ${frDate(r.start)}${r.end ? ` au ${frDate(r.end)}` : ''}` : 'dates non renseignées',
        situationLabel(r.situation) && `situation : ${situationLabel(r.situation)}`,
        r.call && `appel : ${r.call}`,
        r.observation && `observation : ${r.observation}`,
        r.note && `note : ${r.note}`,
        (r.renewStart || r.renewEnd) && `renouvellement noté : ${r.renewStart ? `du ${frDate(r.renewStart)}` : ''}${r.renewEnd ? ` au ${frDate(r.renewEnd)}` : ''}`,
        r.paymentMethod && `paiement : ${r.paymentMethod}`,
        r.paidOn && `payé le : ${r.paidOn}`,
        r.phones && `téléphone(s) : ${r.phones}`,
        r.emails.length > 1 && `e-mails : ${r.emails.join(', ')}`,
        r.rawEmail && `adresse non reconnue : « ${r.rawEmail} »`,
        r.sector && `secteur : ${r.sector}`,
      ];
      return `• ${parts.filter(Boolean).join(' · ')}`;
    })
    .join('\n');
}

/** Premier numéro de téléphone lisible (« karim : 0550000000 / … » → « 0550000000 »). */
const firstPhone = (phones: Cell) => {
  const match = (phones ?? '').match(/\+?\d[\d\s.]{7,}\d/);
  return match ? match[0].replace(/\s+/g, ' ').trim() : null;
};

async function nextLeadNumber() {
  const key = `LD-${new Date().getFullYear()}`;
  const row = await prisma.documentSequence.upsert({ where: { key }, create: { key, value: 1 }, update: { value: { increment: 1 } } });
  return `${key}-${String(row.value).padStart(4, '0')}`;
}

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!file) throw new Error('Indiquez le fichier : npm run crm:import-clients -- "<Feuille de suivis clients.xlsx>" [--confirmer]');
  console.log(`\nImport des clients — ${path.basename(file)} (onglet « ${SHEET} »)${confirm ? '' : '\n   SIMULATION : rien n’est écrit. Ajoutez --confirmer pour importer.'}`);

  const rows = await readRows(file);
  const clients = groupClients(rows);
  const plan = await prisma.membershipPlan.findFirst({ where: { name: 'Domiciliation', isActive: true }, select: { id: true } });
  const om = await prisma.user.findFirst({ where: { role: 'OFFICE_MANAGER', isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, displayName: true, email: true } });
  const actor = om ?? (await prisma.user.findFirst({ where: { role: { in: ['SUPER_ADMIN', 'ADMIN'] }, isActive: true }, orderBy: { createdAt: 'asc' }, select: { id: true, displayName: true, email: true } }));
  if (!actor) throw new Error('Aucun compte Office Manager ni administrateur actif : impossible d’attribuer les fiches.');

  // Adresses communes à plusieurs sociétés : un seul espace, signalé dans le compte rendu.
  const emailOwners = new Map<string, Set<string>>();
  for (const c of clients) for (const r of c.rows) for (const e of r.emails) emailOwners.set(e, (emailOwners.get(e) ?? new Set()).add(c.key));

  const existing = await prisma.lead.findMany({ select: { id: true, reference: true, title: true, companyName: true, email: true, stage: true } });
  const findExisting = (client: Client, email: string | null) =>
    existing.find((l) => [l.companyName, l.title].some((n) => n && companyKey(n) === client.key)) ??
    (email ? existing.find((l) => !l.companyName && l.email?.toLowerCase() === email) : undefined);

  const report: Record<string, unknown>[] = [];
  const now = new Date();
  for (const client of clients) {
    const first = client.rows[0];
    const email = client.rows.flatMap((r) => r.emails)[0] ?? null;
    const sharedWith = email ? clients.filter((c) => c !== client && emailOwners.get(email)?.has(c.key)).map((c) => c.company) : [];
    const services = servicesOf(client).map((s) => ({ ...s, planId: plan?.id ?? null }));
    const active = services.some((s) => !s.expiresAt || s.expiresAt >= now);
    const contactName = client.rows.map((r) => r.manager).find((m) => m && !/^(m\.\s*aouali|contact lmig|lmig)$/i.test(m)) ?? client.company;
    const match = findExisting(client, email);
    const base = {
      company: client.company,
      contact: contactName,
      email: email ?? '',
      offices: [...new Set(client.rows.map((r) => r.office).filter(Boolean))].join(', '),
      lines: client.rows.map((r) => r.line).join(', '),
      services: services.map((s) => `${frDate(s.startsAt)} → ${s.expiresAt ? frDate(s.expiresAt) : '—'}`).join(' ; '),
      state: !services.length ? 'Dates à compléter' : active ? 'Actif' : 'Contrat échu (à renouveler)',
      situation: situationLabel(client.rows[client.rows.length - 1].situation) ?? '',
    };
    const account = !email ? 'Pas d’e-mail valable' : sharedWith.length ? `Espace commun avec : ${sharedWith.join(', ')}` : 'Espace créé (sans e-mail)';

    if (match?.stage === 'PAID') {
      report.push({ ...base, result: 'Déjà cliente dans le CRM : laissée telle quelle', reference: match.reference, account: '' });
      continue;
    }
    if (!confirm) {
      report.push({ ...base, result: match ? `Fiche existante reprise (${match.reference})` : services.length ? 'Client à créer' : 'Fiche à compléter (sans dates)', reference: match?.reference ?? '', account: services.length ? account : '' });
      continue;
    }

    // Fiche : reprise si elle existe, sinon créée chez l'Office Manager.
    let leadId = match?.id;
    let reference = match?.reference ?? '';
    if (!leadId) {
      reference = await nextLeadNumber();
      const lead = await prisma.lead.create({
        data: {
          reference,
          title: client.company.slice(0, 190),
          contactName: contactName.slice(0, 190),
          companyName: client.company.slice(0, 190),
          email: email,
          phone: firstPhone(first.phones),
          source: 'MANUAL',
          kind: 'NEW_BUSINESS',
          channelDetail: TAG,
          notes: client.rows.map((r) => r.sector).filter(Boolean).join(' ') || null,
          circuit: 'OFFICE_MANAGER',
          assignedToId: actor.id,
          assignedAt: now,
          dispatchedAt: now,
          stage: 'ASSIGNED',
          // Arrivée datée du contrat : la fiche ne passe pas « en retard » dans « Nouveaux prospects ».
          createdAt: services[0]?.startsAt ?? now,
          activities: { create: { type: 'SYSTEM', content: `Fiche reprise depuis la feuille de suivi des clients (domiciliation), ligne(s) ${base.lines}.` } },
        },
      });
      leadId = lead.id;
      existing.push({ id: lead.id, reference, title: lead.title, companyName: lead.companyName, email: lead.email, stage: lead.stage });
    } else if (email) {
      await prisma.lead.updateMany({ where: { id: leadId, email: null }, data: { email } });
    }

    if (!services.length) {
      await prisma.lead.update({ where: { id: leadId }, data: { notes: `Client domicilié (suivi 2026) : dates du contrat à compléter, puis « Enregistrer comme client existant ».` } });
      await prisma.leadActivity.create({ data: { leadId, type: 'NOTE', content: `Historique du client (feuille de suivi) :\n${historyOf(client)}` } });
      report.push({ ...base, result: 'Fiche à compléter (sans dates)', reference, account: '' });
      continue;
    }

    try {
      await registerExistingClient(
        leadId,
        {
          clientSince: services[0].startsAt,
          vatExempt: false,
          createAccount: Boolean(email),
          sendAccess: false,
          history: historyOf(client),
          services,
        },
        actor.id,
      );
      report.push({ ...base, result: match ? `Fiche existante reprise, enregistrée cliente` : 'Client créé', reference, account });
    } catch (err) {
      report.push({ ...base, result: `ERREUR : ${err instanceof Error ? err.message : String(err)}`, reference, account: '' });
    }
  }

  if (confirm && om) {
    const created = report.filter((r) => String(r.result).startsWith('Client créé') || String(r.result).includes('enregistrée cliente')).length;
    await prisma.notification.create({
      data: { userId: om.id, type: 'lead_new', title: 'Clients repris de la feuille de suivi', body: `${created} clients ajoutés au CRM avec leur domiciliation.`, href: '/admin/crm/pipeline' },
    });
  }

  // Compte rendu Excel.
  const dir = path.resolve(__dirname, '..', 'backups');
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const out = path.join(dir, `import-clients-${confirm ? '' : 'simulation-'}${stamp}.xlsx`);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Clients', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = [
    { header: 'Résultat', key: 'result', width: 38 },
    { header: 'Référence CRM', key: 'reference', width: 14 },
    { header: 'Société', key: 'company', width: 36 },
    { header: 'Contact', key: 'contact', width: 24 },
    { header: 'E-mail', key: 'email', width: 30 },
    { header: 'Espace membre', key: 'account', width: 34 },
    { header: 'État', key: 'state', width: 24 },
    { header: 'Situation (suivi)', key: 'situation', width: 16 },
    { header: 'Bureau(x)', key: 'offices', width: 12 },
    { header: 'Domiciliation(s)', key: 'services', width: 40 },
    { header: 'Ligne(s)', key: 'lines', width: 10 },
  ];
  ws.addRows(report);
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF001042' } };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 11 } };
  await wb.xlsx.writeFile(out);

  const count = (pred: (r: Record<string, unknown>) => boolean) => report.filter(pred).length;
  console.log(`\nLu : ${rows.length} lignes → ${clients.length} sociétés.`);
  console.log(`   • actifs : ${count((r) => r.state === 'Actif')} · contrats échus : ${count((r) => r.state === 'Contrat échu (à renouveler)')} · sans dates : ${count((r) => r.state === 'Dates à compléter')}`);
  console.log(`   • avec espace membre : ${count((r) => String(r.account).startsWith('Espace'))} (dont ${count((r) => String(r.account).startsWith('Espace commun'))} sur une adresse commune à plusieurs sociétés) · sans e-mail : ${count((r) => r.account === 'Pas d’e-mail valable')}`);
  console.log(`   • déjà clientes dans le CRM : ${count((r) => String(r.result).startsWith('Déjà cliente'))} · erreurs : ${count((r) => String(r.result).startsWith('ERREUR'))}`);
  console.log(`Fiches attribuées à : ${actor.displayName || actor.email}`);
  console.log(`Compte rendu : ${out}\n`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
