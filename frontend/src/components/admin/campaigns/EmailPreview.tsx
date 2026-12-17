'use client';

import { useEffect, useRef, useState } from 'react';
import { Monitor, Smartphone } from 'lucide-react';
import { api } from '@/lib/admin-api';
import { cn } from '@/lib/utils';
import type { EmailBlock } from '@/types/campaigns';

// Aperçu fidèle : le serveur met le message en page (charte des e-mails), avec
// un destinataire d'exemple. Rafraîchi une demi-seconde après la dernière frappe.
export function EmailPreview({ subject, blocks }: { subject: string; blocks: EmailBlock[] }) {
  const [html, setHtml] = useState<string>('');
  const [renderedSubject, setRenderedSubject] = useState('');
  const [error, setError] = useState(false);
  const [mobile, setMobile] = useState(false);
  // Largeurs réelles d'affichage ; la version ordinateur est réduite pour tenir
  // dans la colonne (sinon l'e-mail passerait en version téléphone).
  const frame = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const width = mobile ? 390 : 700;
  const scale = available ? Math.min(1, available / width) : 1;

  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .post<{ data: { subject: string; html: string } }>('/api/admin/crm/campaigns/preview', { subject, blocks })
        .then((res) => {
          if (cancelled) return;
          setHtml(res.data.html);
          setRenderedSubject(res.data.subject);
          setError(false);
        })
        .catch(() => !cancelled && setError(true));
    }, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [subject, blocks]);

  return (
    <div className="overflow-hidden rounded-2xl border border-ink-900/10 bg-white shadow-soft">
      <div className="flex items-center justify-between gap-3 border-b border-ink-900/8 bg-ink-900/[0.03] px-4 py-2.5 text-sm">
        <div className="min-w-0">
        <p className="text-xs text-ink-500">Aperçu — destinataire d’exemple : Karim Benali, EURL Exemple</p>
        <p className="truncate font-semibold text-ink-900">{renderedSubject || subject || 'Sans objet'}</p>
        </div>
        <div className="flex shrink-0 gap-1">
          {([[false, 'Ordinateur', Monitor], [true, 'Téléphone', Smartphone]] as const).map(([value, label, Icon]) => (
            <button key={label} type="button" aria-label={label} title={label} aria-pressed={mobile === value} onClick={() => setMobile(value)} className={cn('rounded-lg p-1.5', mobile === value ? 'bg-ink-900 text-white' : 'text-ink-500 hover:bg-ink-900/5')}>
              <Icon className="h-4 w-4" />
            </button>
          ))}
        </div>
      </div>
      {error && <p className="p-4 text-sm text-brand-orange">L’aperçu n’a pas pu être affiché. Vérifiez les blocs (un lien ou une image mal saisis ?).</p>}
      <div ref={frame} className={cn('h-[72vh] overflow-hidden bg-[#F6F0E6]', error && 'hidden')}>
        <iframe
          title="Aperçu de l’e-mail"
          srcDoc={html}
          className="block border-0"
          style={{ width, height: `${100 / scale}%`, transform: `scale(${scale})`, transformOrigin: 'top left', marginLeft: Math.max(0, (available - width * scale) / 2) }}
          sandbox="allow-popups allow-popups-to-escape-sandbox"
        />
      </div>
    </div>
  );
}
