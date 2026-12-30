/**
 * Users config: the setup of the users service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const UsersConstants = require('./users.constants.js');
const UsersService = require('./users.service.js');
const UsersReferencesService = require('./users.references.service.js');
const UsersDatabase = require('./users.database.js');
const UsersRouter = require('./users.router.js');
const UsersRest = require('../rest/users.rest.js');
const CacheService = require('../cache/cache.service.js');

const AdminsRest = require('../rest/admins.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const UsersAuthRest = require('../rest/users-auth.rest.js');

const Public = {
  /**
   * the name of the service: 'users'
   */
  ServiceName: UsersConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/users' (the gateway sends the requests of this path to its process)
   */
  ApiPath: UsersConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await UsersDatabase.init();
    await UsersService.init();
  },

  /**
   * the services that keep referenced users are notified of their changes: admins, students, professors, users-auth
   * (in the process of the users: their service raises the notifications)
   */
  initNotifications: async () => {
    // the cache of the process (it has the users): the versions of the changed users
    const cacheProjection = CacheService.Constants.NotificationProjection;
    await UsersRest.subscribe({ callback: CacheService.notification, projection: cacheProjection });

    // the fields they keep
    const projection = { ...BaseServiceUtils.Constants.DefaultProjection, email: 1, schools: 1 };
    for (const rest of [AdminsRest, StudentsRest, ProfessorsRest, UsersAuthRest]) {
      await UsersRest.subscribe({
        serviceName: rest.Constants.ServiceName,
        callback: rest.notification,
        projection: { ...projection },
      });
    }
  },

  /**
   * the references: the objects of the other services that it keeps; the resync service compares them with these objects
   */
  getReferences: () => UsersService.getReferences(),

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'users': UsersService }, setupRemote: { 'users': { path: '/api/v1/users' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'users' -> UsersService or '/api/v1/users'
    setupLocal[UsersConstants.ServiceName] = UsersService;
    setupRemote[UsersConstants.ServiceName] = { path: UsersConstants.ApiPath };

    // the internal calls (only between services): 'users-internal' -> '/api/internal_v1/users'
    // the notifications and the resync are in UsersReferencesService
    setupLocal[UsersConstants.ServiceNameInternal] = { ...UsersService, ...UsersReferencesService };
    setupRemote[UsersConstants.ServiceNameInternal] = { path: UsersConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [UsersRouter],
};

module.exports = { ...Public };
