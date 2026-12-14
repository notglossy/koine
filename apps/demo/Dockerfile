FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/demo/package.json apps/demo/
COPY apps/artifact-svc/package.json apps/artifact-svc/
COPY apps/sandbox-runner/package.json apps/sandbox-runner/
COPY apps/web/package.json apps/web/
COPY apps/demo/package.json apps/demo/
RUN pnpm install --frozen-lockfile
COPY apps/demo ./apps/demo
RUN pnpm --filter @koine/demo build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/demo/dist ./dist
EXPOSE 4100 4200
CMD ["node", "dist/index.js"]
