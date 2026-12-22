FROM node:24-bookworm-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev
COPY backend/index.js ./
COPY backend/src ./src
COPY --from=frontend-build /app/frontend/dist /app/frontend/dist
USER node
EXPOSE 5000
CMD ["node","index.js"]
