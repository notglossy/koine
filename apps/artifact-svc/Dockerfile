FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/demo/package.json apps/demo/
COPY apps/artifact-svc/package.json apps/artifact-svc/
COPY apps/sandbox-runner/package.json apps/sandbox-runner/
COPY apps/web/package.json apps/web/
COPY apps/artifact-svc/package.json apps/artifact-svc/
RUN pnpm install --frozen-lockfile
COPY apps/artifact-svc ./apps/artifact-svc
RUN pnpm --filter @koine/artifact-svc build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/artifact-svc/dist ./dist
EXPOSE 8081
CMD ["node", "dist/index.js"]
