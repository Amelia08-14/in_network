import type { BlockInput } from './blocks';

// Modèles fournis (demande du 16/12/2026). Modifiables par l'Office Manager,
// le responsable commercial et la Direction ; créés au premier affichage s'ils
// manquent (cf. ensureBuiltInTemplates). Les captures de l'espace membre sont
// servies par le site : frontend/public/emails/espace-membre/.

export interface BuiltInTemplate {
  key: 'standard' | 'lancement' | 'espace-membre' | 'reduction';
  name: string;
  description: string;
  subject: string;
  blocks: BlockInput[];
}

const SIGNATURE: BlockInput = { type: 'text', text: 'À bientôt,\nL’équipe IN NETWORK' };

export const BUILT_IN_TEMPLATES: BuiltInTemplate[] = [
  {
    key: 'standard',
    name: 'Standard IN NETWORK',
    description: 'Le message type aux couleurs d’IN NETWORK : un titre, votre texte, un bouton. Point de départ de toute nouvelle campagne.',
    subject: 'Des nouvelles d’IN NETWORK',
    blocks: [
      { type: 'heading', text: 'Le titre de votre message' },
      { type: 'text', text: 'Bonjour {{nom}},\n\nÉcrivez ici votre message. Laissez une ligne vide pour commencer un nouveau paragraphe, et entourez un mot de deux astérisques pour le mettre **en gras**.' },
      { type: 'button', label: 'Découvrir nos services', url: '/services' },
      SIGNATURE,
    ],
  },
  {
    key: 'lancement',
    name: 'Lancement de l’espace client',
    description: 'L’annonce du nouvel espace en ligne à toute la base clients : grande en-tête, cartes, étapes pour se connecter.',
    subject: '{{nom}}, votre espace client IN NETWORK est en ligne',
    blocks: [
      {
        type: 'hero',
        title: 'Votre espace client',
        accent: 'est en ligne',
        text: 'Vos services, vos documents et l’équipe IN NETWORK, réunis au même endroit. Sur ordinateur comme sur téléphone.',
        label: 'Activer mon espace',
        url: '/forgot-password',
        image: '/emails/lancement/espace-client.png',
        alt: 'L’espace client IN NETWORK sur ordinateur et sur téléphone',
      },
      { type: 'text', text: 'Bonjour {{nom}},\n\nVous n’avez plus besoin de nous appeler pour vérifier une échéance ou réserver une salle. Votre espace est déjà créé : il ne vous reste qu’à choisir votre mot de passe.' },
      { type: 'heading', text: 'Tout ce que vous pouvez y faire', align: 'center' },
      {
        type: 'cards',
        items: [
          { icon: 'services', title: 'Suivre vos services', text: 'Domiciliation, bureau, abonnement : leur état et leur date d’échéance.', label: 'Mes services', url: '/dashboard/services' },
          { icon: 'documents', title: 'Retrouver vos documents', text: 'Vos prochains devis, factures et bons, à télécharger en PDF.', label: 'Mes documents', url: '/dashboard/documents' },
          { icon: 'reservation', title: 'Réserver une salle', text: 'Choisissez la salle, le jour et le créneau qui vous conviennent.', label: 'Réserver', url: '/dashboard/reservations' },
          { icon: 'message', title: 'Écrire à l’équipe', text: 'Une question sur votre courrier ou un contrat ? Posez-la en ligne.', label: 'Nous écrire', url: '/dashboard/equipe-in-network' },
        ],
      },
      { type: 'heading', text: 'Prêt en trois étapes', align: 'center' },
      {
        type: 'steps',
        items: [
          { title: 'Choisissez votre mot de passe', text: 'Saisissez votre adresse **{{email}}** : vous recevez un lien pour le créer.' },
          { title: 'Complétez votre profil', text: 'Votre activité, une courte présentation et une pièce d’identité. C’est nécessaire pour réserver une salle ou demander un service.' },
          { title: 'Profitez de votre espace', text: 'Vos services et leurs échéances vous y attendent déjà.' },
        ],
      },
      { type: 'banner', tone: 'dark', title: 'Votre espace vous attend', text: 'La première connexion ne prend que quelques minutes.', label: 'Activer mon espace', url: '/forgot-password' },
      { type: 'banner', tone: 'light', title: 'Besoin d’aide pour vous connecter ?', text: 'Répondez simplement à cet e-mail, l’équipe vous accompagne.' },
    ],
  },
  {
    key: 'espace-membre',
    name: 'Votre espace IN NETWORK : mode d’emploi',
    description: 'Explique aux clients comment se connecter et utiliser leur espace en ligne, captures à l’appui.',
    subject: '{{nom}}, votre espace IN NETWORK est prêt',
    blocks: [
      { type: 'heading', text: 'Votre espace client est prêt' },
      {
        type: 'text',
        text: 'Bonjour {{nom}},\n\nVotre espace client IN NETWORK est ouvert. Vous y retrouvez vos services, vos échéances, vos devis et factures, et vous pouvez écrire directement à l’équipe. Voici comment l’utiliser en quelques minutes.',
      },
      { type: 'heading', text: '1. Choisissez votre mot de passe' },
      {
        type: 'text',
        text: 'Votre compte est créé à l’adresse **{{email}}**. Pour votre première connexion, cliquez sur le bouton ci-dessous, saisissez cette adresse et choisissez votre mot de passe grâce au lien que vous recevrez.',
      },
      { type: 'button', label: 'Choisir mon mot de passe', url: '/forgot-password' },
      { type: 'heading', text: '2. Votre accueil' },
      { type: 'image', url: '/emails/espace-membre/01-accueil.jpg', alt: 'L’accueil de l’espace client IN NETWORK', caption: 'L’accueil : vos services en cours, vos prochaines échéances et les actualités du lieu.' },
      { type: 'heading', text: '3. Vos services et leurs échéances' },
      { type: 'image', url: '/emails/espace-membre/02-services.jpg', alt: 'La page Mes services', caption: '« Mes services » : chaque service, son état et sa date d’échéance. Vous êtes prévenu avant chaque renouvellement.' },
      { type: 'heading', text: '4. Devis, factures et bons' },
      { type: 'image', url: '/emails/espace-membre/03-documents.jpg', alt: 'La page Devis et factures', caption: '« Devis et factures » : téléchargez vos documents en PDF à tout moment.' },
      { type: 'heading', text: '5. Réserver une salle' },
      { type: 'image', url: '/emails/espace-membre/04-reservations.jpg', alt: 'La page Réservations', caption: '« Réservations » : choisissez une salle de réunion, un jour et un créneau.' },
      { type: 'heading', text: '6. Écrire à l’équipe' },
      { type: 'image', url: '/emails/espace-membre/05-equipe.jpg', alt: 'La messagerie avec l’équipe IN NETWORK', caption: '« Équipe IN NETWORK » : une question sur votre domiciliation, votre courrier ou une facture ? Écrivez-nous ici.' },
      { type: 'button', label: 'Accéder à mon espace', url: '/login' },
      { type: 'text', text: 'Une difficulté pour vous connecter ? Répondez simplement à cet e-mail, nous vous aidons.' },
      SIGNATURE,
    ],
  },
  {
    key: 'reduction',
    name: 'Offre de réduction',
    description: 'Une offre ou une réduction à annoncer : le montant en grand, les conditions, un bouton.',
    subject: '{{nom}}, une offre réservée à nos clients',
    blocks: [
      { type: 'heading', text: 'Une offre réservée à nos clients' },
      { type: 'text', text: 'Bonjour {{nom}},\n\nMerci de votre confiance. Pour vous remercier, nous vous réservons une réduction sur nos espaces et nos services.' },
      { type: 'panel', highlight: '−10 %', text: 'Sur le renouvellement de votre domiciliation ou de votre abonnement, **jusqu’au 31 janvier**.' },
      { type: 'heading', text: 'Comment en profiter' },
      {
        type: 'list',
        items: ['Répondez à cet e-mail ou appelez-nous pour réserver l’offre.', 'Ou passez nous voir au N°08, Parc Paradou, Hydra, et montrez cet e-mail.', 'Offre non cumulable avec une autre réduction.'],
      },
      { type: 'button', label: 'Voir nos services et tarifs', url: '/services' },
      SIGNATURE,
    ],
  },
];
