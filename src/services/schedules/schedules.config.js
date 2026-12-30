/**
 * Schedules config: the setup of the schedules service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');
const SchedulesReferencesService = require('./schedules.references.service.js');
const SchedulesDatabase = require('./schedules.database.js');
const SchedulesRouter = require('./schedules.router.js');
const SchedulesRest = require('../rest/schedules.rest.js');

const ProfessorsRest = require('../rest/professors.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const StudentsRest = require('../rest/students.rest.js');

const Public = {
  /**
   * the name of the service: 'schedules'
   */
  ServiceName: SchedulesConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/schedules' (the gateway sends the requests of this path to its process)
   */
  ApiPath: SchedulesConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await SchedulesDatabase.init();
    await SchedulesService.init();
  },

  /**
   * the services that keep referenced schedules are notified of their changes: professors, groups, students
   * (in the process of the schedules: their service raises the notifications)
   */
  initNotifications: async () => {
    // the fields they keep
    const projection = {
      ...BaseServiceUtils.Constants.DefaultProjection,
      class: 1,
      schedules: 1,
      professors: 1,
      groups: 1,
      students: 1,
    };
    for (const rest of [ProfessorsRest, GroupsRest, StudentsRest]) {
      await SchedulesRest.subscribe({
        serviceName: rest.Constants.ServiceName,
        callback: rest.notification,
        projection: { ...projection },
      });
    }
  },

  /**
   * the references: the objects of the other services that it keeps; the resync service compares them with these objects
   */
  getReferences: () => SchedulesService.getReferences(),

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'schedules': SchedulesService }, setupRemote: { 'schedules': { path: '/api/v1/schedules' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'schedules' -> SchedulesService or '/api/v1/schedules'
    setupLocal[SchedulesConstants.ServiceName] = SchedulesService;
    setupRemote[SchedulesConstants.ServiceName] = { path: SchedulesConstants.ApiPath };

    // the internal calls (only between services): 'schedules-internal' -> '/api/internal_v1/schedules'
    // the notifications and the resync are in SchedulesReferencesService
    setupLocal[SchedulesConstants.ServiceNameInternal] = { ...SchedulesService, ...SchedulesReferencesService };
    setupRemote[SchedulesConstants.ServiceNameInternal] = { path: SchedulesConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [SchedulesRouter],
};

module.exports = { ...Public };
