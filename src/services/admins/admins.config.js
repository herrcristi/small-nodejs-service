/**
 * Admins config: the setup of the admins service in the process that runs it (see config.services.js)
 */
const AdminsConstants = require('./admins.constants.js');
const AdminsService = require('./admins.service.js');
const AdminsReferencesService = require('./admins.references.service.js');
const AdminsDatabase = require('./admins.database.js');
const AdminsRouter = require('./admins.router.js');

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
   * the services notified of the changes of the admins: none (no service keeps referenced admins)
   */
  initNotifications: async () => {},

  /**
   * the references: the objects of the other services that it keeps; the resync service compares them with these objects
   */
  getReferences: () => AdminsService.getReferences(),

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
    // the notifications and the resync are in AdminsReferencesService
    setupLocal[AdminsConstants.ServiceNameInternal] = { ...AdminsService, ...AdminsReferencesService };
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
