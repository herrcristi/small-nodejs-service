/**
 * Services Config
 *
 * the services run in one process or in several: the modes (npm run alllocal, allremote, clusters) are in
 * config.services.<mode>.js; each service has its own config (<service>/<service>.config.js): its init, the services
 * notified of its changes, the objects of the others that it references, how it is called, its setup and its routes
 */
const RestCommsUtils = require('../core/utils/rest-communications.utils.js');
const DatabaseManagerUtils = require('../core/utils/database-manager.utils.js');

const ConfigSettings = require('./config.settings.js');
const AllLocal = require('./config.services.alllocal.js');
const AllRemote = require('./config.services.allremote.js');
const Clusters = require('./config.services.clusters.js');
const CacheConfig = require('./cache/cache.config.js');
const ResyncConfig = require('./resync/resync.config.js');

const UsersAuthMiddleware = require('./users-auth/users-auth.middleware.js');
const Service2ServiceAuthMiddleware = require('./users-auth/service2service-auth.middleware.js');

const Constants = {
  /**
   * the ways to run the services: the processes of each one
   */
  Modes: {
    alllocal: AllLocal.Processes,
    allremote: AllRemote.Processes,
    clusters: Clusters.Processes,
  },

  /**
   * the mode when none is given (npm start, the tests)
   */
  DefaultMode: 'alllocal',

  /**
   * the setup of a process of several: how many times it is tried, the pause between two (1 minute in all)
   */
  SetupAttempts: 30,
  SetupRetryDelay: 2000,
};

const Private = {
  /**
   * the services of this process (init)
   */
  Services: [],

  /**
   * the setup of a service, tried again after a pause when it fails, up to the number of attempts
   * 3 attempts: failed, a pause, failed, a pause, done; or failed 3 times: the error of the last one is thrown
   */
  setupService: async (service, attempts) => {
    for (let attempt = 1; attempt < attempts; attempt++) {
      try {
        return await service.setup();
      } catch (e) {
        const seconds = Constants.SetupRetryDelay / 1000;
        console.log(
          `\nThe setup of ${service.ServiceName} failed (${attempt}/${attempts}): ${e.message}. Again in ${seconds} s`
        );
        await new Promise((resolve) => setTimeout(resolve, Constants.SetupRetryDelay));
      }
    }

    // the last attempt: its error is thrown
    return await service.setup();
  },
};

const Public = {
  /**
   * the processes of a mode, each one with its address; undefined for an unknown mode
   * one process: on the port of the api (SMALL_API_PORT); several: each one on its host
   * (ConfigSettings.getProcessesHost: localhost, or its name for the containers) and its port, from the first port
   * of the processes (ConfigSettings.getProcessesPort), one after the other; the gateway is then on the port of the api
   * example: the mode 'clusters'
   *   returns [
   *     { name: 'accounts', services: [...], host: 'localhost', port: 8180 },
   *     { name: 'events', services: [...], host: 'localhost', port: 8181 },
   *     ...
   *   ]
   */
  getProcesses: (mode) => {
    const processes = Constants.Modes[mode];
    if (!processes) {
      return undefined;
    }

    // one process: localhost:8080
    if (processes.length === 1) {
      return [{ ...processes[0], host: 'localhost', port: Number(process.env.SMALL_API_PORT) }];
    }

    // several: localhost:8180, localhost:8181, ... (or accounts:8180, events:8181, ... in containers)
    const firstPort = ConfigSettings.getProcessesPort();
    return processes.map((serviceProcess, index) => ({
      ...serviceProcess,
      host: ConfigSettings.getProcessesHost(serviceProcess.name),
      port: firstPort + index,
    }));
  },

  /**
   * init the services of a process of a mode: the one with this name, or the first one ('all' of alllocal)
   * the setup of the services runs later (setup): it may call the services of the other processes
   */
  init: async (mode = Constants.DefaultMode, processName = undefined) => {
    const processes = Public.getProcesses(mode) || [];
    const current = processName
      ? processes.find((serviceProcess) => serviceProcess.name === processName)
      : processes[0];
    if (!current) {
      throw new Error(`No process ${processName} in the mode ${mode}`);
    }

    const names = current.services.map((service) => service.ServiceName);
    console.log(`\nInit the services of the process ${current.name} (${mode}): ${names.join(', ')}`);
    Private.Services = current.services;

    // the limits of the database (before the first connection): the connections, the wait for one, the time of a call
    const databaseLimits = ConfigSettings.getDatabaseLimits();
    DatabaseManagerUtils.init(databaseLimits);

    // init the services: their databases, then the services
    for (const service of current.services) {
      await service.init();
    }

    // the cache of this process: the last read sessions (users-auth) and users (users), when it runs them
    await CacheConfig.init(names);

    // the services notified of their changes (a service raises its notifications in its own process)
    for (const service of current.services) {
      await service.initNotifications();
    }

    // the calls between the services: the ones of this process are called directly, and each one has its REST address
    // (the address of the process that runs it)
    const config = {
      issuer: 'SmallApp-Service2Service',
      s2sPass: process.env.SMALL_API_S2SPASS,
      origin: process.env.SMALL_API_URL, // the Origin of the calls between services (allowed by the CORS check)
      local: {},
      rest: {},
    };
    for (const serviceProcess of processes) {
      for (const service of serviceProcess.services) {
        // what the service adds: setupLocal { classes: ClassesService, ... },
        // setupRemote { classes: { path: '/api/v1/classes' }, ... }
        const setupLocal = {};
        const setupRemote = {};
        service.initComms(setupLocal, setupRemote);

        // called directly when it runs in this process
        if (serviceProcess.name === current.name) {
          Object.assign(config.local, setupLocal);
        }

        // over REST at the address of its process:
        // { classes: { protocol: 'http', host: 'localhost', port: 8182, path: '/api/v1/classes' } }
        for (const [name, remote] of Object.entries(setupRemote)) {
          config.rest[name] = {
            protocol: 'http',
            host: serviceProcess.host,
            port: serviceProcess.port,
            path: remote.path,
          };
        }
      }
    }

    await RestCommsUtils.init(config);

    // the references of all the services, for the resync service: they are always the same, so no service is asked
    // { students: [{ fieldName: 'classes[]', service: ClassesRest, projection }, ...], ... }
    const references = {};
    const allServices = processes.flatMap((serviceProcess) => serviceProcess.services);
    for (const service of allServices) {
      references[service.ServiceName] = service.getReferences();
    }

    ResyncConfig.initReferences(references);
  },

  /**
   * the setup of the services of this process, in their order (it calls other services: the portal school, then the
   * first portal admin)
   * attempts: with several processes the others may not answer yet (they start at the same time, in any order: the
   *   processes, the containers, the pods), so a setup that fails is tried again after a pause (SetupRetryDelay), up
   *   to this number of times; then the error is thrown (the start fails)
   */
  setup: async (attempts = 1) => {
    for (const service of Private.Services) {
      await Private.setupService(service, attempts);
    }
  },

  /**
   * get routes: the ones of the services of this process
   */
  getRoutes: () => {
    return Private.Services.flatMap((service) => service.getRoutes());
  },

  /**
   * get middlewares
   */
  getMiddlewares: () => {
    return [];
  },

  /**
   * get users auth middlewares
   */
  getUsersAuthMiddlewares: () => {
    return [Service2ServiceAuthMiddleware, UsersAuthMiddleware]; // in this order
  },
};

module.exports = { ...Public, Constants };
