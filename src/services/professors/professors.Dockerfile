# The professors service in its own container (npm run dockers:allremote: tools/dockers/docker-compose.allremote.yaml;
# Kubernetes: tools/kubernetes/allremote). Built from src/, the code that all the services share; without containers
# the same process is node index.js allremote professors.
# No process of the container runs as root: the dependencies are installed by the user node, and the service runs as it
# (uid 1000); its code and its dependencies belong to root, so the service can not change them.
#
# docker build -f services/professors/professors.Dockerfile -t small-allremote/professors .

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
CMD ["node", "index.js", "allremote", "professors"]
