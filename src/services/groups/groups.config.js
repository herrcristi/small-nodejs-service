/**
 * Groups config: the setup of the groups service in the process that runs it (see config.services.js)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');

const GroupsConstants = require('./groups.constants.js');
const GroupsService = require('./groups.service.js');
const GroupsReferencesService = require('./groups.references.service.js');
const GroupsDatabase = require('./groups.database.js');
const GroupsRouter = require('./groups.router.js');
const GroupsRest = require('../rest/groups.rest.js');

const StudentsRest = require('../rest/students.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');

const Public = {
  /**
   * the name of the service: 'groups'
   */
  ServiceName: GroupsConstants.ServiceName,

  /**
   * the path of its public routes: '/api/v1/groups' (the gateway sends the requests of this path to its process)
   */
  ApiPath: GroupsConstants.ApiPath,

  /**
   * init the service: its database, then the service
   */
  init: async () => {
    await GroupsDatabase.init();
    await GroupsService.init();
  },

  /**
   * the services that keep referenced groups are notified of their changes: students, schedules
   * (in the process of the groups: their service raises the notifications)
   * the students of the group are not in the notification: they can be very many
   */
  initNotifications: async () => {
    // the fields that the students keep
    // (they are updated by the resync service, this notification is only for when it can not be called)
    await GroupsRest.subscribe({
      serviceName: StudentsRest.Constants.ServiceName,
      callback: StudentsRest.notification,
      projection: { ...BaseServiceUtils.Constants.DefaultProjection, schedules: 1 },
    });

    // the fields that the schedules keep
    await GroupsRest.subscribe({
      serviceName: SchedulesRest.Constants.ServiceName,
      callback: SchedulesRest.notification,
      projection: { ...BaseServiceUtils.Constants.DefaultProjection },
    });
  },

  /**
   * the references: the objects of the other services that it keeps; the resync service compares them with these objects
   */
  getReferences: () => GroupsService.getReferences(),

  /**
   * the calls to the service: it adds itself to the direct calls (setupLocal) and the paths of its routes to the REST
   * calls (setupRemote); it is called directly in the process that runs it, over REST from the others
   * setupLocal: { 'groups': GroupsService }, setupRemote: { 'groups': { path: '/api/v1/groups' } }
   */
  initComms: (setupLocal, setupRemote) => {
    // the public calls: 'groups' -> GroupsService or '/api/v1/groups'
    setupLocal[GroupsConstants.ServiceName] = GroupsService;
    setupRemote[GroupsConstants.ServiceName] = { path: GroupsConstants.ApiPath };

    // the internal calls (only between services): 'groups-internal' -> '/api/internal_v1/groups'
    // the notifications and the resync are in GroupsReferencesService
    setupLocal[GroupsConstants.ServiceNameInternal] = { ...GroupsService, ...GroupsReferencesService };
    setupRemote[GroupsConstants.ServiceNameInternal] = { path: GroupsConstants.ApiPathInternal };
  },

  /**
   * the setup after all the services started: none
   */
  setup: async () => {},

  /**
   * the routes of the service
   */
  getRoutes: () => [GroupsRouter],
};

module.exports = { ...Public };
