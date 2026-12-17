'use client';

import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Heading2, Image as ImageIcon, LayoutGrid, List, ListOrdered, Minus, PanelTop, RectangleHorizontal, MousePointerClick, Plus, Sparkles, Trash2, Type, Upload } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { adminApiPostForm } from '@/lib/admin-api';
import { errorMessage } from '@/components/admin/crm-ui';
import { cn } from '@/lib/utils';
import { EMAIL_ICONS, type BlockType, type EmailBlock, type EmailCard, type EmailIcon, type EmailStep } from '@/types/campaigns';

// Éditeur par blocs des e-mails de campagne : pas de HTML à écrire, la mise en
// page (charte IN NETWORK) est faite par le serveur. Chaque bloc se modifie,
// se déplace et se supprime ; l'aperçu à côté se met à jour en direct.

export const BLOCK_TYPES: { type: BlockType; label: string; icon: typeof Type; make: () => EmailBlock }[] = [
  { type: 'hero', label: 'Grande en-tête', icon: PanelTop, make: () => ({ type: 'hero', title: 'Votre titre', accent: '', text: '', label: 'En savoir plus', url: '/services', image: '', alt: '' }) },
  { type: 'cards', label: 'Cartes à icône', icon: LayoutGrid, make: () => ({ type: 'cards', items: [{ icon: 'services', title: '' }, { icon: 'message', title: '' }] }) },
  { type: 'steps', label: 'Étapes numérotées', icon: ListOrdered, make: () => ({ type: 'steps', items: [{ title: '' }, { title: '' }] }) },
  { type: 'banner', label: 'Bandeau', icon: RectangleHorizontal, make: () => ({ type: 'banner', tone: 'dark', title: '', text: '', label: '', url: '' }) },
  { type: 'heading', label: 'Titre', icon: Heading2, make: () => ({ type: 'heading', text: '' }) },
  { type: 'text', label: 'Texte', icon: Type, make: () => ({ type: 'text', text: '' }) },
  { type: 'list', label: 'Liste à puces', icon: List, make: () => ({ type: 'list', items: [''] }) },
  { type: 'image', label: 'Image / capture', icon: ImageIcon, make: () => ({ type: 'image', url: '', alt: '', caption: '' }) },
  { type: 'button', label: 'Bouton', icon: MousePointerClick, make: () => ({ type: 'button', label: 'En savoir plus', url: '/services' }) },
  { type: 'panel', label: 'Encadré (offre, code…)', icon: Sparkles, make: () => ({ type: 'panel', highlight: '−10 %', text: '' }) },
  { type: 'divider', label: 'Séparateur', icon: Minus, make: () => ({ type: 'divider' }) },
];
const LABEL = Object.fromEntries(BLOCK_TYPES.map((b) => [b.type, b])) as Record<BlockType, (typeof BLOCK_TYPES)[number]>;

export function FormattingHelp() {
  return (
    <p className="rounded-xl bg-ink-900/[0.04] px-3 py-2 text-xs leading-relaxed text-ink-600">
      Dans les textes : <code className="font-semibold">**gras**</code>, <code className="font-semibold">[texte du lien](https://…)</code>, une ligne vide pour un nouveau paragraphe.
      Variables remplacées pour chaque destinataire : <code className="font-semibold">{'{{nom}}'}</code>, <code className="font-semibold">{'{{entreprise}}'}</code>, <code className="font-semibold">{'{{email}}'}</code>.
      Un lien qui commence par « / » mène au site (ex. <code>/services</code>).
    </p>
  );
}

function ImageUpload({ url, onChange, disabled }: { url: string; onChange: (url: string) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const res = await adminApiPostForm<{ data: { url: string } }>('/api/admin/crm/campaigns/images', file, {});
      onChange(res.data.url);
    } catch (err) {
      setError(errorMessage(err, 'L’image n’a pas pu être envoyée.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex gap-2">
        <Input value={url} onChange={(e) => onChange(e.target.value)} placeholder="Adresse de l’image, ou téléversez-la →" disabled={disabled} />
        <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
        <Button type="button" variant="outline" size="md" onClick={() => input.current?.click()} disabled={disabled || busy} className="shrink-0">
          <Upload className="h-4 w-4" /> {busy ? 'Envoi…' : 'Téléverser'}
        </Button>
      </div>
      {error && <p className="text-xs font-semibold text-brand-orange">{error}</p>}
      {url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="max-h-40 rounded-lg border border-ink-900/10 object-contain" />
      )}
    </>
  );
}

/** Bouton facultatif : texte et lien. */
function LinkFields({ label, url, onChange, disabled }: { label?: string; url?: string; onChange: (patch: { label?: string; url?: string }) => void; disabled?: boolean }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Input value={label ?? ''} onChange={(e) => onChange({ label: e.target.value })} placeholder="Texte du bouton (facultatif)" disabled={disabled} />
      <Input value={url ?? ''} onChange={(e) => onChange({ url: e.target.value })} placeholder="/services ou https://…" disabled={disabled} />
    </div>
  );
}

/** Liste de cartes ou d'étapes : modifier, ajouter (8 au plus), supprimer. */
function ItemList<T>({ items, onChange, make, addLabel, name, disabled, children }: { items: T[]; onChange: (items: T[]) => void; make: () => T; addLabel: string; name: string; disabled?: boolean; children: (item: T, patch: (p: Partial<T>) => void) => React.ReactNode }) {
  return (
    <div className="space-y-2">
      {items.map((item, i) => (
        <div key={i} className="space-y-2 rounded-lg bg-ink-900/[0.03] p-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-ink-500">
            {name} {i + 1}
            {!disabled && (
              <button type="button" aria-label={`Supprimer : ${name} ${i + 1}`} onClick={() => onChange(items.filter((_, j) => j !== i))} className="rounded-md p-1 hover:bg-red-50 hover:text-red-700">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          {children(item, (p) => onChange(items.map((it, j) => (j === i ? { ...it, ...p } : it))))}
        </div>
      ))}
      {!disabled && items.length < 8 && (
        <button type="button" onClick={() => onChange([...items, make()])} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline">
          <Plus className="h-3.5 w-3.5" /> {addLabel}
        </button>
      )}
    </div>
  );
}

const SELECT = 'h-10 rounded-xl border border-ink-900/15 bg-white px-3 text-sm text-ink-900';

function BlockFields({ block, onChange, disabled }: { block: EmailBlock; onChange: (b: EmailBlock) => void; disabled?: boolean }) {
  switch (block.type) {
    case 'hero':
      return (
        <div className="space-y-2">
          <Input value={block.title} onChange={(e) => onChange({ ...block, title: e.target.value })} placeholder="Titre" disabled={disabled} />
          <Input value={block.accent ?? ''} onChange={(e) => onChange({ ...block, accent: e.target.value })} placeholder="Suite du titre, en couleur (facultatif)" disabled={disabled} />
          <Textarea value={block.text ?? ''} onChange={(e) => onChange({ ...block, text: e.target.value })} rows={3} placeholder="Phrase d’introduction (facultatif)" disabled={disabled} />
          <LinkFields label={block.label} url={block.url} onChange={(p) => onChange({ ...block, ...p })} disabled={disabled} />
          <ImageUpload url={block.image ?? ''} onChange={(image) => onChange({ ...block, image })} disabled={disabled} />
          <Input value={block.alt ?? ''} onChange={(e) => onChange({ ...block, alt: e.target.value })} placeholder="Description de l’image (lue si l’image ne s’affiche pas)" disabled={disabled} />
          <p className="text-xs text-ink-500">Placée en premier, elle occupe toute la largeur sous le logo.</p>
        </div>
      );
    case 'cards':
      return (
        <ItemList<EmailCard> items={block.items} onChange={(items) => onChange({ ...block, items })} make={() => ({ icon: 'etoile', title: '' })} addLabel="Ajouter une carte" name="Carte" disabled={disabled}>
          {(item, patch) => (
            <>
              <div className="flex items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/emails/icones/${item.icon}.png`} alt="" className="h-9 w-9 shrink-0" />
                <select aria-label="Icône" value={item.icon} onChange={(e) => patch({ icon: e.target.value as EmailIcon })} disabled={disabled} className={SELECT}>
                  {Object.entries(EMAIL_ICONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
                <Input value={item.title} onChange={(e) => patch({ title: e.target.value })} placeholder="Titre" disabled={disabled} />
              </div>
              <Textarea value={item.text ?? ''} onChange={(e) => patch({ text: e.target.value })} rows={2} placeholder="Texte" disabled={disabled} />
              <LinkFields label={item.label} url={item.url} onChange={patch} disabled={disabled} />
            </>
          )}
        </ItemList>
      );
    case 'steps':
      return (
        <ItemList<EmailStep> items={block.items} onChange={(items) => onChange({ ...block, items })} make={() => ({ title: '' })} addLabel="Ajouter une étape" name="Étape" disabled={disabled}>
          {(item, patch) => (
            <>
              <Input value={item.title} onChange={(e) => patch({ title: e.target.value })} placeholder="Titre" disabled={disabled} />
              <Textarea value={item.text ?? ''} onChange={(e) => patch({ text: e.target.value })} rows={2} placeholder="Texte" disabled={disabled} />
            </>
          )}
        </ItemList>
      );
    case 'banner':
      return (
        <div className="space-y-2">
          <select aria-label="Couleur du bandeau" value={block.tone ?? 'dark'} onChange={(e) => onChange({ ...block, tone: e.target.value as 'dark' | 'light' })} disabled={disabled} className={SELECT}>
            <option value="dark">Bleu nuit</option>
            <option value="light">Beige</option>
          </select>
          <Input value={block.title} onChange={(e) => onChange({ ...block, title: e.target.value })} placeholder="Titre" disabled={disabled} />
          <Textarea value={block.text ?? ''} onChange={(e) => onChange({ ...block, text: e.target.value })} rows={2} placeholder="Texte (facultatif)" disabled={disabled} />
          <LinkFields label={block.label} url={block.url} onChange={(p) => onChange({ ...block, ...p })} disabled={disabled} />
        </div>
      );
    case 'heading':
      return (
        <div className="space-y-2">
          <Input value={block.text} onChange={(e) => onChange({ ...block, text: e.target.value })} placeholder="Titre" disabled={disabled} />
          <label className="flex items-center gap-2 text-xs text-ink-600">
            <input type="checkbox" checked={block.align === 'center'} onChange={(e) => onChange({ ...block, align: e.target.checked ? 'center' : 'left' })} disabled={disabled} /> Centrer et agrandir
          </label>
        </div>
      );
    case 'text':
      return <Textarea value={block.text} onChange={(e) => onChange({ ...block, text: e.target.value })} rows={Math.min(14, Math.max(4, block.text.split('\n').length + 1))} placeholder="Votre texte…" disabled={disabled} />;
    case 'list':
      return (
        <Textarea
          value={block.items.join('\n')}
          onChange={(e) => onChange({ ...block, items: e.target.value.split('\n') })}
          rows={Math.max(3, block.items.length + 1)}
          placeholder="Un point par ligne"
          disabled={disabled}
        />
      );
    case 'image':
      return (
        <div className="space-y-2">
          <ImageUpload url={block.url} onChange={(url) => onChange({ ...block, url })} disabled={disabled} />
          <Input value={block.caption ?? ''} onChange={(e) => onChange({ ...block, caption: e.target.value })} placeholder="Légende sous l’image (facultatif)" disabled={disabled} />
          <Input value={block.alt ?? ''} onChange={(e) => onChange({ ...block, alt: e.target.value })} placeholder="Description de l’image (lue si l’image ne s’affiche pas)" disabled={disabled} />
        </div>
      );
    case 'button':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={block.label} onChange={(e) => onChange({ ...block, label: e.target.value })} placeholder="Texte du bouton" disabled={disabled} />
          <Input value={block.url} onChange={(e) => onChange({ ...block, url: e.target.value })} placeholder="/services ou https://…" disabled={disabled} />
        </div>
      );
    case 'panel':
      return (
        <div className="space-y-2">
          <Input value={block.highlight ?? ''} onChange={(e) => onChange({ ...block, highlight: e.target.value })} placeholder="En grand (ex. −10 %), facultatif" disabled={disabled} />
          <Textarea value={block.text} onChange={(e) => onChange({ ...block, text: e.target.value })} rows={3} placeholder="Texte de l’encadré" disabled={disabled} />
        </div>
      );
    case 'divider':
      return <p className="text-xs text-ink-500">Un trait horizontal pour séparer deux parties du message.</p>;
  }
}

function AddMenu({ at, adding, setAdding, insert, disabled }: { at: number; adding: number | null; setAdding: (at: number | null) => void; insert: (at: number, block: EmailBlock) => void; disabled?: boolean }) {
  if (adding === at) {
    return (
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-dashed border-ink-900/20 bg-white p-2">
        {BLOCK_TYPES.map(({ type, label, icon: Icon, make }) => (
          <button key={type} type="button" onClick={() => insert(at, make())} className="inline-flex items-center gap-1.5 rounded-lg bg-ink-900/5 px-2.5 py-1.5 text-xs font-semibold text-ink-800 hover:bg-ink-900/10">
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
        <button type="button" onClick={() => setAdding(null)} className="px-2 text-xs text-ink-500 hover:text-ink-900">Annuler</button>
      </div>
    );
  }
  return (
    <button type="button" disabled={disabled} onClick={() => setAdding(at)} className="group flex w-full items-center gap-2 py-0.5 text-xs font-semibold text-ink-400 hover:text-ink-900 disabled:hidden">
      <span className="h-px flex-1 bg-ink-900/10 group-hover:bg-ink-900/25" />
      <Plus className="h-3.5 w-3.5" /> Ajouter un bloc
      <span className="h-px flex-1 bg-ink-900/10 group-hover:bg-ink-900/25" />
    </button>
  );
}

export function BlocksEditor({ blocks, onChange, disabled }: { blocks: EmailBlock[]; onChange: (blocks: EmailBlock[]) => void; disabled?: boolean }) {
  const [adding, setAdding] = useState<number | null>(null);
  const update = (index: number, block: EmailBlock) => onChange(blocks.map((b, i) => (i === index ? block : b)));
  const move = (index: number, delta: number) => {
    const next = [...blocks];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    onChange(next);
  };
  const insert = (index: number, block: EmailBlock) => {
    const next = [...blocks];
    next.splice(index, 0, block);
    onChange(next);
    setAdding(null);
  };

  return (
    <div className="space-y-2">
      <AddMenu at={0} adding={adding} setAdding={setAdding} insert={insert} disabled={disabled} />
      {blocks.map((block, index) => {
        const meta = LABEL[block.type];
        const Icon = meta.icon;
        return (
          <div key={index} className="space-y-2">
            <div className={cn('rounded-xl border border-ink-900/10 bg-white p-3 shadow-soft', disabled && 'opacity-70')}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-ink-500">
                  <Icon className="h-3.5 w-3.5" /> {meta.label}
                </span>
                {!disabled && (
                  <span className="flex items-center gap-0.5">
                    <button type="button" aria-label="Monter" disabled={index === 0} onClick={() => move(index, -1)} className="rounded-md p-1 text-ink-500 hover:bg-ink-900/5 hover:text-ink-900 disabled:opacity-30">
                      <ArrowUp className="h-4 w-4" />
                    </button>
                    <button type="button" aria-label="Descendre" disabled={index === blocks.length - 1} onClick={() => move(index, 1)} className="rounded-md p-1 text-ink-500 hover:bg-ink-900/5 hover:text-ink-900 disabled:opacity-30">
                      <ArrowDown className="h-4 w-4" />
                    </button>
                    <button type="button" aria-label="Supprimer le bloc" onClick={() => onChange(blocks.filter((_, i) => i !== index))} className="rounded-md p-1 text-ink-500 hover:bg-red-50 hover:text-red-700">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </span>
                )}
              </div>
              <BlockFields block={block} onChange={(b) => update(index, b)} disabled={disabled} />
            </div>
            <AddMenu at={index + 1} adding={adding} setAdding={setAdding} insert={insert} disabled={disabled} />
          </div>
        );
      })}
    </div>
  );
}
