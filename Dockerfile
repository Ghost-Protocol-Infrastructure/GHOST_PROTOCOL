# Minimal stdio MCP container for Glama protocol introspection & local Docker usage
FROM node:24-alpine

RUN adduser -D -h /home/mcp mcp && apk add --no-cache ca-certificates

WORKDIR /app

COPY package.json LICENSE ./
COPY scripts/mcp-server.js ./scripts/mcp-server.js

USER mcp

ENTRYPOINT ["node", "scripts/mcp-server.js"]
