/**
 * Classes service
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncRest = require('./resync.rest.js');
const ClassesConstants = require('../classes/classes.constants.js');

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
    return await RestCommsUtils.getAll(ClassesConstants.ServiceName, queryParams, _ctx);
  },

  /**
   * enum all: go through all the classes, some of them each time (RestCommsUtils.enumAll)
   * iterator: an empty object the first time, then the same one each time
   * options: { chunkSize?, readPreference? }
   */
  enumAll: async (queryParams, iterator, _ctx, options) => {
    return await RestCommsUtils.enumAll(ClassesConstants.ServiceName, queryParams, iterator, _ctx, options);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(ClassesConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(ClassesConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * post
   * objInfo: { name, status?, description?, credits?, required? }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(ClassesConstants.ServiceName, objInfo, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    return await RestCommsUtils.delete(ClassesConstants.ServiceName, objID, _ctx);
  },

  /**
   * put
   * objInfo: { name?, status?, description?, credits?, required? }
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(ClassesConstants.ServiceName, objID, objInfo, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(ClassesConstants.ServiceName, objID, patchInfo, _ctx);
  },

  /**
   * notification (is internal)
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(ClassesConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): not called for now, the classes have no references to update; the classes service has no resync
   * function and no route for it yet
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(ClassesConstants.ServiceNameInternal, resyncInfo, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some classes
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed classes
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const { ServiceName } = ClassesConstants;
    let subscribers = Private.Subscribers;

    // 1. very many students, professors and schedules can have a class: the resync service calls them after this
    // request, which does not wait for them (a new class is notified: nobody has it yet)
    // example: a class with 2000 students was renamed
    if (notificationType !== NotificationsUtils.Constants.Notification.Added) {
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

module.exports = { ...Public, Constants: ClassesConstants };
