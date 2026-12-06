# Image backend + worker (entrée différente via la commande). Contexte : racine du dépôt.
FROM node:22.23.5-alpine AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps/backend apps/backend
RUN pnpm --filter @relais/contracts run build \
 && pnpm --filter @relais/backend run build \
 && pnpm --filter @relais/backend deploy --prod --legacy /out

# Cible ponctuelle d'exploitation : migrations (nécessite la CLI Prisma, absente de l'image finale).
FROM build AS migrate
WORKDIR /repo/apps/backend
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

FROM node:22.23.5-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/backend/dist ./dist
COPY --from=build /repo/apps/backend/package.json ./
# Documents internes chiffrés : volume dédié, appartenant à l'utilisateur non privilégié.
# Sauvegardes chiffrées (.rlb) : volume dédié ; à copier HORS du serveur (aucune copie indépendante automatique).
RUN mkdir -p /var/lib/relais/files /var/lib/relais/backups \
 && chown node:node /var/lib/relais/files /var/lib/relais/backups
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "dist/server.js"]
