FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS build
WORKDIR /repo
RUN --mount=type=secret,id=build_ca if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; npm install -g pnpm@10.34.11
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
RUN --mount=type=secret,id=build_ca if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; pnpm --filter @fo/api... install --frozen-lockfile
COPY packages/shared/tsconfig.json packages/shared/
COPY packages/shared/src packages/shared/src
COPY apps/api/tsconfig.json apps/api/
COPY apps/api/prisma apps/api/prisma
COPY apps/api/src apps/api/src
RUN --mount=type=secret,id=build_ca if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; pnpm --filter @fo/shared build && pnpm --filter @fo/api db:generate && pnpm --filter @fo/api build

FROM build AS migrate
WORKDIR /repo/apps/api
RUN chmod -R a+rX prisma && chmod a+r package.json
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM build AS bundle
RUN --mount=type=secret,id=build_ca if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; pnpm --filter @fo/api deploy --legacy --offline --prod /app && \
    cp -r node_modules/.pnpm/@prisma+client@*/node_modules/.prisma /app/node_modules/ && \
    rm -rf /app/src /app/prisma /app/tsconfig.json

FROM base AS runtime
WORKDIR /app
COPY --from=bundle --chown=node:node /app .
RUN mkdir -p /data/documents && chown -R node:node /data && chmod 700 /data /data/documents
ENV NODE_ENV=production DATA_DIR=/data
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
