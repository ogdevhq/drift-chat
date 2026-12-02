# Build the frontend in server mode, then run the live server that also serves it.
FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN VITE_TRANSPORT=server npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY server ./server
COPY src/protocol.ts ./src/protocol.ts
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --retries=20 CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "server/index.ts"]
