FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

EXPOSE 5173

CMD ["sh", "-c", "[ -d node_modules/vite ] || npm ci && npm run dev -- --host"]