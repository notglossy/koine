FROM node:24-alpine AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/demo/package.json apps/demo/
COPY apps/artifact-svc/package.json apps/artifact-svc/
COPY apps/sandbox-runner/package.json apps/sandbox-runner/
COPY apps/web/package.json apps/web/
COPY apps/sandbox-runner/package.json apps/sandbox-runner/
RUN pnpm install --frozen-lockfile
COPY apps/sandbox-runner ./apps/sandbox-runner
RUN pnpm --filter @koine/sandbox-runner build

FROM node:24-alpine
# The Docker CLI is how the runner asks the host daemon for a container.
# The runner mounts /var/run/docker.sock; the app never does.
RUN apk add --no-cache docker-cli
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/sandbox-runner/dist ./dist
EXPOSE 8090
CMD ["node", "dist/index.js"]
