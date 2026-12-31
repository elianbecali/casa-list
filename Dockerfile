FROM node:20-alpine

# Dependências de compilação para módulos nativos (better-sqlite3) + curl para healthcheck do Coolify
RUN apk add --no-cache python3 make g++ curl

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY server.js ./
COPY public ./public

# Garante a existência do diretório para o Persistent Volume do Coolify
RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["node", "server.js"]
