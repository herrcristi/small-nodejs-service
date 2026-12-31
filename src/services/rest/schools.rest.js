/**
 * Schools service
 */

const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncRest = require('./resync.rest.js');
const SchoolsConstants = require('../schools/schools.constants.js');
const UsersConstants = require('../users/users.constants.js');

const Private = {
  /**
   * subscribers for notifications { serviceName, callback, projection }
   */
  Subscribers: [],
};

const Public = {
  /**
   * the id of the Portal School, from the configuration of the backend
   */
  getPortalSchoolID: () => {
    return process.env.SMALL_API_PORTAL_SCHOOL_ID;
  },

  /**
   * if the tenant is the Portal School
   */
  isPortalTenant: (_ctx) => {
    const portalSchoolID = Public.getPortalSchoolID();
    return !!portalSchoolID && _ctx.tenantID === portalSchoolID;
  },

  /**
   * get all
   * queryParams
   */
  getAll: async (queryParams, _ctx) => {
    return await RestCommsUtils.getAll(SchoolsConstants.ServiceName, queryParams, _ctx);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(SchoolsConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(SchoolsConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * post (internal) called only from signup
   * objInfo: { id?, name, description?, status? }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(SchoolsConstants.ServiceNameInternal, objInfo, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    return await RestCommsUtils.delete(SchoolsConstants.ServiceName, objID, _ctx);
  },

  /**
   * put
   * objInfo: { name?, description?, status?, password? }
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(SchoolsConstants.ServiceName, objID, objInfo, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(SchoolsConstants.ServiceName, objID, patchInfo, _ctx);
  },

  /**
   * activate (internal) called from users-auth: a pending school becomes active, the others are not changed
   * returns the school with its current status
   */
  activate: async (objID, _ctx) => {
    const config = {
      serviceName: SchoolsConstants.ServiceNameInternal,
      method: 'POST',
      path: `/${objID}/activate`,
      body: {},
      localCall: { fn: 'activate', params: { objID } },
    };
    return await RestCommsUtils.call(config, _ctx);
  },

  /**
   * the settings of a school, with the default of the ones that are not set (the services of the members read
   * removedMembers when a role is removed); the schools service reads them on the primary
   * returns { status, value: settings } or { status, error }
   */
  getSettings: async (schoolID, _ctx) => {
    const config = {
      serviceName: SchoolsConstants.ServiceName,
      method: 'GET',
      path: `/${schoolID}/settings`,
      localCall: { fn: 'getSettings', params: { objID: schoolID } },
    };
    return await RestCommsUtils.call(config, _ctx);
  },

  /**
   * (internal) notification endpoint for sync processing
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(SchoolsConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): not called for now, the schools have no references to update; the schools service has no resync
   * function and no route for it yet
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(SchoolsConstants.ServiceNameInternal, resyncInfo, _ctx);
  },

  /**
   * subscribe to receive sync notifications (this is called in the same service as the implementation)
   * subscriber: { serviceName, callback, projection }
   */
  subscribe: async (subscriber, _ctx) => {
    Private.Subscribers.push(subscriber);
    return { status: 200, value: true };
  },

  /**
   * subscribe to receive async notifications (via a queue)
   * subscriber: { serviceName, callback, projection }
   */
  consume: async (subscriber, _ctx) => {
    return await NotificationsUtils.consume(subscriber, _ctx);
  },

  /**
   * raise notification (sync + async): tell the subscribers about the change of some schools
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed schools
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const { ServiceName } = SchoolsConstants;
    let subscribers = Private.Subscribers;

    // 1. a school can have very many users: the resync service calls the users service after this request, which does
    // not wait for it (a deleted school is notified: its users lose it before the others drop their collections)
    // example: a school with 20000 users was renamed
    if (notificationType === NotificationsUtils.Constants.Notification.Modified) {
      const isUsersService = (subscriber) => subscriber.serviceName === UsersConstants.ServiceName;
      const usersSubscribers = subscribers.filter((subscriber) => isUsersService(subscriber));
      const otherSubscribers = subscribers.filter((subscriber) => !isUsersService(subscriber));
      const rResync = await ResyncRest.startResync(ServiceName, usersSubscribers, objs, _ctx);

      // when the resync service can not be called, the users service is notified too
      subscribers = rResync.error ? Private.Subscribers : otherSubscribers;
    }

    // 2. the others are notified
    const config = { serviceName: ServiceName, subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // 3. the subscribers that did not get the notification: the resync service calls them again
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },
};

module.exports = { ...Public, Constants: SchoolsConstants };
