import { Router } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { env } from '../../config/env';
import { validate } from '../../middleware/validate';
import { asyncHandler } from '../../utils/asyncHandler';
import { ApiError, ok } from '../../utils/apiResponse';
import { param } from '../../utils/httpParams';
import { assertCanManage, requireScope } from '../crm/scope';
import { UPLOADS_DIR } from '../uploads/uploads.routes';
import { blocksSchema } from './blocks';
import { AUDIENCE_KEYS } from './audience';
import * as campaigns from './campaigns.service';

// /api/admin/crm/campaigns — Office Manager, responsable commercial et Direction
// (ceux qui gèrent les leads), cf. campaigns.service.ts.
export const campaignsRouter = Router();

campaignsRouter.use((req, _res, next) => {
  try {
    assertCanManage(requireScope(req));
    next();
  } catch (error) {
    next(error);
  }
});

const templateSchema = z.object({
  name: z.string().trim().min(1, 'Donnez un nom au modèle.').max(150),
  description: z.string().trim().max(1000).nullish(),
  subject: z.string().trim().min(1, 'Ajoutez un objet.').max(200),
  blocks: blocksSchema,
});
const contentSchema = z.object({ subject: z.string().trim().max(200), blocks: blocksSchema });
const campaignPatchSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  subject: z.string().trim().max(200).optional(),
  blocks: blocksSchema.optional(),
  audiences: z.array(z.enum(AUDIENCE_KEYS)).max(AUDIENCE_KEYS.length).optional(),
  extraEmails: z.string().max(50_000).nullish(),
  excludedEmails: z.array(z.string().max(320)).max(5000).optional(),
});

// --- Modèles
campaignsRouter.get('/templates', asyncHandler(async (_req, res) => ok(res, await campaigns.listTemplates())));
campaignsRouter.get('/templates/:id', asyncHandler(async (req, res) => ok(res, await campaigns.getTemplate(param(req, 'id')))));
campaignsRouter.post(
  '/templates',
  validate({ body: templateSchema.partial().extend({ fromId: z.string().nullish(), name: z.string().trim().max(150).default('') }) }),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof templateSchema> & { fromId?: string | null };
    if (!body.fromId && (!body.subject || !body.blocks)) throw ApiError.badRequest('Un modèle a besoin d’un objet et d’un contenu.');
    ok(res, await campaigns.createTemplate({ ...body, name: body.name || 'Nouveau modèle' }, req.user!.id), 201);
  }),
);
campaignsRouter.patch('/templates/:id', validate({ body: templateSchema.partial() }), asyncHandler(async (req, res) => ok(res, await campaigns.updateTemplate(param(req, 'id'), req.body, req.user!.id))));
campaignsRouter.post('/templates/:id/restore', asyncHandler(async (req, res) => ok(res, await campaigns.restoreTemplate(param(req, 'id'), req.user!.id))));
campaignsRouter.delete(
  '/templates/:id',
  asyncHandler(async (req, res) => {
    await campaigns.deleteTemplate(param(req, 'id'));
    res.status(204).send();
  }),
);

// --- Aperçu et test d'un contenu (modèle ou campagne en cours de modification)
campaignsRouter.post('/preview', validate({ body: contentSchema }), asyncHandler(async (req, res) => ok(res, campaigns.preview(req.body))));
campaignsRouter.post('/test', validate({ body: contentSchema }), asyncHandler(async (req, res) => ok(res, await campaigns.sendTest(req.body, req.user!.id))));

// --- Images des e-mails : JPEG (lu par toutes les messageries, contrairement au WebP).
const TMP_DIR = path.join(os.tmpdir(), 'in-network-uploads');
fs.mkdirSync(TMP_DIR, { recursive: true });
const imageUpload = multer({
  storage: multer.diskStorage({ destination: TMP_DIR, filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}-${path.basename(file.originalname)}`) }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => (file.mimetype.startsWith('image/') ? cb(null, true) : cb(new Error('Seules les images sont acceptées.'))),
});
campaignsRouter.post(
  '/images',
  imageUpload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw ApiError.badRequest('Aucune image reçue.');
    const dir = path.join(UPLOADS_DIR, 'emails');
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${crypto.randomUUID()}.jpg`;
    try {
      await sharp(req.file.path, { failOn: 'none' })
        .rotate()
        .resize({ width: 1200, height: 2400, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 82, mozjpeg: true })
        .toFile(path.join(dir, filename));
    } finally {
      fs.rm(req.file.path, { force: true }, () => {});
    }
    // Adresse publique de l'API : l'image doit s'afficher dans la messagerie du destinataire.
    ok(res, { url: `${env.publicApiUrl.replace(/\/$/, '')}/uploads/emails/${filename}` }, 201);
  }),
);

// --- Campagnes
campaignsRouter.get('/', asyncHandler(async (_req, res) => ok(res, await campaigns.listCampaigns())));
campaignsRouter.post(
  '/',
  validate({ body: z.object({ templateId: z.string().nullish(), name: z.string().trim().max(150).nullish() }) }),
  asyncHandler(async (req, res) => ok(res, await campaigns.createCampaign(req.body, req.user!.id), 201)),
);
campaignsRouter.get('/:id', asyncHandler(async (req, res) => ok(res, await campaigns.getCampaign(param(req, 'id')))));
campaignsRouter.patch('/:id', validate({ body: campaignPatchSchema }), asyncHandler(async (req, res) => ok(res, await campaigns.updateCampaign(param(req, 'id'), req.body))));
campaignsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await campaigns.deleteCampaign(param(req, 'id'));
    res.status(204).send();
  }),
);
campaignsRouter.get('/:id/recipients', asyncHandler(async (req, res) => ok(res, await campaigns.campaignRecipients(param(req, 'id')))));
campaignsRouter.get('/:id/preview', asyncHandler(async (req, res) => ok(res, await campaigns.campaignPreview(param(req, 'id')))));
campaignsRouter.post('/:id/duplicate', asyncHandler(async (req, res) => ok(res, await campaigns.duplicateCampaign(param(req, 'id'), req.user!.id), 201)));
campaignsRouter.post('/:id/send', asyncHandler(async (req, res) => ok(res, await campaigns.startCampaign(param(req, 'id'), req.user!.id), 202)));
campaignsRouter.post('/:id/stop', asyncHandler(async (req, res) => ok(res, await campaigns.stopCampaign(param(req, 'id'), req.user!.id))));
campaignsRouter.post('/:id/resume', asyncHandler(async (req, res) => ok(res, await campaigns.resumeCampaign(param(req, 'id')))));

// --- Lien de désinscription (public, sans connexion) : /api/campaigns/unsubscribe
export const campaignsPublicRouter = Router();

const page = (title: string, text: string) => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} — IN NETWORK</title></head>
<body style="margin:0;background:#F6F0E6;font-family:Helvetica,Arial,sans-serif;color:#2B3352;">
<div style="max-width:520px;margin:64px auto;padding:32px;background:#fff;border-radius:18px;border:1px solid #E4DCCB;">
<p style="margin:0 0 8px;font-weight:bold;color:#001042;font-size:20px;">${title}</p>
<p style="margin:0 0 20px;line-height:1.6;">${text}</p>
<a href="${env.appUrl.replace(/\/$/, '')}" style="color:#D44835;font-weight:bold;">in-network.dz</a>
</div></body></html>`;

campaignsPublicRouter.get(
  '/unsubscribe',
  asyncHandler(async (req, res) => {
    const email = typeof req.query.e === 'string' ? req.query.e : '';
    const token = typeof req.query.t === 'string' ? req.query.t : '';
    const done = email && (await campaigns.unsubscribe(email, token));
    res
      .status(done ? 200 : 400)
      .type('html')
      .send(
        done
          ? page('Désinscription enregistrée', 'Vous ne recevrez plus nos e-mails d’information. Les messages liés à vos services (factures, échéances, accès) continuent de vous parvenir.')
          : page('Lien invalide', 'Ce lien de désinscription n’est pas valable. Répondez simplement à l’un de nos e-mails en écrivant « STOP ».'),
      );
  }),
);
