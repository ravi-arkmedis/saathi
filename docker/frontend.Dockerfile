# Multi-stage static frontend build for @saathi/web and @saathi/sign served via Caddy (SPEC 19.2)
FROM node:22-alpine AS build
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/ui ./packages/ui
COPY packages/i18n ./packages/i18n
COPY apps/web ./apps/web
COPY apps/sign ./apps/sign
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @saathi/web... build
RUN pnpm --filter @saathi/sign... build

FROM caddy:2-alpine AS runtime
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv/web
COPY --from=build /app/apps/sign/dist /srv/sign
EXPOSE 80 443
