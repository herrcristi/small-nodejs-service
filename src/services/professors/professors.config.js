/**
 * Professors config: the setup of the professors service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const ProfessorsConstants = require('./professors.constants.js');
const ProfessorsService = require('./professors.service.js');
const ProfessorsReferencesService = require('./professors.references.service.js');
const ProfessorsDatabase = require('./professors.database.js');
const ProfessorsRouter = require('./professors.router.js');
const ProfessorsRest = require('../rest/professors.rest.js');

const SchedulesRest = require('../rest/schedules.rest.js');

const Public = {
  /**
   * the name of the service: 'professors'
   */
  ServiceName: ProfessorsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/professors' (the gateway sends the requests of this path to its process)
   */
  ApiPath: ProfessorsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await ProfessorsDatabase.init();
    await ProfessorsService.init();
  },

  /**
   * the services that keep referenced professors are notified of their changes: schedules
   * (in the process of the professors: their service raises the notifications)
   */
  initNotifications: async () => {
    // the fields they keep (previousID: a trace linked to the user invited again, see relinkTraces)
    const projection = { ...BaseServiceUtils.Constants.DefaultProjection, user: 1, previousID: 1 };
    for (const rest of [SchedulesRest]) {
      await ProfessorsRest.subscribe({
        serviceName: rest.Constants.ServiceName,
        callback: rest.notification,
        projection: { ...projection },
      });
    }
  },

  /**
   * the references: the objects of the other services that it keeps; the resync service compares them with these objects
   */
  getReferences: () => ProfessorsService.getReferences(),

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'professors': ProfessorsService }, setupRemote: { 'professors': { path: '/api/v1/professors' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'professors' -> ProfessorsService or '/api/v1/professors'
    setupLocal[ProfessorsConstants.ServiceName] = ProfessorsService;
    setupRemote[ProfessorsConstants.ServiceName] = { path: ProfessorsConstants.ApiPath };

    // the internal calls (only between services): 'professors-internal' -> '/api/internal_v1/professors'
    // the notifications and the resync are in ProfessorsReferencesService
    setupLocal[ProfessorsConstants.ServiceNameInternal] = { ...ProfessorsService, ...ProfessorsReferencesService };
    setupRemote[ProfessorsConstants.ServiceNameInternal] = { path: ProfessorsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [ProfessorsRouter],
};

module.exports = { ...Public };
