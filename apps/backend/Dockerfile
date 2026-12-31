# Build from the repository root: docker build -f apps/backend/Dockerfile .
# The default target is the production image; docker-compose.yml uses `dev`.

FROM node:24-alpine AS dependencies
WORKDIR /app
COPY tsconfig.base.json package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY apps/backend/package.json apps/backend/
RUN npm ci --workspace=backend --workspace=@syncrohws/shared-types --include-workspace-root=false

# ── Development: source is mounted, restarts on change ───────────────────────
FROM dependencies AS dev
RUN apk add --no-cache postgresql-client
COPY packages/shared-types packages/shared-types
RUN npm run build --workspace=@syncrohws/shared-types
WORKDIR /app/apps/backend
COPY apps/backend/tsconfig.json apps/backend/drizzle.config.ts apps/backend/entrypoint.sh ./
COPY apps/backend/src ./src
COPY apps/backend/drizzle ./drizzle
RUN chmod +x entrypoint.sh
EXPOSE 3033
ENTRYPOINT ["./entrypoint.sh"]

# ── Compile the backend and the portal ───────────────────────────────────────
FROM dev AS build
COPY apps/backend/tsconfig.build.json ./
RUN npx tsc -p tsconfig.build.json
RUN cd src/web && npm ci && npm run build && mkdir -p ../../dist/web && cp -r dist ../../dist/web/

# ── Production ───────────────────────────────────────────────────────────────
FROM node:24-alpine AS production
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY apps/backend/package.json apps/backend/
RUN npm ci --omit=dev --workspace=backend --workspace=@syncrohws/shared-types --include-workspace-root=false \
  && npm cache clean --force
COPY --from=build /app/packages/shared-types/dist packages/shared-types/dist
COPY --from=build /app/packages/shared-types/dist-cjs packages/shared-types/dist-cjs
COPY --from=build /app/apps/backend/dist apps/backend/dist
COPY apps/backend/drizzle apps/backend/drizzle
WORKDIR /app/apps/backend
USER node
EXPOSE 3033
CMD ["node", "dist/index.js"]
