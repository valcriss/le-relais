import {
  type ContactInput,
  type FolderContactRequest,
  type FolderCreateRequest,
  type FolderMoveRequest,
  type FolderUpdateRequest,
  type ProcedureInput,
  type RootGrantsRequest,
  type TrustedUserCreateRequest,
  TEMPLATES,
  contactSchema,
  documentRenameSchema,
  folderContactSchema,
  folderCreateSchema,
  folderMoveSchema,
  folderUpdateSchema,
  procedureCreateSchema,
  procedureUpdateSchema,
  rootGrantsSchema,
  trustedUserCreateSchema,
} from '@relais/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError, validation } from '../../../shared/errors.js';
import {
  type GuardDeps,
  authOf,
  originGuard,
  requireRecentAuth,
  requireSession,
} from '../../identity/presentation/guards.js';
import { OWNER } from '../application/access.service.js';
import type { ContactService } from '../application/contact.service.js';
import type { DocumentService } from '../application/document.service.js';
import type { Actor, FolderService } from '../application/folder.service.js';
import type { GrantService } from '../application/grant.service.js';
import type { ProcedureService } from '../application/procedure.service.js';

export interface FolderDeps extends GuardDeps {
  folders: FolderService;
  grants: GrantService;
  contacts: ContactService;
  procedures: ProcedureService;
  documents: DocumentService;
}

const idParam = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;
const idsParam = {
  type: 'object',
  required: ['id', 'contactId'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 64 },
    contactId: { type: 'string', minLength: 1, maxLength: 64 },
  },
} as const;

type IdParams = { Params: { id: string } };

const actorOf = (req: FastifyRequest): Actor => ({
  ownerId: authOf(req).ownerId,
  correlationId: req.id,
});

/** Nom de fichier encodé pour l'en-tête Content-Disposition (RFC 5987), sans caractère de contrôle. */
const dispositionName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

/**
 * Routes d'administration des dossiers. Toutes exigent une session administrateur complète (refus par
 * défaut) ; les mutations exigent le jeton CSRF, les plus sensibles une réauthentification récente.
 * Les lectures passent par la politique d'accès (`Subject`), prête pour les personnes de confiance (lot 5).
 */
export function registerFolderRoutes(app: FastifyInstance, d: FolderDeps): void {
  const origin = originGuard(d);
  const asFull = requireSession(d, ['full']);
  const recent = requireRecentAuth(d);
  const write = [origin, asFull];
  const sensitive = [origin, asFull, recent];

  // Dépôt de fichier : flux binaire non mis en mémoire, limité en taille par le magasin chiffré.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
    done(null, payload);
  });

  // --- Dossiers ---
  app.get<{ Querystring: { search?: string; limit?: string; offset?: string } }>(
    '/api/v1/folders',
    {
      preHandler: asFull,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            search: { type: 'string', maxLength: 100 },
            // Chaîne de requête : texte numérique (pas de coercition de types globale).
            limit: { type: 'string', pattern: '^[1-9][0-9]{0,2}$' },
            offset: { type: 'string', pattern: '^[0-9]{1,6}$' },
          },
        },
      },
    },
    async (req) => {
      const { search, limit, offset } = req.query;
      return {
        folders: await d.folders.list(OWNER, {
          ...(search !== undefined ? { search } : {}),
          ...(limit !== undefined ? { limit: Number(limit) } : {}),
          ...(offset !== undefined ? { offset: Number(offset) } : {}),
        }),
      };
    },
  );

  app.get('/api/v1/templates', { preHandler: asFull }, async () => ({ templates: TEMPLATES }));

  app.post<{ Body: FolderCreateRequest }>(
    '/api/v1/folders',
    { schema: { body: folderCreateSchema }, preHandler: write },
    async (req, reply) => reply.code(201).send(await d.folders.create(req.body, actorOf(req))),
  );

  app.get<IdParams>(
    '/api/v1/folders/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => d.folders.get(OWNER, req.params.id),
  );

  app.patch<IdParams & { Body: FolderUpdateRequest }>(
    '/api/v1/folders/:id',
    { schema: { params: idParam, body: folderUpdateSchema }, preHandler: write },
    async (req) => d.folders.update(req.params.id, req.body, actorOf(req)),
  );

  app.delete<IdParams>(
    '/api/v1/folders/:id',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req, reply) => {
      await d.folders.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  app.post<IdParams & { Body: FolderMoveRequest }>(
    '/api/v1/folders/:id/move-preview',
    { schema: { params: idParam, body: folderMoveSchema }, preHandler: write },
    async (req) => d.folders.movePreview(req.params.id, req.body.parentId),
  );

  app.post<IdParams & { Body: FolderMoveRequest }>(
    '/api/v1/folders/:id/move',
    { schema: { params: idParam, body: folderMoveSchema }, preHandler: write },
    async (req) => {
      // Confirmer une perte de droits est une action sensible : réauthentification récente exigée.
      if (req.body.confirmLosses) await recent(req);
      return d.folders.move(req.params.id, req.body, actorOf(req));
    },
  );

  // --- ACL de racine et personnes de confiance ---
  app.get('/api/v1/trusted-users', { preHandler: asFull }, async () => ({
    trustedUsers: await d.grants.listTrusted(),
  }));

  app.post<{ Body: TrustedUserCreateRequest }>(
    '/api/v1/trusted-users',
    { schema: { body: trustedUserCreateSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.grants.createTrusted(req.body, actorOf(req))),
  );

  app.delete<IdParams>(
    '/api/v1/trusted-users/:id',
    { schema: { params: idParam }, preHandler: sensitive },
    async (req, reply) => {
      await d.grants.removeTrusted(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  app.get<IdParams>(
    '/api/v1/roots/:id/grants',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => d.grants.grantsOf(req.params.id),
  );

  app.put<IdParams & { Body: RootGrantsRequest }>(
    '/api/v1/roots/:id/grants',
    { schema: { params: idParam, body: rootGrantsSchema }, preHandler: sensitive },
    async (req) => d.grants.setGrants(req.params.id, req.body.trustedUserIds, actorOf(req)),
  );

  app.get<IdParams>(
    '/api/v1/admin/preview/:id',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ folders: await d.grants.previewFor(req.params.id) }),
  );

  // --- Contacts ---
  app.get('/api/v1/contacts', { preHandler: asFull }, async () => ({
    contacts: await d.contacts.list(),
  }));

  app.post<{ Body: ContactInput }>(
    '/api/v1/contacts',
    { schema: { body: contactSchema }, preHandler: write },
    async (req, reply) => reply.code(201).send(await d.contacts.create(req.body, actorOf(req))),
  );

  app.patch<IdParams & { Body: Partial<ContactInput> }>(
    '/api/v1/contacts/:id',
    {
      schema: { params: idParam, body: { ...contactSchema, required: [], minProperties: 1 } },
      preHandler: write,
    },
    async (req) => d.contacts.update(req.params.id, req.body, actorOf(req)),
  );

  app.delete<IdParams>(
    '/api/v1/contacts/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.contacts.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  app.get<IdParams>(
    '/api/v1/folders/:id/contacts',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ contacts: await d.contacts.forFolder(OWNER, req.params.id) }),
  );

  app.put<{ Params: { id: string; contactId: string }; Body: FolderContactRequest }>(
    '/api/v1/folders/:id/contacts/:contactId',
    { schema: { params: idsParam, body: folderContactSchema }, preHandler: write },
    async (req, reply) => {
      await d.contacts.link(req.params.id, req.params.contactId, req.body, actorOf(req));
      return reply.code(204).send();
    },
  );

  app.delete<{ Params: { id: string; contactId: string } }>(
    '/api/v1/folders/:id/contacts/:contactId',
    { schema: { params: idsParam }, preHandler: write },
    async (req, reply) => {
      await d.contacts.unlink(req.params.id, req.params.contactId, actorOf(req));
      return reply.code(204).send();
    },
  );

  // --- Procédures ---
  app.get<IdParams>(
    '/api/v1/folders/:id/procedures',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ procedures: await d.procedures.list(OWNER, req.params.id) }),
  );

  app.post<IdParams & { Body: ProcedureInput }>(
    '/api/v1/folders/:id/procedures',
    { schema: { params: idParam, body: procedureCreateSchema }, preHandler: write },
    async (req, reply) =>
      reply.code(201).send(await d.procedures.create(req.params.id, req.body, actorOf(req))),
  );

  app.patch<IdParams & { Body: Partial<ProcedureInput> }>(
    '/api/v1/procedures/:id',
    { schema: { params: idParam, body: procedureUpdateSchema }, preHandler: write },
    async (req) => d.procedures.update(req.params.id, req.body, actorOf(req)),
  );

  app.delete<IdParams>(
    '/api/v1/procedures/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.procedures.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  // --- Documents internes ---
  app.get<IdParams>(
    '/api/v1/folders/:id/documents',
    { schema: { params: idParam }, preHandler: asFull },
    async (req) => ({ documents: await d.documents.list(OWNER, req.params.id) }),
  );

  app.post<IdParams>(
    '/api/v1/folders/:id/documents',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      const length = Number(req.headers['content-length'] ?? '0');
      if (length > d.documents.maxUploadBytes) {
        throw new AppError(413, 'file_too_large', 'Fichier trop volumineux.');
      }
      const header = req.headers['x-file-name'];
      let name: string;
      try {
        name = decodeURIComponent(typeof header === 'string' ? header : '');
      } catch {
        throw validation('Nom de fichier invalide.');
      }
      const body = req.body as AsyncIterable<Buffer> | undefined;
      if (typeof body?.[Symbol.asyncIterator] !== 'function') {
        throw new AppError(415, 'unsupported_media_type', 'Contenu binaire attendu.');
      }
      return reply
        .code(201)
        .send(await d.documents.upload(req.params.id, name, body, actorOf(req)));
    },
  );

  app.patch<IdParams & { Body: { name: string } }>(
    '/api/v1/documents/:id',
    { schema: { params: idParam, body: documentRenameSchema }, preHandler: write },
    async (req) => d.documents.rename(req.params.id, req.body.name, actorOf(req)),
  );

  app.delete<IdParams>(
    '/api/v1/documents/:id',
    { schema: { params: idParam }, preHandler: write },
    async (req, reply) => {
      await d.documents.remove(req.params.id, actorOf(req));
      return reply.code(204).send();
    },
  );

  app.get<IdParams & { Querystring: { inline?: string } }>(
    '/api/v1/documents/:id/content',
    {
      schema: {
        params: idParam,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { inline: { type: 'string', enum: ['0', '1'] } },
        },
      },
      preHandler: asFull,
    },
    async (req, reply) => {
      const range = req.headers.range;
      const {
        doc,
        stream,
        range: part,
      } = await d.documents.open(
        OWNER,
        req.params.id,
        typeof range === 'string' ? range : undefined,
        actorOf(req),
      );
      const inline = req.query.inline === '1' && doc.previewable;
      const length = part ? part.end - part.start + 1 : doc.size;
      const type = !inline
        ? 'application/octet-stream'
        : doc.mimeType.startsWith('text/')
          ? `${doc.mimeType}; charset=utf-8`
          : doc.mimeType;
      reply
        .code(part ? 206 : 200)
        .header('content-type', type)
        .header(
          'content-disposition',
          `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${dispositionName(doc.name)}`,
        )
        .header('content-length', String(length))
        .header('accept-ranges', 'bytes')
        .header('cache-control', 'private, no-store')
        // Contenu non fiable : aucune ressource active ; encadrable uniquement par notre propre origine.
        .header(
          'content-security-policy',
          "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'",
        );
      if (part) reply.header('content-range', `bytes ${part.start}-${part.end}/${doc.size}`);
      return reply.send(stream);
    },
  );
}
