FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
# No dependencies: the watcher uses only Node's built-in fetch and http.
COPY package.json ./
COPY src ./src
RUN mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8789/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/index.js"]
