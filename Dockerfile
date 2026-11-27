FROM node:22-alpine
RUN apk add --no-cache tzdata wget
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package.json ./
COPY server.js ./
COPY lib ./lib
COPY public ./public
RUN chown -R node:node /app
USER node
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "server.js"]
