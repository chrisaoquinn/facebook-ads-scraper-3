# The Playwright version here must match the one in package.json.
FROM apify/actor-node-playwright-chrome:24-1.60.0-slim

COPY --chown=myuser:myuser package*.json ./
RUN npm install --omit=dev --omit=optional --no-audit --no-fund
COPY --chown=myuser:myuser . ./

# No CMD on purpose: the base image's own one runs `npm start`.
