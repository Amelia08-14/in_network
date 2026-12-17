import { z } from 'zod';
import { env } from '../../config/env';
import { emailButton, emailPanel, escapeHtml } from '../../lib/emailLayout';

// Contenu d'un e-mail de campagne : une suite de blocs simples, modifiables
// sans connaître le HTML, toujours mis en page dans la charte IN NETWORK
// (lib/emailLayout.ts). Dans les textes :
//   **gras**, [texte du lien](https://…), une ligne vide = un nouveau paragraphe,
//   {{nom}}, {{entreprise}}, {{email}} = remplacés pour chaque destinataire.
// Liens et images commençant par « / » : pages et fichiers du site (in-network.dz).

const text = (max: number) => z.string().trim().max(max);
const url = z.string().trim().max(2000);

/** Icônes disponibles : frontend/public/emails/icones/<clé>.png (les messageries n'affichent pas le SVG). */
export const ICONS = ['services', 'documents', 'reservation', 'message', 'compte', 'cle', 'courrier', 'cadeau', 'equipe', 'reseau', 'graphique', 'etoile'] as const;
const optional = (max: number) => text(max).optional().default('');

export const blockSchema = z.discriminatedUnion('type', [
  // Grande en-tête : en premier bloc, elle occupe toute la largeur sous le logo.
  z.object({ type: z.literal('hero'), title: text(120), accent: optional(120), text: optional(600), label: optional(80), url: optional(2000), image: optional(2000), alt: optional(300) }),
  z.object({ type: z.literal('heading'), text: text(200), align: z.enum(['left', 'center']).optional().default('left'), subtitle: optional(300) }),
  // Cartes à icône, deux par ligne (une sous l'autre sur téléphone).
  z.object({ type: z.literal('cards'), items: z.array(z.object({ icon: z.enum(ICONS), title: text(100), text: optional(400), label: optional(60), url: optional(2000) })).max(8) }),
  z.object({ type: z.literal('steps'), items: z.array(z.object({ title: text(120), text: optional(600) })).max(8) }),
  z.object({ type: z.literal('banner'), tone: z.enum(['dark', 'light']).optional().default('dark'), title: text(150), text: optional(600), label: optional(60), url: optional(2000) }),
  z.object({ type: z.literal('text'), text: text(8000) }),
  z.object({ type: z.literal('list'), items: z.array(text(500)).max(30) }),
  z.object({ type: z.literal('image'), url, alt: text(300).optional().default(''), caption: text(500).optional().default('') }),
  z.object({ type: z.literal('button'), label: text(80), url }),
  z.object({ type: z.literal('panel'), highlight: text(40).optional().default(''), text: text(2000) }),
  z.object({ type: z.literal('divider') }),
]);
export const blocksSchema = z.array(blockSchema).max(60);
export type Block = z.infer<typeof blockSchema>;
/** Bloc tel qu'on l'écrit : les champs facultatifs peuvent manquer. */
export type BlockInput = z.input<typeof blockSchema>;

export interface MergeValues {
  nom?: string | null;
  entreprise?: string | null;
  email?: string | null;
}

const site = () => env.appUrl.replace(/\/$/, '');
/** « /services » → « https://in-network.dz/services » ; adresses complètes, mailto: et tel: inchangés. */
export const absoluteUrl = (value: string) => (value.startsWith('/') ? `${site()}${value}` : value);
const safeHref = (value: string) => {
  const href = absoluteUrl(value.trim());
  return /^(https?:|mailto:|tel:)/i.test(href) ? href : '#';
};

/** Remplace les variables par les valeurs (déjà échappées) du destinataire. */
function merge(escaped: string, values: MergeValues) {
  return escaped.replace(/\{\{\s*(nom|entreprise|email)\s*\}\}/gi, (_match, key: string) => escapeHtml(values[key.toLowerCase() as keyof MergeValues] ?? ''));
}

/** Texte saisi → HTML sûr : échappement, variables, **gras**, [liens](url), retours à la ligne. */
function inline(value: string, values: MergeValues) {
  let html = merge(escapeHtml(value), values);
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => `<a href="${escapeHtml(safeHref(href.replace(/&amp;/g, '&')))}">${label}</a>`);
  // « Bonjour , » quand le nom manque.
  html = html.replace(/ +,/g, ',');
  // Espaces insécables : « ? », « : », « ! » et « IN NETWORK » ne se coupent pas en fin de ligne.
  html = html.replace(/ ([?!:;»])/g, '&nbsp;$1').replace(/« /g, '«&nbsp;').replace(/IN NETWORK/g, 'IN&nbsp;NETWORK');
  return html.replace(/\n/g, '<br>');
}

const paragraphs = (value: string, values: MergeValues) =>
  value
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => `<p>${inline(chunk, values)}</p>`)
    .join('');

const FONT = "Helvetica, Arial, 'Segoe UI', sans-serif";
const SERIF = "'Roboto Slab', Georgia, 'Times New Roman', serif";
const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';
/** Textes en gras sur fond bleu nuit : blancs, et non bleu nuit. */
const onDark = (html: string) => html.replace(/<strong>/g, '<strong style="color:#ffffff;">').replace(/<a href/g, '<a style="color:#ffffff;" href');

const solidButton = (label: string, url: string, color: string, size = 15) =>
  `<table ${TABLE} style="margin:0 auto;"><tr><td style="border-radius:10px;background:${color};"><a href="${escapeHtml(safeHref(url))}" style="display:inline-block;padding:${size > 14 ? '15px 28px' : '11px 16px'};font-family:${FONT};font-size:${size}px;font-weight:bold;line-height:1.1;color:#ffffff;text-decoration:none;border-radius:10px;">${label}&nbsp;&rarr;</a></td></tr></table>`;

type HeroBlock = Extract<Block, { type: 'hero' }>;

/** Ligne(s) de tableau de la grande en-tête, pour renderEmail({ hero }). */
export function renderHero(block: HeroBlock, values: MergeValues = {}): string {
  const accent = block.accent ? `<br><span style="color:#F07A68;">${inline(block.accent, values)}</span>` : '';
  const intro = block.text ? `<p style="margin:16px auto 0;max-width:440px;font-family:${FONT};font-size:16px;line-height:1.6;color:#D5DAE8;">${onDark(inline(block.text, values))}</p>` : '';
  const button = block.label && block.url ? `<div style="padding-top:24px;">${solidButton(escapeHtml(block.label), block.url, '#D44835')}</div>` : '';
  const image = block.image
    ? `<img src="${escapeHtml(absoluteUrl(block.image))}" width="600" alt="${escapeHtml(block.alt)}" style="display:block;width:100%;max-width:600px;height:auto;border:0;font-family:${FONT};font-size:14px;line-height:1.5;color:#D5DAE8;">`
    : '';
  // Textes et image dans la même cellule : sinon un filet clair apparaît entre deux lignes.
  return `<tr><td align="center" style="background:#001042;padding:0;text-align:center;"><div style="padding:14px 28px 30px;"><h1 class="hero-title" style="margin:0;font-family:${SERIF};font-size:38px;line-height:1.18;font-weight:bold;color:#ffffff;">${inline(block.title, values)}${accent}</h1>${intro}${button}</div>${image}</td></tr>`;
}

export function renderBlocks(blocks: Block[], values: MergeValues = {}): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'hero':
          // Ailleurs qu'en premier : même visuel, dans le corps du message.
          return `<table ${TABLE} width="100%" style="margin:0 0 24px;border-radius:14px;overflow:hidden;">${renderHero(block, values)}</table>`;
        case 'heading': {
          if (!block.text) return '';
          const center = block.align === 'center';
          const subtitle = block.subtitle ? `<p style="margin:0 0 22px;font-family:${FONT};font-size:15px;line-height:1.6;color:#2B3352;${center ? 'text-align:center;' : ''}">${inline(block.subtitle, values)}</p>` : '';
          return `<h2 style="margin:${center ? '16px' : '0'} 0 ${subtitle ? '8px' : center ? '22px' : '14px'};font-family:${SERIF};font-size:${center ? 24 : 20}px;line-height:1.3;color:#001042;${center ? 'text-align:center;' : ''}">${inline(block.text, values)}</h2>${subtitle}`;
        }
        case 'cards': {
          const items = block.items.filter((item) => item.title || item.text);
          const card = (item: (typeof items)[number]) =>
            `<td class="col" width="48%" valign="top" align="center" style="padding:24px 18px;border:1px solid #E4DCCB;border-radius:16px;text-align:center;"><img src="${site()}/emails/icones/${item.icon}.png" width="56" height="56" alt="" style="display:block;margin:0 auto 14px;border:0;"><p style="margin:0 0 8px;font-family:${SERIF};font-size:16px;line-height:1.35;font-weight:bold;color:#001042;">${inline(item.title, values)}</p>${item.text ? `<p style="margin:0 0 16px;font-family:${FONT};font-size:14px;line-height:1.55;color:#2B3352;">${inline(item.text, values)}</p>` : ''}${item.label && item.url ? solidButton(escapeHtml(item.label), item.url, '#001042', 13) : ''}</td>`;
          const gap = '<td class="gap" width="4%" style="font-size:0;line-height:0;">&nbsp;</td>';
          let rows = '';
          for (let i = 0; i < items.length; i += 2) {
            const right = items[i + 1];
            rows += `<table ${TABLE} width="100%" style="margin:0 0 14px;border-collapse:separate;"><tr>${card(items[i])}${gap}${right ? card(right) : '<td class="col" width="48%"></td>'}</tr></table>`;
          }
          return rows ? `<div style="margin:0 0 26px;">${rows}</div>` : '';
        }
        case 'steps': {
          const items = block.items.filter((item) => item.title || item.text);
          return items.length
            ? `<table ${TABLE} width="100%" style="margin:0 0 26px;">${items
                .map((item, i) => {
                  const last = i === items.length - 1;
                  return `<tr><td width="52" valign="top" style="padding:0 16px 0 0;"><table ${TABLE}><tr><td width="36" height="36" align="center" valign="middle" style="width:36px;height:36px;border-radius:18px;background:#D44835;font-family:${SERIF};font-size:16px;font-weight:bold;color:#ffffff;">${i + 1}</td></tr></table>${last ? '' : '<div style="width:0;height:44px;margin:6px 0 6px 17px;border-left:2px dashed #E4C9BE;font-size:0;">&nbsp;</div>'}</td><td valign="top" style="padding:6px 0 ${last ? 0 : 18}px;"><p style="margin:0 0 5px;font-family:${SERIF};font-size:17px;line-height:1.35;font-weight:bold;color:#001042;">${inline(item.title, values)}</p>${item.text ? `<p style="margin:0;font-family:${FONT};font-size:15px;line-height:1.6;color:#2B3352;">${inline(item.text, values)}</p>` : ''}</td></tr>`;
                })
                .join('')}</table>`
            : '';
        }
        case 'banner': {
          if (!block.title && !block.text) return '';
          const dark = block.tone === 'dark';
          const body = block.text ? inline(block.text, values) : '';
          return `<table ${TABLE} width="100%" style="margin:0 0 20px;border-collapse:separate;"><tr><td align="center" style="padding:${dark ? '30px 26px' : '22px 24px'};border-radius:16px;background:${dark ? '#001042' : '#F6F0E6'};text-align:center;"><p style="margin:0 0 8px;font-family:${SERIF};font-size:${dark ? 21 : 17}px;line-height:1.35;font-weight:bold;color:${dark ? '#ffffff' : '#001042'};">${inline(block.title, values)}</p>${body ? `<p style="margin:0;font-family:${FONT};font-size:15px;line-height:1.6;color:${dark ? '#D5DAE8' : '#2B3352'};">${dark ? onDark(body) : body}</p>` : ''}${block.label && block.url ? `<div style="padding-top:18px;">${solidButton(escapeHtml(block.label), block.url, dark ? '#D44835' : '#001042', dark ? 15 : 13)}</div>` : ''}</td></tr></table>`;
        }
        case 'text':
          return paragraphs(block.text, values);
        case 'list': {
          const items = block.items.filter((item) => item.trim());
          return items.length ? `<ul>${items.map((item) => `<li>${inline(item, values)}</li>`).join('')}</ul>` : '';
        }
        case 'image': {
          if (!block.url) return '';
          const caption = block.caption ? `<p style="margin:8px 0 0;font-family:${FONT};font-size:13px;line-height:1.5;color:#6B7290;text-align:center;">${inline(block.caption, values)}</p>` : '';
          return `<div style="margin:8px 0 22px;"><img src="${escapeHtml(absoluteUrl(block.url))}" alt="${escapeHtml(block.alt ?? '')}" width="528" style="display:block;width:100%;max-width:528px;height:auto;border:1px solid #E4DCCB;border-radius:12px;">${caption}</div>`;
        }
        case 'button':
          return block.label && block.url ? emailButton(escapeHtml(block.label), safeHref(block.url)) : '';
        case 'panel': {
          const highlight = block.highlight
            ? `<p style="margin:0 0 6px;font-size:34px;line-height:1.1;font-weight:bold;color:#D44835;">${inline(block.highlight, values)}</p>`
            : '';
          return emailPanel(`${highlight}<p style="margin:0;">${inline(block.text, values)}</p>`);
        }
        case 'divider':
          return '<div style="margin:24px 0;border-top:1px solid #E4DCCB;line-height:0;font-size:0;">&nbsp;</div>';
        default:
          return '';
      }
    })
    .join('');
}

/** Objet du message, avec les variables du destinataire (« , votre espace… » sans nom → « Votre espace… »). */
export function renderSubject(subject: string, values: MergeValues) {
  const merged = subject
    .replace(/\{\{\s*(nom|entreprise|email)\s*\}\}/gi, (_m, key: string) => values[key.toLowerCase() as keyof MergeValues] ?? '')
    .replace(/ +,/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,]+/, '')
    .trim();
  return merged.charAt(0).toUpperCase() + merged.slice(1);
}
