# Backend image (ADR-003: plain Docker, it runs on Render or on any host).
#
# Two stages: "build" has the dev tools (Nest CLI, TypeScript) and compiles
# to dist/; the final image only carries dist/ and the runtime dependencies,
# so it is smaller and has fewer packages that could have vulnerabilities.

# Node pinned to an exact version so builds are reproducible; bump it on
# purpose (Dependabot or by hand).
FROM node:24.24.0-slim AS build
WORKDIR /app
# Prisma's migration engine needs OpenSSL, which the slim image lacks.
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
# postinstall runs `prisma generate` (client in src/generated, compiled
# into dist/ by the build).
RUN npm ci
COPY . .
RUN npm run build \
  && npm prune --omit=dev

FROM node:24.24.0-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Migrations travel in the image and are applied on every start (below).
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./
# Never as root.
USER node
EXPOSE 3000
# Pending migrations first, then the app. Trade-off accepted for the test
# environment: running the Prisma CLI here means `prisma` is a runtime
# dependency, and it brings packages the app never loads (Prisma Studio,
# PGlite). Before production, move migrations to a separate pre-deploy step
# or image and put `prisma` back in devDependencies. If a migration fails the
# container exits and the previous version keeps serving. Doing it here
# instead of in a host-specific "pre-deploy" step keeps the image portable
# (Render's free plan has no pre-deploy step). Safe while there is a single
# instance: `migrate deploy` takes a lock and skips applied migrations.
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && exec node dist/main.js"]
