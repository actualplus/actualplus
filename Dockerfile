FROM node:24-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    ACTUALPLUS_CACHE_DIR=/data \
    ACTUALPLUS_CONTAINER=1 \
    TZ=America/Sao_Paulo

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev \
 && npx playwright install --with-deps --only-shell chromium \
 && apt-get clean \
 && find /var/lib/apt/lists -type f -delete \
 && npm cache clean --force

COPY . .
# pluggy/extract.js grava extratos em /app/openfinance; o link leva para o volume.
RUN mkdir -p /data/openfinance \
 && chown -R node:node /data \
 && ln -s /data/openfinance /app/openfinance

USER node
VOLUME /data
EXPOSE 8765

# fetch resolve em qualquer status HTTP: sem o r.ok, o 503 do banco ilegível
# passaria como saudável.
HEALTHCHECK --interval=60s --timeout=5s --start-period=120s \
  CMD node -e "fetch('http://127.0.0.1:8765/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

ENTRYPOINT ["node", "sync.js"]
CMD ["--daemon"]
