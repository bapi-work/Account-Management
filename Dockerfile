FROM node:22-alpine
# poppler: PDF text + rasterising. tesseract: OCR for scanned PDFs.
RUN apk upgrade --no-cache && apk add --no-cache poppler-utils tesseract-ocr tesseract-ocr-data-eng
WORKDIR /app
COPY package.json package-lock.json ./
# npm is only needed to install; leaving it out removes its own vulnerable dependencies.
RUN npm ci --omit=dev && rm -rf /root/.npm /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn* /usr/local/bin/yarn*
COPY server ./server
COPY public ./public
COPY test ./test
COPY samples ./samples
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
