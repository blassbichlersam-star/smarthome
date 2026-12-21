FROM node:22-alpine

RUN apk add --no-cache openssl tzdata bluez dbus

WORKDIR /app

COPY package.json bun.lock* package-lock.json* ./
RUN if [ -f package-lock.json ] && [ "$(uname -m)" = "x86_64" ]; then \
      npm ci --omit=dev --no-audit --no-fund; \
    else \
      rm -f package-lock.json && npm install --omit=dev --no-package-lock --no-audit --no-fund; \
    fi

COPY server ./server
COPY shared ./shared
COPY public ./public
COPY boards ./boards
COPY macropad-app ./macropad-app
COPY deploy ./deploy
COPY docs ./docs
COPY tsconfig.json install.sh metadata.json .env.example ./

RUN mkdir -p /data/tls && chown -R node:node /data && chmod -R a+rX,go-w /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    SMARTHOME_HOST=0.0.0.0 \
    PORT=3000 \
    SMARTHOME_PORT=3000 \
    SMARTHOME_HTTPS_PORT=3443 \
    SMARTHOME_DATA_DIR=/data \
    SMARTHOME_TLS_CERT=/data/tls/cert.pem \
    SMARTHOME_TLS_KEY=/data/tls/key.pem \
    TZ=Europe/Berlin

USER node

VOLUME ["/data"]
EXPOSE 3000 3443

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.SMARTHOME_PORT || process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "if [ ! -f \"$SMARTHOME_TLS_CERT\" ] || [ ! -f \"$SMARTHOME_TLS_KEY\" ]; then mkdir -p \"$(dirname \"$SMARTHOME_TLS_CERT\")\" && openssl req -x509 -newkey rsa:2048 -sha256 -days 825 -nodes -keyout \"$SMARTHOME_TLS_KEY\" -out \"$SMARTHOME_TLS_CERT\" -subj \"/CN=smarthome.local\" -addext \"subjectAltName=DNS:localhost,IP:127.0.0.1\" >/dev/null 2>&1 && chmod 600 \"$SMARTHOME_TLS_KEY\"; fi && exec ./node_modules/.bin/tsx server/index.ts"]
