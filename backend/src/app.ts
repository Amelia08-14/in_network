import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { env } from './config/env';
import { apiRateLimit } from './middleware/rateLimit';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';

import { authRouter } from './modules/auth/auth.routes';
import { profilesRouter } from './modules/profiles/profiles.routes';
import { companiesRouter } from './modules/companies/companies.routes';
import { expertsRouter } from './modules/experts/experts.routes';
import { tagsRouter } from './modules/tags/tags.routes';
import { sitesRouter } from './modules/sites/sites.routes';
import { spacesRouter } from './modules/spaces/spaces.routes';
import { plansRouter } from './modules/plans/plans.routes';
import { subscriptionsRouter } from './modules/subscriptions/subscriptions.routes';
import { bookingsRouter } from './modules/bookings/bookings.routes';
import { servicesRouter } from './modules/services/services.routes';
import { eventsRouter } from './modules/events/events.routes';
import { connectionsRouter } from './modules/connections/connections.routes';
import { messagesRouter } from './modules/messages/messages.routes';
import { supportMemberRouter } from './modules/support/support.routes';
import { notificationsRouter } from './modules/notifications/notifications.routes';
import { paymentsRouter } from './modules/payments/payments.routes';
import { adminRouter } from './modules/admin/admin.routes';
import { campaignsPublicRouter } from './modules/campaigns/campaigns.routes';
import { testimonialsRouter } from './modules/testimonials/testimonials.routes';
import { partnersRouter } from './modules/partners/partners.routes';
import { uploadsRouter, UPLOADS_DIR } from './modules/uploads/uploads.routes';
import { contactRouter } from './modules/contact/contact.routes';
import { optionsRouter } from './modules/settings/settings.routes';
import { memberRouter } from './modules/situation/situation.routes';
import { memberSpaceRouter } from './modules/member/memberSpace.routes';
import { leadWebhookRouter } from './modules/webhooks/leadWebhook.routes';

export const app = express();

const allowedCorsOrigins = new Set([
  ...env.corsOrigin,
  env.appUrl,
  // Domaines publics canoniques. Les garder ici évite qu'une variable CORS
  // incomplète en production (www ou non-www manquant) bloque tous les appels
  // navigateur, notamment l'inscription.
  'https://in-network.dz',
  'https://www.in-network.dz',
]);

// Derrière Nginx (reverse proxy) en prod : sans ça, req.protocol vaut
// toujours 'http' (la connexion Nginx -> Node est en clair en interne), même
// pour un visiteur en HTTPS. Ça cassait silencieusement les URLs générées à
// l'upload (backend/src/modules/uploads/uploads.routes.ts utilise
// req.protocol) — enregistrées en http:// alors que le site est en https://,
// rejetées ensuite par l'optimiseur d'images Next.js (contenu mixte).
app.set('trust proxy', 1);

app.use(helmet());
app.use(
  cors({
    origin(origin, callback) {
      // Les requêtes serveur-à-serveur et les outils sans en-tête Origin sont
      // autorisés ; dans le navigateur, seules les origines listées le sont.
      callback(null, !origin || allowedCorsOrigins.has(origin));
    },
    credentials: true,
  }),
);
app.use(morgan(env.isProduction ? 'combined' : 'dev'));
app.use(express.json());
app.use(cookieParser());
// Réponses JSON compressées (gzip) : 30 Ko d'événements → ≈ 5 Ko sur le réseau.
app.use(compression());

// Images et vidéos uploadées (événements, experts, partenaires, membres) —
// servies en statique, avec CORP ouvert pour que le frontend (autre origine en
// dev) puisse les charger. Audit de performance du 05/11/2026 :
// - avant le limiteur de requêtes : une galerie (images + vidéos lues par
//   morceaux) épuisait vite le quota de 120 requêtes/minute d'un visiteur ;
// - cache navigateur de 30 jours : chaque fichier porte un nom unique
//   (remplacer un média crée un nouveau fichier), il n'a pas à être revalidé
//   à chaque visite.
app.use(
  '/uploads',
  (req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  },
  express.static(UPLOADS_DIR, { maxAge: '30d' }),
);

app.use(apiRateLimit);

app.get('/health', (_req, res) => res.json({ status: 'ok', env: env.nodeEnv }));

app.use('/api/auth', authRouter);
// Espace membre : « Situation du compte » (devis, justificatifs de paiement).
app.use('/api/member', memberRouter);
app.use('/api/member', memberSpaceRouter);
app.use('/api/profiles', profilesRouter);
app.use('/api/companies', companiesRouter);
app.use('/api/experts', expertsRouter);
app.use('/api/tags', tagsRouter);
app.use('/api/sites', sitesRouter);
app.use('/api/spaces', spacesRouter);
app.use('/api/plans', plansRouter);
app.use('/api/subscriptions', subscriptionsRouter);
app.use('/api/bookings', bookingsRouter);
app.use('/api/services', servicesRouter);
app.use('/api/events', eventsRouter);
app.use('/api/connections', connectionsRouter);
app.use('/api/messages', messagesRouter);
// Messagerie membre ↔ équipe IN NETWORK (le pendant backoffice est /api/admin/support).
app.use('/api/support', supportMemberRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/payments', paymentsRouter);
app.use('/api/admin', adminRouter);
app.use('/api/campaigns', campaignsPublicRouter);
app.use('/api/uploads', uploadsRouter);
app.use('/api/testimonials', testimonialsRouter);
app.use('/api/partners', partnersRouter);
app.use('/api/contact', contactRouter);
app.use('/api/options', optionsRouter);
// Leads des formulaires publicitaires des réseaux (Make / Zapier), par jeton.
app.use('/api/webhooks/leads', leadWebhookRouter);

app.use(notFoundHandler);
app.use(errorHandler);
