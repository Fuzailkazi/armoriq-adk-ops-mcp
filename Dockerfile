# Deploy to Cloud Run:
#   gcloud run deploy ops-mcp --source . --region us-central1 --allow-unauthenticated
#
# Then register the URL it prints (with /mcp on the end) on platform.armoriq.ai
# as an MCP named "ops-mcp".
FROM node:22-slim

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# Cloud Run provides PORT. src/index.ts reads it.
ENV NODE_ENV=production
EXPOSE 8788
CMD ["npx", "tsx", "src/index.ts"]
