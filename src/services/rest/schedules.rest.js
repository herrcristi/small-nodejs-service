/**
 * Schedules service
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncRest = require('./resync.rest.js');
const SchedulesConstants = require('../schedules/schedules.constants.js');

const Private = {
  /**
   * subscribers for notifications { serviceName, callback, projection }
   */
  Subscribers: [],
};

const Public = {
  /**
   * get all
   * queryParams
   */
  getAll: async (queryParams, _ctx) => {
    return await RestCommsUtils.getAll(SchedulesConstants.ServiceName, queryParams, _ctx);
  },

  /**
   * enum all: go through all the schedules, some of them each time (RestCommsUtils.enumAll)
   * iterator: an empty object the first time, then the same one each time
   * options: { chunkSize?, readPreference? }
   */
  enumAll: async (queryParams, iterator, _ctx, options) => {
    return await RestCommsUtils.enumAll(SchedulesConstants.ServiceName, queryParams, iterator, _ctx, options);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(SchedulesConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(SchedulesConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * post
   * objInfo: {
   *   name, class, status?, schedules: [{ timestamp, frequency, location, status? }],
   *   professors: [{ id }], groups: [{ id }], students: [{ id }]
   * }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(SchedulesConstants.ServiceName, objInfo, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    return await RestCommsUtils.delete(SchedulesConstants.ServiceName, objID, _ctx);
  },

  /**
   * put
   * objInfo: {
   *   name?, status?, schedules?: [{ timestamp, frequency, location, status? }],
   *   professors?: [{ id }], groups?: [{ id }], students?: [{ id }]
   * }
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(SchedulesConstants.ServiceName, objID, objInfo, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(SchedulesConstants.ServiceName, objID, patchInfo, _ctx);
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(SchedulesConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): the resync service calls the schedules service, to update its objects as their
   * references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(SchedulesConstants.ServiceNameInternal, resyncInfo, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some schedules
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed schedules
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const { ServiceName } = SchedulesConstants;
    let subscribers = Private.Subscribers;

    // 1. many schedules changed together are not notified, because the subscribers would update them one by one: the
    // resync service calls the subscribers after this request, which does not wait for them
    // example: a class with 200 schedules was renamed
    if (objs.length > ResyncRest.Constants.Limits.MaxNotifiedObjs) {
      const rResync = await ResyncRest.startResync(ServiceName, subscribers, objs, _ctx);

      // when the resync service can not be called, all the subscribers are notified
      subscribers = rResync.error ? Private.Subscribers : rResync.value;
    }

    // 2. the others are notified
    const config = { serviceName: ServiceName, subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // 3. the subscribers that did not get the notification: the resync service calls them again later
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },
};

module.exports = { ...Public, Constants: SchedulesConstants };
