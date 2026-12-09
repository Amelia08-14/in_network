import { prisma } from '../../lib/prisma';
import { logActivity } from './leads.service';
import { computeTotals, vatRateFor } from './money';
import { storedLines } from './quotes.service';

// Régime de TVA d'un client (décision du 09/12/2026). Un client non assujetti
// à la TVA reçoit des devis et des proformas sans TVA puis, au paiement, un bon
// (BN-…) au lieu d'une facture (FA-…). Changer ce réglage sur la fiche
// recalcule les documents encore en brouillon ; un document déjà envoyé au
// client ne change pas (l'annuler puis le refaire si besoin).

export async function applyVatRegime(leadId: string, vatExempt: boolean, actorId: string) {
  const vatRate = vatRateFor(vatExempt);
  const [quotes, invoices, sent] = await Promise.all([
    prisma.quote.findMany({ where: { leadId, status: 'DRAFT' }, include: { lines: true } }),
    prisma.invoice.findMany({ where: { leadId, status: 'DRAFT' }, include: { lines: true } }),
    prisma.invoice.count({ where: { leadId, status: 'SENT', voucher: !vatExempt } }),
  ]);

  for (const quote of quotes) {
    const totals = computeTotals(storedLines(quote.lines), vatRate, { type: quote.discountType, value: Number(quote.discountValue) });
    await prisma.quote.update({
      where: { id: quote.id },
      data: { vatRate, subtotal: totals.subtotal, discountAmount: totals.discountAmount, total: totals.total, approvedAt: null, approvedById: null },
    });
  }
  for (const invoice of invoices) {
    const totals = computeTotals(storedLines(invoice.lines), vatRate, { type: invoice.discountType, value: Number(invoice.discountValue) });
    await prisma.invoice.update({ where: { id: invoice.id }, data: { vatRate, voucher: vatExempt, ...totals } });
  }

  const redone = quotes.length + invoices.length;
  await logActivity(leadId, {
    content: [
      vatExempt
        ? 'Client non assujetti à la TVA : ses documents sont établis sans TVA et il recevra un bon au paiement, au lieu d’une facture.'
        : 'Client assujetti à la TVA : ses documents comptent la TVA et il recevra une facture au paiement.',
      redone ? `${redone} document${redone > 1 ? 's' : ''} en brouillon recalculé${redone > 1 ? 's' : ''}.` : '',
      sent ? `Attention : ${sent} proforma${sent > 1 ? 's' : ''} déjà envoyée${sent > 1 ? 's' : ''} garde${sent > 1 ? 'nt' : ''} l’ancien régime ; annulez-la et refaites-la si besoin.` : '',
    ]
      .filter(Boolean)
      .join(' '),
    authorId: actorId,
  });
  return { redone, sentUnchanged: sent };
}
