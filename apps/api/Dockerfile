# syntax=docker/dockerfile:1

FROM node:24-alpine AS prisma-builder

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/database/package.json ./packages/database/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/validation/package.json ./packages/validation/package.json

RUN npm ci --workspace=@dispatchiq/database --include-workspace-root

COPY packages/database/prisma ./packages/database/prisma
COPY packages/database/prisma.config.ts ./packages/database/prisma.config.ts

RUN DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" npm run prisma:generate --workspace=@dispatchiq/database

FROM node:24-alpine AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/database/package.json ./packages/database/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/validation/package.json ./packages/validation/package.json

RUN npm ci --omit=dev --workspace=@dispatchiq/api --workspace=@dispatchiq/database --workspace=@dispatchiq/shared --include-workspace-root \
  && rm -rf node_modules/prisma node_modules/effect node_modules/@prisma/config node_modules/@prisma/engines node_modules/@prisma/studio-core node_modules/@prisma/dev

FROM node:24-alpine AS runtime

ENV NODE_ENV=production
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY packages/shared ./packages/shared
COPY packages/validation ./packages/validation
COPY packages/database ./packages/database
COPY --from=prisma-builder /app/packages/database/generated ./packages/database/generated
COPY apps/api ./apps/api

RUN chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/api/src/server.js"]
