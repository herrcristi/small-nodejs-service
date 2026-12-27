/**
 * Students config: the setup of the students service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');
const StudentsDatabase = require('./students.database.js');
const StudentsRouter = require('./students.router.js');
const StudentsRest = require('../rest/students.rest.js');
const CacheService = require('../cache/cache.service.js');

const GroupsRest = require('../rest/groups.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');

const Public = {
  /**
   * the name of the service: 'students'
   */
  ServiceName: StudentsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/students' (the gateway sends the requests of this path to its process)
   */
  ApiPath: StudentsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await StudentsDatabase.init();
    await StudentsService.init();
  },

  /**
   * the services that keep referenced students are notified of their changes: groups, schedules
   * (in the process of the students: their service raises the notifications)
   */
  initNotifications: async () => {
    // the cache of the process: the versions of the changed students
    const cacheProjection = CacheService.Constants.NotificationProjection;
    await StudentsRest.subscribe({ callback: CacheService.notification, projection: cacheProjection });

    // the fields they keep (previousID: a trace linked to the user invited again, see relinkTraces)
    const projection = { ...BaseServiceUtils.Constants.DefaultProjection, user: 1, previousID: 1 };
    for (const rest of [GroupsRest, SchedulesRest]) {
      await StudentsRest.subscribe({ callback: rest.notification, projection: { ...projection } });
    }
  },

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'students': StudentsService }, setupRemote: { 'students': { path: '/api/v1/students' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'students' -> StudentsService or '/api/v1/students'
    setupLocal[StudentsConstants.ServiceName] = StudentsService;
    setupRemote[StudentsConstants.ServiceName] = { path: StudentsConstants.ApiPath };

    // the internal calls (only between services): 'students-internal' -> '/api/internal_v1/students'
    setupLocal[StudentsConstants.ServiceNameInternal] = StudentsService;
    setupRemote[StudentsConstants.ServiceNameInternal] = { path: StudentsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [StudentsRouter],
};

module.exports = { ...Public };
