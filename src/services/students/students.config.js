/**
 * Students config: the setup of the students service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');
const StudentsReferencesService = require('./students.references.service.js');
const StudentsDatabase = require('./students.database.js');
const StudentsRouter = require('./students.router.js');
const StudentsRest = require('../rest/students.rest.js');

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
    // the fields they keep (previousID: a trace linked to the user invited again, see relinkTraces)
    const projection = { ...BaseServiceUtils.Constants.DefaultProjection, user: 1, previousID: 1 };
    for (const rest of [GroupsRest, SchedulesRest]) {
      await StudentsRest.subscribe({
        serviceName: rest.Constants.ServiceName,
        callback: rest.notification,
        projection: { ...projection },
      });
    }
  },

  /**
   * the references: the objects of the other services that it keeps; the resync service compares them with these objects
   */
  getReferences: () => StudentsService.getReferences(),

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
    // the notifications and the resync are in StudentsReferencesService
    setupLocal[StudentsConstants.ServiceNameInternal] = { ...StudentsService, ...StudentsReferencesService };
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
