# syntax=docker/dockerfile:1.7

# ---- Stage 1: build-deps (generates Prisma client; includes Prisma CLI for migrator stage only) ----
FROM node:22-alpine AS build-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npx prisma generate

# ---- Stage 2: migrator (ONE-SHOT migration container ONLY — contains Prisma CLI) ----
FROM build-deps AS migrator
WORKDIR /app
COPY --chown=node:node scripts/apply-app-grants.js ./scripts/apply-app-grants.js
USER node
CMD ["sh", "-c", "npx prisma migrate deploy && node scripts/apply-app-grants.js"]

# ---- Stage 3: prod-deps (strictly production dependencies, NO devDependencies, NO Prisma CLI) ----
FROM node:22-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# Copy generated Prisma client artifacts from build-deps, then remove Prisma CLI if present.
COPY --from=build-deps /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build-deps /app/node_modules/@prisma/client ./node_modules/@prisma/client
RUN rm -rf ./node_modules/prisma ./node_modules/.bin/prisma

# ---- Stage 4: minimal non-root runtime image (no devDeps, no Prisma CLI) ----
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache postgresql18-client \
  && mkdir -p /app/private_uploads /app/backups \
  && chown -R node:node /app

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts

USER node
EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/api/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
