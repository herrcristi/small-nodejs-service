/**
 * Cache config: the setup of the cache service in the process that runs it (see config.services.js)
 */
const CacheConstants = require('./cache.constants.js');
const CacheService = require('./cache.service.js');
const CacheDatabase = require('./cache.database.js');
const CacheRouter = require('./cache.router.js');

const Public = {
  /**
   * the name of the service: 'cache'
   */
  ServiceName: CacheConstants.ServiceName,

  /**
   * the path of its public routes: none, only the services call it (the gateway sends it no request)
   */
  ApiPath: undefined,

  /**
   * init the service: its database (the change stream), then the service
   */
  init: async () => {
    await CacheDatabase.init();
    await CacheService.init();
  },

  /**
   * the services notified of its changes: none (the services whose objects are cached notify it, each in its own config)
   */
  initNotifications: async () => {},

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'cache-internal': CacheService }
   */
  initComms: (setupLocal, setupRemote) => {
    // the internal calls (only between services): 'cache-internal' -> '/api/internal_v1/cache'
    setupLocal[CacheConstants.ServiceNameInternal] = CacheService;
    setupRemote[CacheConstants.ServiceNameInternal] = { path: CacheConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [CacheRouter],
};

module.exports = { ...Public };
