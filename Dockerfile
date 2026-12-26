# Runs on the building machine. All of it is JavaScript, except for better-sqlite3,
# which brings its binaries for every platform along.
FROM --platform=$BUILDPLATFORM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts && mkdir /data
# Any other native module would be the building machine's, and crash on any other kind.
RUN test -z "$(find node_modules -name '*.node' -not -path '*/better-sqlite3/*')"

# No RUN down here: that would need emulation to build for another platform.
FROM node:26-slim
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY server-icon.png ./
COPY dashboard ./dashboard
COPY --from=build --chown=1000:1000 /data /data
# Where to look for newer versions, on ghcr.io.
ARG PROXAL_IMAGE=proxalmc/proxal
ENV NODE_ENV=production PROXAL_DATA_DIR=/data PROXAL_IMAGE=$PROXAL_IMAGE
USER node
EXPOSE 25565
# The port inside the container is fixed. Which one it has outside is up to compose.yaml.
CMD ["node", "dist/src/index.js", "--port", "25565"]
