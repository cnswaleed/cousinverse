FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production TZ=Asia/Karachi
RUN apt-get update && apt-get install -y --no-install-recommends tzdata && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
