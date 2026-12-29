/**
 * Jobs config: the setup of the jobs service in the process that runs it (see config.services.js)
 */
const JobsConstants = require('./jobs.constants.js');
const JobsService = require('./jobs.service.js');
const JobsReferencesService = require('./jobs.references.service.js');
const JobsDatabase = require('./jobs.database.js');
const JobsRouter = require('./jobs.router.js');

const Public = {
  /**
   * the name of the service: 'jobs'
   */
  ServiceName: JobsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/jobs' (the gateway sends the requests of this path to its process)
   */
  ApiPath: JobsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await JobsDatabase.init();
    await JobsService.init();
  },

  /**
   * the services notified of the changes of the jobs: none (a job that changes raises no notification: no service keeps
   * referenced jobs, and its progress changes often)
   */
  initNotifications: async () => {},

  /**
   * the references to the objects of the other services: none
   */
  getReferences: () => [],

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'jobs': JobsService }, setupRemote: { 'jobs': { path: '/api/v1/jobs' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'jobs' -> JobsService or '/api/v1/jobs'
    setupLocal[JobsConstants.ServiceName] = JobsService;
    setupRemote[JobsConstants.ServiceName] = { path: JobsConstants.ApiPath };

    // the internal calls (only between services): 'jobs-internal' -> '/api/internal_v1/jobs'
    // the notifications are in JobsReferencesService
    setupLocal[JobsConstants.ServiceNameInternal] = { ...JobsService, ...JobsReferencesService };
    setupRemote[JobsConstants.ServiceNameInternal] = { path: JobsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [JobsRouter],
};

module.exports = { ...Public };
