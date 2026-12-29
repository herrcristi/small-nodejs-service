/**
 * Users auth config: the setup of the users-auth service in the process that runs it (see config.services.js)
 */
const UsersAuthConstants = require('./users-auth.constants.js');
const UsersAuthService = require('./users-auth.service.js');
const UsersAuthReferencesService = require('./users-auth.references.service.js');
const UsersAuthSetupService = require('./users-auth.setup.service.js');
const UsersAuthSessionsDatabase = require('./users-auth.sessions.database.js');
const UsersAuthRouter = require('./users-auth.router.js');

const Public = {
  /**
   * the name of the service: 'users-auth'
   */
  ServiceName: UsersAuthConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/users-auth' (the gateway sends the requests of this path to its process)
   */
  ApiPath: UsersAuthConstants.ApiPath,

  /**
   * init the service: its database (the sessions), then the service (it starts its provider: the local provider opens
   * the database of the local logins)
   */
  init: async () => {
    await UsersAuthSessionsDatabase.init();
    await UsersAuthService.init();
  },

  /**
   * the services notified of the changes of the accounts: none (no service keeps referenced accounts)
   */
  initNotifications: async () => {},

  /**
   * the references to the objects of the other services: none
   */
  getReferences: () => [],

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'users-auth': UsersAuthService }, setupRemote: { 'users-auth': { path: '/api/v1/users-auth' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'users-auth' -> the users-auth service, or '/api/v1/users-auth'
    setupLocal[UsersAuthConstants.ServiceName] = UsersAuthService;
    setupRemote[UsersAuthConstants.ServiceName] = { path: UsersAuthConstants.ApiPath };

    // the internal calls (only between services): 'users-auth-internal' -> '/api/internal_v1/users-auth'
    // the notifications and the resync are in UsersAuthReferencesService
    setupLocal[UsersAuthConstants.ServiceNameInternal] = { ...UsersAuthService, ...UsersAuthReferencesService };
    setupRemote[UsersAuthConstants.ServiceNameInternal] = { path: UsersAuthConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: the first portal admin is invited, when it is configured and the portal
   * has none (it needs the portal school: the setup of the schools runs before)
   */
  setup: async () => {
    await UsersAuthSetupService.init();
  },

  /**
   * the routes of the service
   */
  getRoutes: () => [UsersAuthRouter],
};

module.exports = { ...Public };
