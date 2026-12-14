# The cluster classes-locations in its own container: classes, locations, in one process (npm run dockers:
# tools/dockers/docker-compose.clusters.yaml; Kubernetes: tools/kubernetes/clusters; the clusters are in
# src/services/config.services.clusters.js). Built from src/, the code that all the services share; without containers
# the same process is node index.js clusters classes-locations.
# No process of the container runs as root: the dependencies are installed by the user node, and the service runs as it
# (uid 1000); its code and its dependencies belong to root, so the service can not change them.
#
# from src/:
# docker build -f ../tools/dockers/clusters/classes-locations.Dockerfile -t small-clusters/classes-locations .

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
CMD ["node", "index.js", "clusters", "classes-locations"]
