/**
 * Cache config: the setup of the cache of a process (see config.services.js)
 *
 * each process has its own cache, for the sessions when it runs users-auth and for the users when it runs users: it is not
 * one of the services of a mode, nobody calls it from another process
 */
const CacheService = require('./cache.service.js');
const CacheDatabase = require('./cache.database.js');

const Public = {
  /**
   * init the cache of this process: its database (the change stream), then the service
   * serviceNames: the services of this process, e.g. ['schools', 'users-auth', 'users']
   */
  init: async (serviceNames) => {
    await CacheDatabase.init();
    await CacheService.init(serviceNames);
  },
};

module.exports = { ...Public };
