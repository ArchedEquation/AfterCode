FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_OUTPUT=standalone
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S aftercode && adduser -S aftercode -G aftercode
COPY --from=build /app/public ./public
COPY --from=build --chown=aftercode:aftercode /app/.next/standalone ./
COPY --from=build --chown=aftercode:aftercode /app/.next/static ./.next/static
USER aftercode
EXPOSE 3000
# BACKEND_URL is read at request time by the /api proxy route.
CMD ["node", "server.js"]
