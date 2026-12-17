// Campagnes e-mailing (cf. backend/src/modules/campaigns).

// Icônes des cartes : public/emails/icones/<clé>.png.
export const EMAIL_ICONS = {
  services: 'Services',
  documents: 'Documents',
  reservation: 'Calendrier',
  message: 'Message',
  compte: 'Compte',
  cle: 'Clé',
  courrier: 'Courrier',
  cadeau: 'Cadeau',
  equipe: 'Assistance',
  reseau: 'Réseau',
  graphique: 'Graphique',
  etoile: 'Étoile',
} as const;
export type EmailIcon = keyof typeof EMAIL_ICONS;
export interface EmailCard {
  icon: EmailIcon;
  title: string;
  text?: string;
  label?: string;
  url?: string;
}
export interface EmailStep {
  title: string;
  text?: string;
}

export type EmailBlock =
  | { type: 'hero'; title: string; accent?: string; text?: string; label?: string; url?: string; image?: string; alt?: string }
  | { type: 'heading'; text: string; align?: 'left' | 'center'; subtitle?: string }
  | { type: 'cards'; items: EmailCard[] }
  | { type: 'steps'; items: EmailStep[] }
  | { type: 'banner'; tone?: 'dark' | 'light'; title: string; text?: string; label?: string; url?: string }
  | { type: 'text'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'image'; url: string; alt?: string; caption?: string }
  | { type: 'button'; label: string; url: string }
  | { type: 'panel'; highlight?: string; text: string }
  | { type: 'divider' };

export type BlockType = EmailBlock['type'];

export interface EmailTemplate {
  id: string;
  name: string;
  description: string | null;
  subject: string;
  blocks: EmailBlock[];
  builtIn: string | null;
  updatedAt: string;
}

export type CampaignStatus = 'DRAFT' | 'SENDING' | 'SENT' | 'STOPPED';
export type AudienceKey = 'clients_actifs' | 'clients_tous' | 'membres' | 'prospects';

export interface CampaignStats {
  total: number;
  sent: number;
  failed: number;
  pending: number;
  skipped: number;
}

export interface CampaignListItem {
  id: string;
  name: string;
  subject: string;
  status: CampaignStatus;
  templateName: string | null;
  audiences: AudienceKey[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdBy: string | null;
  sentBy: string | null;
  stats: CampaignStats;
}

export interface CampaignRecipientRow {
  id: string;
  email: string;
  name: string | null;
  company: string | null;
  leadId: string | null;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED';
  error: string | null;
  sentAt: string | null;
}

export interface CampaignDetail extends Omit<CampaignListItem, 'templateName'> {
  blocks: EmailBlock[];
  extraEmails: string | null;
  excludedEmails: string[];
  stoppedReason: string | null;
  template: { id: string; name: string } | null;
  recipients: CampaignRecipientRow[];
  emailConfigured: boolean;
}

export interface AudienceOption {
  key: AudienceKey;
  label: string;
  hint: string;
  count: number;
}

export interface PlannedRecipient {
  email: string;
  name: string | null;
  company: string | null;
  leadId: string | null;
  source: string;
  excluded: boolean;
}

export interface CampaignRecipientsPreview {
  audiences: AudienceOption[];
  recipients: PlannedRecipient[];
  selectedCount: number;
  invalid: string[];
  skipped: { email: string; reason: string }[];
}

export const CAMPAIGN_STATUS: Record<CampaignStatus, { label: string; tone: 'gray' | 'blue' | 'green' | 'orange' }> = {
  DRAFT: { label: 'Brouillon', tone: 'gray' },
  SENDING: { label: 'Envoi en cours', tone: 'blue' },
  SENT: { label: 'Envoyée', tone: 'green' },
  STOPPED: { label: 'Arrêtée', tone: 'orange' },
};
