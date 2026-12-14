# The gateway in its own container: the port of the api in front of the containers of the services (npm run dockers,
# npm run dockers:allremote, Kubernetes). Built from src/; without containers the same process is node gateway clusters.
# The mode is the one of the containers behind it: clusters by default, node gateway allremote for one container for
# each service.
# No process of the container runs as root: the dependencies are installed by the user node, and the service runs as it
# (uid 1000); its code and its dependencies belong to root, so the service can not change them.
#
# docker build -f gateway/gateway.Dockerfile -t small/gateway .

# the dependencies of production, installed by the user node in its own folder (it exists in the image, and is its own
# with every builder)
FROM node:24-alpine AS dependencies
USER node
WORKDIR /home/node
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev

# the service: the code and the dependencies, run by the user node
FROM node:24-alpine
WORKDIR /app
COPY --from=dependencies /home/node/node_modules ./node_modules
COPY . .
USER 1000:1000
CMD ["node", "gateway", "clusters"]
