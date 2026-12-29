/**
 * Locations config: the setup of the locations service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const LocationsConstants = require('./locations.constants.js');
const LocationsService = require('./locations.service.js');
const LocationsReferencesService = require('./locations.references.service.js');
const LocationsDatabase = require('./locations.database.js');
const LocationsRouter = require('./locations.router.js');
const LocationsRest = require('../rest/locations.rest.js');

const SchedulesRest = require('../rest/schedules.rest.js');

const Public = {
  /**
   * the name of the service: 'locations'
   */
  ServiceName: LocationsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/locations' (the gateway sends the requests of this path to its process)
   */
  ApiPath: LocationsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await LocationsDatabase.init();
    await LocationsService.init();
  },

  /**
   * the services that keep referenced locations are notified of their changes: schedules
   * (in the process of the locations: their service raises the notifications)
   */
  initNotifications: async () => {
    // the fields they keep
    const projection = { ...BaseServiceUtils.Constants.DefaultProjection, address: 1 };
    for (const rest of [SchedulesRest]) {
      await LocationsRest.subscribe({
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
   * setupLocal: { 'locations': LocationsService }, setupRemote: { 'locations': { path: '/api/v1/locations' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'locations' -> LocationsService or '/api/v1/locations'
    setupLocal[LocationsConstants.ServiceName] = LocationsService;
    setupRemote[LocationsConstants.ServiceName] = { path: LocationsConstants.ApiPath };

    // the internal calls (only between services): 'locations-internal' -> '/api/internal_v1/locations'
    // the notifications are in LocationsReferencesService
    setupLocal[LocationsConstants.ServiceNameInternal] = { ...LocationsService, ...LocationsReferencesService };
    setupRemote[LocationsConstants.ServiceNameInternal] = { path: LocationsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [LocationsRouter],
};

module.exports = { ...Public };
