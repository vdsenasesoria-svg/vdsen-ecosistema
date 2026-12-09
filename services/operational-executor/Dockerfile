FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY services/operational-executor ./services/operational-executor
COPY scripts/pilot ./scripts/pilot
COPY api ./api
COPY assets ./assets

ENV NODE_ENV=production \
    PORT=8080 \
    VDSEN_EXECUTOR_ENABLED=false \
    NUMERIC_APPLY_ENABLED=false \
    VDSEN_EXECUTOR_EMERGENCY_KILL=false

USER node

EXPOSE 8080

CMD ["node", "services/operational-executor/server.cjs"]
