# Relais /api/** et MCP de CarAI : zéro dépendance npm runtime, utilisateur non-root.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json server.mjs carai-mcp.mjs engines.bundle.mjs ./
COPY mcp-core ./mcp-core
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
