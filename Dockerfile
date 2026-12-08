# Deploy to Cloud Run. Generate a secret first and keep it in Secret Manager:
#   openssl rand -hex 32 | gcloud secrets create ops-mcp-token --data-file=-
#   gcloud run deploy ops-mcp --source . --region us-central1 \
#     --allow-unauthenticated --set-secrets MCP_AUTH_TOKEN=ops-mcp-token:latest
#
# --allow-unauthenticated only lets the request reach the app. The app itself rejects any call without
# "Authorization: Bearer <MCP_AUTH_TOKEN>", and refuses to start in production without that variable.
#
# Then register the URL it prints (with /mcp on the end) on platform.armoriq.ai
# as an MCP named "ops-mcp", with bearer authentication set to the same secret.
FROM node:22-slim

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# Cloud Run provides PORT. src/index.ts reads it.
ENV NODE_ENV=production
EXPOSE 8788
CMD ["npx", "tsx", "src/index.ts"]
