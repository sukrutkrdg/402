FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY seller.mjs ./
USER node
CMD ["node", "seller.mjs"]
