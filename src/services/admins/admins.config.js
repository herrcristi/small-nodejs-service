/**
 * Admins config: the setup of the admins service in the process that runs it (see config.services.js)
 */
const AdminsConstants = require('./admins.constants.js');
const AdminsService = require('./admins.service.js');
const AdminsDatabase = require('./admins.database.js');
const AdminsRouter = require('./admins.router.js');
const AdminsRest = require('../rest/admins.rest.js');
const CacheService = require('../cache/cache.service.js');

const Public = {
  /**
   * the name of the service: 'admins'
   */
  ServiceName: AdminsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/admins' (the gateway sends the requests of this path to its process)
   */
  ApiPath: AdminsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await AdminsDatabase.init();
    await AdminsService.init();
  },

  /**
   * the services notified of the changes of the admins: only the cache (no service keeps referenced admins)
   */
  initNotifications: async () => {
    // the cache of the process: the versions of the changed admins
    const cacheProjection = CacheService.Constants.NotificationProjection;
    await AdminsRest.subscribe({ callback: CacheService.notification, projection: cacheProjection });
  },

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'admins': AdminsService }, setupRemote: { 'admins': { path: '/api/v1/admins' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'admins' -> AdminsService or '/api/v1/admins'
    setupLocal[AdminsConstants.ServiceName] = AdminsService;
    setupRemote[AdminsConstants.ServiceName] = { path: AdminsConstants.ApiPath };

    // the internal calls (only between services): 'admins-internal' -> '/api/internal_v1/admins'
    setupLocal[AdminsConstants.ServiceNameInternal] = AdminsService;
    setupRemote[AdminsConstants.ServiceNameInternal] = { path: AdminsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [AdminsRouter],
};

module.exports = { ...Public };
