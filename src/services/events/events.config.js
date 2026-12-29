/**
 * Events config: the setup of the events service in the process that runs it (see config.services.js)
 */
const EventsConstants = require('./events.constants.js');
const EventsService = require('./events.service.js');
const EventsReferencesService = require('./events.references.service.js');
const EventsDatabase = require('./events.database.js');
const EventsRouter = require('./events.router.js');

const Public = {
  /**
   * the name of the service: 'events'
   */
  ServiceName: EventsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/events' (the gateway sends the requests of this path to its process)
   */
  ApiPath: EventsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await EventsDatabase.init();
    await EventsService.init();
  },

  /**
   * the services notified of the changes of the events: none (no service keeps referenced events)
   */
  initNotifications: async () => {},

  /**
   * the references to the objects of the other services: none
   */
  getReferences: () => [],

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'events': EventsService }, setupRemote: { 'events': { path: '/api/v1/events' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'events' -> EventsService or '/api/v1/events'
    setupLocal[EventsConstants.ServiceName] = EventsService;
    setupRemote[EventsConstants.ServiceName] = { path: EventsConstants.ApiPath };

    // the internal calls (only between services): 'events-internal' -> '/api/internal_v1/events'
    // the notifications are in EventsReferencesService
    setupLocal[EventsConstants.ServiceNameInternal] = { ...EventsService, ...EventsReferencesService };
    setupRemote[EventsConstants.ServiceNameInternal] = { path: EventsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [EventsRouter],
};

module.exports = { ...Public };
