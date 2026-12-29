/**
 * Schools config: the setup of the schools service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const SchoolsConstants = require('./schools.constants.js');
const SchoolsService = require('./schools.service.js');
const SchoolsReferencesService = require('./schools.references.service.js');
const SchoolsDatabase = require('./schools.database.js');
const SchoolsSetupService = require('./schools.setup.service.js');
const SchoolsRouter = require('./schools.router.js');
const SchoolsRest = require('../rest/schools.rest.js');

const UsersRest = require('../rest/users.rest.js');
const AdminsRest = require('../rest/admins.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const LocationsRest = require('../rest/locations.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const EventsRest = require('../rest/events.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');

const Public = {
  /**
   * the name of the service: 'schools'
   */
  ServiceName: SchoolsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/schools' (the gateway sends the requests of this path to its process)
   */
  ApiPath: SchoolsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await SchoolsDatabase.init();
    await SchoolsService.init();
  },

  /**
   * the services notified of the changes of the schools (in the process of the schools: their service raises the
   * notifications), in this order:
   * - users: they keep the referenced schools (the memberships), and remove the memberships of a deleted school
   * - the services with a collection for each school (admins, students, professors, classes, locations, groups,
   *   schedules, events, jobs): they drop the collection of a deleted school; after the users, so nothing is written
   *   there after it is dropped
   * - resync: the same, the last one; when it can not be told, it finds the deleted school by itself later
   */
  initNotifications: async () => {
    // the fields they keep
    const projection = { ...BaseServiceUtils.Constants.DefaultProjection };
    const subscribers = [
      UsersRest,
      AdminsRest,
      StudentsRest,
      ProfessorsRest,
      ClassesRest,
      LocationsRest,
      GroupsRest,
      SchedulesRest,
      EventsRest,
      JobsRest,
      ResyncRest,
    ];
    for (const rest of subscribers) {
      await SchoolsRest.subscribe({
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
   * setupLocal: { 'schools': SchoolsService }, setupRemote: { 'schools': { path: '/api/v1/schools' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'schools' -> SchoolsService or '/api/v1/schools'
    setupLocal[SchoolsConstants.ServiceName] = SchoolsService;
    setupRemote[SchoolsConstants.ServiceName] = { path: SchoolsConstants.ApiPath };

    // the internal calls (only between services): 'schools-internal' -> '/api/internal_v1/schools'
    // the notifications are in SchoolsReferencesService
    setupLocal[SchoolsConstants.ServiceNameInternal] = { ...SchoolsService, ...SchoolsReferencesService };
    setupRemote[SchoolsConstants.ServiceNameInternal] = { path: SchoolsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: the portal school exists and is active (through its REST wrapper)
   */
  setup: async () => {
    await SchoolsSetupService.init();
  },

  /**
   * the routes of the service
   */
  getRoutes: () => [SchoolsRouter],
};

module.exports = { ...Public };
