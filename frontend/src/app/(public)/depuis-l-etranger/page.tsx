import Image from 'next/image';
import Link from 'next/link';
import { ArrowRight, Globe2, MessageCircle, ShoppingBasket } from 'lucide-react';
import { Container } from '@/components/ui/container';
import { Card } from '@/components/ui/card';
import { buttonVariants } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ScrollReveal } from '@/components/ui/scroll-motion';
import { AddTierRow, AddToCartButton } from '@/components/features/AddToCartButton';
import { serverGet } from '@/lib/server-api';
import { byPrice, splitDescription } from '@/lib/services-order';
import { VENUE_PHOTOS } from '@/lib/venue-photos';
import { cn } from '@/lib/utils';
import type { ServiceCatalogItem } from '@/types';

export const revalidate = 3600;
export const metadata = {
  title: 'Depuis l’étranger',
  description:
    'Vous vivez à l’étranger et souhaitez créer votre entreprise, développer une activité ou investir en Algérie ? Les packs d’accompagnement IN NETWORK, à distance ou sur place.',
};

// Page à part depuis le 16/12/2026 (auparavant un bloc de /services) : les packs
// « Depuis l'étranger » du catalogue (catégorie DIASPORA).

const CONTACT_HREF = `/contact?sujet=${encodeURIComponent('Projet depuis l’étranger')}`;

export default async function AbroadPage() {
  const allServices = await serverGet<ServiceCatalogItem[]>('/api/services', 3600, [], 'services');
  const packs = allServices
    .filter((service) => service.category === 'DIASPORA')
    .sort((a, b) => byPrice(a, b) || a.slug.localeCompare(b.slug));

  return (
    <>
      <section className="relative -mt-24 overflow-hidden md:-mt-28">
        <div className="mx-auto grid max-w-[74rem] items-center gap-10 px-4 pb-14 pt-32 md:pt-36 lg:grid-cols-[1.1fr_1fr] lg:gap-14">
          <div>
            <div className="flex items-center gap-3">
              <span className="h-px w-10 bg-brand-orange" />
              <p className="text-xs font-semibold uppercase tracking-[0.22em] text-ink-600">Depuis l’étranger · Diaspora</p>
            </div>
            <h1 className="mt-6 font-heading text-[clamp(2.2rem,4.2vw,3.3rem)] font-extrabold leading-[1.06] tracking-[-0.02em] text-ink-900">
              De l’étranger à l’Algérie, <span className="text-brand-orange">faites grandir votre projet ici.</span>
            </h1>
            <p className="mt-6 max-w-[540px] text-lg leading-8 text-ink-600">
              Vous vivez à l’étranger et souhaitez créer votre entreprise, développer une activité ou investir en Algérie ?
              IN NETWORK vous accompagne pour franchir les premières étapes de votre implantation, avec des solutions adaptées
              à votre projet et à votre niveau d’avancement.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <a href="#packs" className={cn(buttonVariants({ variant: 'primary', size: 'lg' }), 'gap-2')}>
                Voir les packs <ArrowRight className="h-4 w-4" />
              </a>
              <Link href={CONTACT_HREF} className={cn(buttonVariants({ variant: 'outline', size: 'lg' }), 'gap-2')}>
                <MessageCircle className="h-4 w-4" /> Parler de mon projet
              </Link>
            </div>
          </div>
          <div className="relative aspect-[4/3] overflow-hidden rounded-[2rem] shadow-soft-lg">
            <Image src={VENUE_PHOTOS.terrasse.src} alt={VENUE_PHOTOS.terrasse.alt} fill priority sizes="(min-width: 1024px) 520px, 100vw" className="object-cover" />
          </div>
        </div>
      </section>

      <Container className="pb-24">
        <section id="packs" className="scroll-mt-32 rounded-[2rem] border border-ink-900/8 bg-white/55 p-6 shadow-soft md:p-10">
          <div className="mb-8">
            <h2 className="font-heading text-2xl font-bold text-ink-900 md:text-3xl">Nos packs d’accompagnement</h2>
            <span aria-hidden className="mt-2 block h-1 w-12 rounded-full bg-ink-900" />
            <p className="mt-3 max-w-2xl text-ink-500">Choisissez le pack qui correspond à l’avancement de votre projet, puis ajoutez-le à votre demande de devis.</p>
          </div>

          {packs.length === 0 ? (
            <EmptyState title="Packs en cours de finalisation" description="Contactez-nous pour parler de votre projet." />
          ) : (
            <ScrollReveal stagger={80} className="flex flex-col gap-4">
              {packs.map((pack) => {
                const { intro, bullets } = splitDescription(pack.description);
                const tier = pack.pricingTiers?.[0];
                return (
                  <Card key={pack.id} accent="ink" className="overflow-hidden">
                    <div className="grid lg:grid-cols-[1fr_1.2fr_340px]">
                      <div className="flex flex-col gap-2 p-5 md:p-6">
                        <h3 className="font-heading text-lg font-bold text-ink-900">{pack.title}</h3>
                        <p className="text-sm leading-relaxed text-ink-600">{intro}</p>
                      </div>
                      <div className="border-t border-dashed border-ink-900/10 p-5 md:p-6 lg:border-l lg:border-t-0">
                        {bullets.length > 0 && (
                          <ul className="space-y-2 text-sm text-ink-600">
                            {bullets.map((point) => (
                              <li key={point} className="flex items-start gap-2">
                                <Globe2 className="mt-0.5 h-4 w-4 shrink-0 text-ink-700" /> {point}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div className="flex flex-col justify-center gap-2 border-t border-ink-900/8 bg-ink-900/[0.03] p-5 md:p-6 lg:border-l lg:border-t-0">
                        {tier ? (
                          <AddTierRow
                            tone="ink"
                            label={tier.label}
                            price={tier.price}
                            item={{ targetType: 'SERVICE', targetId: pack.id, title: pack.title, tierLabel: tier.label, price: tier.price, category: pack.category }}
                          />
                        ) : (
                          <AddToCartButton
                            variant="outline"
                            className="w-full"
                            label="Demander un devis"
                            item={{ targetType: 'SERVICE', targetId: pack.id, title: pack.title, price: null, category: pack.category }}
                          />
                        )}
                      </div>
                    </div>
                  </Card>
                );
              })}
            </ScrollReveal>
          )}
          <p className="mt-6 max-w-3xl text-sm text-ink-500">
            IN NETWORK assure l’orientation et la coordination. Les actes juridiques, fiscaux et notariaux sont réalisés par
            les professionnels habilités ; certaines étapes nécessitent une présence physique selon la nature du projet.
            La création à distance se fait sous procuration consulaire, qui prend fin à l’obtention du dernier document.
          </p>
        </section>

        <div className="mt-10 flex flex-col items-start gap-4 rounded-[2rem] bg-ink-900 p-6 text-white sm:flex-row sm:items-center sm:justify-between md:p-8">
          <div>
            <p className="font-heading text-xl font-bold">Domiciliation, bureaux et services aussi à distance</p>
            <p className="mt-1 max-w-2xl text-sm text-white/70">Adresse à Hydra, création d’entreprise, salles de réunion pour vos séjours : retrouvez toutes nos formules.</p>
          </div>
          <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
            <Link href="/services" className={cn(buttonVariants({ variant: 'primary', size: 'md' }), 'gap-2')}>
              Services & tarifs <ArrowRight className="h-4 w-4" />
            </Link>
            <Link href="/devis" className={cn(buttonVariants({ variant: 'outline', size: 'md' }), 'gap-2 border-white/30 bg-transparent text-white hover:bg-white/10')}>
              <ShoppingBasket className="h-4 w-4" /> Ma demande de devis
            </Link>
          </div>
        </div>
      </Container>
    </>
  );
}
