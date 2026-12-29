/**
 * Resync config: the setup of the resync service in the process that runs it (see config.services.js)
 */
const ResyncConstants = require('./resync.constants.js');
const ResyncService = require('./resync.service.js');
const ResyncReferencesService = require('./resync.references.service.js');
const ResyncTargetsService = require('./resync.targets.service.js');
const ResyncDatabase = require('./resync.database.js');
const ResyncRouter = require('./resync.router.js');

const Public = {
  /**
   * the name of the service: 'resync'
   */
  ServiceName: ResyncConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/resync' (the gateway sends the requests of this path to its process)
   */
  ApiPath: ResyncConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await ResyncDatabase.init();
    await ResyncService.init();
  },

  /**
   * the references of all the services, by service (see config.services.js): the services that have references are
   * called by the resync service
   */
  initReferences: (references) => {
    ResyncTargetsService.init(references);
  },

  /**
   * the services notified of its changes: none
   */
  initNotifications: async () => {},

  /**
   * the references to the objects of the other services: none
   */
  getReferences: () => [],

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'resync': ResyncService }, setupRemote: { 'resync': { path: '/api/v1/resync' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'resync' -> ResyncService or '/api/v1/resync'
    setupLocal[ResyncConstants.ServiceName] = ResyncService;
    setupRemote[ResyncConstants.ServiceName] = { path: ResyncConstants.ApiPath };

    // the internal calls (only between services): 'resync-internal' -> '/api/internal_v1/resync'
    // the notifications are in ResyncReferencesService
    setupLocal[ResyncConstants.ServiceNameInternal] = { ...ResyncService, ...ResyncReferencesService };
    setupRemote[ResyncConstants.ServiceNameInternal] = { path: ResyncConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [ResyncRouter],
};

module.exports = { ...Public };
