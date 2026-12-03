FROM node:24-bookworm-slim
WORKDIR /srv/account-service
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
COPY sql ./sql
ENV NODE_ENV=production PORT=8787 HOST=0.0.0.0
EXPOSE 8787
CMD ["node", "src/server.mjs"]
