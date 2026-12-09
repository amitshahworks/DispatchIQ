# syntax=docker/dockerfile:1

FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/database/package.json ./packages/database/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/validation/package.json ./packages/validation/package.json

RUN npm ci --workspace=@dispatchiq/database --include-workspace-root

COPY packages/database ./packages/database

WORKDIR /app/packages/database

USER node

CMD ["npx", "prisma", "migrate", "deploy", "--config", "prisma.config.ts"]
