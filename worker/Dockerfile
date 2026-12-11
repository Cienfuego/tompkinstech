FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache tzdata
ENV TZ=America/New_York
COPY package*.json ./
RUN npm install --omit=dev
COPY src ./src
CMD ["node", "src/index.js"]
