/**
 * Classes config: the setup of the classes service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const ClassesConstants = require('./classes.constants.js');
const ClassesService = require('./classes.service.js');
const ClassesReferencesService = require('./classes.references.service.js');
const ClassesDatabase = require('./classes.database.js');
const ClassesRouter = require('./classes.router.js');
const ClassesRest = require('../rest/classes.rest.js');

const StudentsRest = require('../rest/students.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');

const Public = {
  /**
   * the name of the service: 'classes'
   */
  ServiceName: ClassesConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/classes' (the gateway sends the requests of this path to its process)
   */
  ApiPath: ClassesConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await ClassesDatabase.init();
    await ClassesService.init();
  },

  /**
   * the services that keep referenced classes are notified of their changes: students, professors, schedules
   * (in the process of the classes: their service raises the notifications)
   */
  initNotifications: async () => {
    // the fields they keep
    const projection = { ...BaseServiceUtils.Constants.DefaultProjection, description: 1, credits: 1, required: 1 };
    for (const rest of [StudentsRest, ProfessorsRest, SchedulesRest]) {
      await ClassesRest.subscribe({
        serviceName: rest.Constants.ServiceName,
        callback: rest.notification,
        projection: { ...projection },
      });
    }
  },

  /**
   * the references to the objects of the other services: none
   */
  getReferences: () => [],

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'classes': ClassesService }, setupRemote: { 'classes': { path: '/api/v1/classes' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'classes' -> ClassesService or '/api/v1/classes'
    setupLocal[ClassesConstants.ServiceName] = ClassesService;
    setupRemote[ClassesConstants.ServiceName] = { path: ClassesConstants.ApiPath };

    // the internal calls (only between services): 'classes-internal' -> '/api/internal_v1/classes'
    // the notifications are in ClassesReferencesService
    setupLocal[ClassesConstants.ServiceNameInternal] = { ...ClassesService, ...ClassesReferencesService };
    setupRemote[ClassesConstants.ServiceNameInternal] = { path: ClassesConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [ClassesRouter],
};

module.exports = { ...Public };
