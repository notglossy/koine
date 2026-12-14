# App image: builds shared + web + server, ships the web bundle alongside.
FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/demo/package.json apps/demo/
COPY apps/artifact-svc/package.json apps/artifact-svc/
COPY apps/sandbox-runner/package.json apps/sandbox-runner/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @koine/shared build \
 && pnpm --filter @koine/web build \
 && pnpm --filter @koine/server build \
 && pnpm --filter @koine/server deploy --prod --legacy /app/deployed

FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/deployed ./
COPY --from=build /app/apps/server/dist ./dist
COPY --from=build /app/apps/web/dist ./web
EXPOSE 3000
CMD ["node", "dist/index.js"]
