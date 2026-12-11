FROM node:22-bookworm-slim

WORKDIR /app

# better-sqlite3 usually downloads a prebuilt binary; these tools are the fallback.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy workspace manifests first so Docker can cache the dependency layer.
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --workspace backend

COPY tsconfig.base.json ./tsconfig.base.json
COPY shared ./shared
COPY backend ./backend
COPY seats.json ./seats.json

ENV NODE_ENV=production
ENV PORT=3000
ENV DATABASE_PATH=/data/seathold.db
RUN mkdir -p /data

EXPOSE 3000
CMD ["npm", "--workspace", "backend", "run", "start"]
