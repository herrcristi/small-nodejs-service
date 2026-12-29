const fs = require('fs');
const path = require('path');
const chai = require('chai');

const CacheConstants = require('../../../services/cache/cache.constants.js');
const ConfigServices = require('../../../services/config.services.js');
const ConfigSettings = require('../../../services/config.settings.js');

/**
 * the containers and the Kubernetes setup follow the modes: a container file for each process (tools/dockers/clusters for the
 * clusters, the folder of the service for allremote) and for the gateway, the same images and commands in the compose
 * setups (tools/dockers) and the Kubernetes setups (tools/kubernetes), the same ports; and no process runs as root
 */
describe('Config Containers', function () {
  const src = path.resolve(__dirname, '../../..');
  const tools = path.resolve(src, '../tools');
  const read = (file) => fs.readFileSync(file, 'utf8');

  // the container file of each process of a mode, its image, the command it runs
  const containers = {
    clusters: (name) => ({ file: `../tools/dockers/clusters/${name}.Dockerfile`, image: `small-clusters/${name}` }),
    allremote: (name) => ({ file: `services/${name}/${name}.Dockerfile`, image: `small-allremote/${name}` }),
  };

  /**
   * the steps of a container file by stage: [{ from, steps: ['USER node', 'RUN npm ci --omit=dev', ...] }]
   */
  const getStages = (text) => {
    const stages = [];
    const lines = text.split('\n');
    for (const line of lines) {
      if (line.startsWith('FROM ')) {
        stages.push({ from: line, steps: [] });
      } else if (/^[A-Z]+ /.test(line) && stages.length) {
        stages.at(-1).steps.push(line);
      }
    }
    return stages;
  };

  /**
   * the ports of the processes in Kubernetes: the first one of settings.env, then the next ones
   * 'clusters' -> { accounts: 8180, events: 8181, ... }
   */
  const getKubernetesPorts = (mode) => {
    const settings = read(path.join(tools, 'kubernetes/common/settings.env'));
    const firstPort = Number(/^SMALL_API_PROCESSES_PORT=(\d+)$/m.exec(settings)[1]);
    const processes = ConfigServices.Constants.Modes[mode];
    return Object.fromEntries(processes.map((serviceProcess, index) => [serviceProcess.name, firstPort + index]));
  };

  /**
   * a container file: never root (every RUN after USER node, the service run by the user 1000), the command of its
   * process
   */
  const checkContainerFile = (file, command) => {
    const stages = getStages(read(path.join(src, file)));
    chai.expect(stages.length, file).to.be.at.least(2);
    for (const stage of stages) {
      const firstUser = stage.steps.findIndex((step) => step.startsWith('USER '));
      const firstRun = stage.steps.findIndex((step) => step.startsWith('RUN '));
      if (firstRun >= 0) {
        chai.expect(firstUser, `${file}: RUN as root`).to.be.within(0, firstRun);
        chai.expect(stage.steps[firstUser], file).to.equal('USER node');
      }
    }
    const last = stages.at(-1).steps;
    chai
      .expect(
        last.filter((step) => step.startsWith('USER ')),
        file
      )
      .to.deep.equal(['USER 1000:1000']);
    chai.expect(last.at(-1), file).to.equal(`CMD ${JSON.stringify(command).replaceAll(',', ', ')}`);
  };

  /**
   * every process of the clusters and of allremote has its container file, which runs it, and the gateway too
   */
  it('should have a container file for each process, never root', async () => {
    for (const mode of ['clusters', 'allremote']) {
      for (const serviceProcess of ConfigServices.Constants.Modes[mode]) {
        const { file } = containers[mode](serviceProcess.name);
        checkContainerFile(file, ['node', 'index.js', mode, serviceProcess.name]);
      }
    }
    checkContainerFile('gateway/gateway.Dockerfile', ['node', 'gateway', 'clusters']);
  }).timeout(10000);

  /**
   * the compose setups: a container for each process (its file, its image) and the gateway, all as the user 1000 on a
   * file system they can not change
   */
  it('should compose a container for each process', async () => {
    for (const mode of ['clusters', 'allremote']) {
      const compose = read(path.join(tools, `dockers/docker-compose.${mode}.yaml`));
      for (const serviceProcess of ConfigServices.Constants.Modes[mode]) {
        const { file, image } = containers[mode](serviceProcess.name);
        const block = `  ${serviceProcess.name}:\n    <<: *process\n    image: ${image}\n    build:\n      context: ../../src\n      dockerfile: ${file}\n`;
        chai.expect(compose, `${mode}: ${serviceProcess.name}`).to.include(block);
      }
      chai.expect(compose, mode).to.include(`  gateway:\n    <<: *user\n    image: small/gateway\n`);
      chai.expect(compose, mode).to.include(`command: ['node', 'gateway', '${mode}']`);
      chai.expect(compose, mode).to.include(`x-user: &user\n  user: '1000:1000'\n  read_only: true\n`);
      chai
        .expect(compose.match(/^ {2}[a-z-]+:\n {4}<<: \*(process|user)$/gm), mode)
        .to.have.length(ConfigServices.Constants.Modes[mode].length + 1);
    }
  }).timeout(10000);

  /**
   * the Kubernetes setups: a Deployment and a Service for each process, named after it (the others reach it by this
   * name), its image, its port; the gateway with the command of the mode; all of them never root
   */
  it('should deploy each process in Kubernetes', async () => {
    for (const mode of ['clusters', 'allremote']) {
      const manifests = read(path.join(tools, `kubernetes/${mode}/processes.yaml`));
      const gateway = read(path.join(tools, `kubernetes/${mode}/gateway.yaml`));
      const ports = getKubernetesPorts(mode);

      // one Deployment and one Service for each process
      const documents = manifests.split('\n---\n');
      chai.expect(documents, mode).to.have.length(Object.keys(ports).length * 2);
      for (const [name, port] of Object.entries(ports)) {
        const deployment = documents.find((text) => text.includes(`kind: Deployment\nmetadata:\n  name: ${name}\n`));
        const service = documents.find((text) => text.includes(`kind: Service\nmetadata:\n  name: ${name}\n`));
        chai.expect(deployment, `${mode}: ${name}`).to.include(`image: ${containers[mode](name).image}:latest`);
        chai.expect(deployment, `${mode}: ${name}`).to.include(`containerPort: ${port}\n`);
        chai.expect(service, `${mode}: ${name}`).to.include(`port: ${port}\n`);
      }

      // the gateway
      chai.expect(gateway, mode).to.include(`image: small/gateway:latest`);
      chai.expect(gateway, mode).to.include(`command: ['node', 'gateway', '${mode}']`);

      // never root, a file system they can not change
      const deployments = documents.filter((doc) => doc.includes('kind: Deployment'));
      for (const text of [...deployments, gateway]) {
        chai.expect(text, mode).to.include('runAsNonRoot: true\n        runAsUser: 1000\n');
        chai
          .expect(text, mode)
          .to.include('allowPrivilegeEscalation: false\n            readOnlyRootFilesystem: true\n');
      }
    }
  }).timeout(10000);

  /**
   * the memory of the pods: what node may use has place for the cache of the process when it is full (the sessions, the
   * users), and for the process itself (about 100 MB)
   */
  it('should give each pod enough memory for its cache', async () => {
    for (const mode of ['clusters', 'allremote']) {
      const documents = read(path.join(tools, `kubernetes/${mode}/processes.yaml`)).split('\n---\n');
      for (const { name, services } of ConfigServices.Constants.Modes[mode]) {
        const deployment = documents.find((text) => text.includes(`kind: Deployment\nmetadata:\n  name: ${name}\n`));

        // the limit of the pod (512Mi or 1Gi), and what node uses of it: half of it, or the one of NODE_OPTIONS
        const [, value, unit] = /limits:\n +memory: (\d+)(Mi|Gi)/.exec(deployment);
        const limit = Number(value) * (unit === 'Gi' ? 1024 : 1);
        const heap = Number(/--max-old-space-size=(\d+)/.exec(deployment)?.[1] || limit / 2);
        chai.expect(heap, `${mode}: ${name}`).to.be.at.most(limit * 0.75); // node needs memory outside of it too

        // what the process caches: 64 MB for the sessions, 64 MB for the users
        const cached = services.filter((service) => CacheConstants.Collections[service.ServiceName]);
        const cacheSize = cached.length * ConfigSettings.CacheSize;
        chai.expect(heap, `${mode}: ${name}`).to.be.at.least(cacheSize + 100);
      }
    }
  }).timeout(10000);
});
