FROM node:22-slim

WORKDIR /app

ENV TZ=America/Bogota

COPY package.json .npmrc ./
RUN npm install --legacy-peer-deps --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3000

CMD ["npm", "start"]
