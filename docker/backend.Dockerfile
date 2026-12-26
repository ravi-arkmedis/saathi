# Multi-stage production Dockerfile for @saathi/api and @saathi/worker (SPEC 19.2)
FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/worker ./apps/worker
RUN pnpm install --frozen-lockfile
RUN pnpm db:generate
RUN pnpm --filter @saathi/api... build
RUN pnpm --filter @saathi/worker... build

FROM node:22-alpine AS runtime-api
ENV NODE_ENV=production
ENV TZ=Asia/Kolkata
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/api ./apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "apps/api/dist/server.js"]

FROM node:22-alpine AS runtime-worker
ENV NODE_ENV=production
ENV TZ=Asia/Kolkata
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/worker ./apps/worker
USER node
CMD ["node", "-e", "import('./apps/worker/dist/index.js').then(m => m.startWorker())"]
