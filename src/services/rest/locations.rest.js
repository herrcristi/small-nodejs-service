/**
 * Locations service
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncRest = require('./resync.rest.js');
const LocationsConstants = require('../locations/locations.constants.js');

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
    return await RestCommsUtils.getAll(LocationsConstants.ServiceName, queryParams, _ctx);
  },

  /**
   * enum all: go through all the locations, some of them each time (RestCommsUtils.enumAll)
   * iterator: an empty object the first time, then the same one each time
   * options: { chunkSize?, readPreference? }
   */
  enumAll: async (queryParams, iterator, _ctx, options) => {
    return await RestCommsUtils.enumAll(LocationsConstants.ServiceName, queryParams, iterator, _ctx, options);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(LocationsConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(LocationsConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * post
   * objInfo: { name, status?, address }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(LocationsConstants.ServiceName, objInfo, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    return await RestCommsUtils.delete(LocationsConstants.ServiceName, objID, _ctx);
  },

  /**
   * put
   * objInfo: { name?, status?, address? }
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(LocationsConstants.ServiceName, objID, objInfo, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(LocationsConstants.ServiceName, objID, patchInfo, _ctx);
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(LocationsConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): not called for now, the locations have no references to update; the locations service has no resync
   * function and no route for it yet
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(LocationsConstants.ServiceNameInternal, resyncInfo, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some locations
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed locations
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const config = { serviceName: LocationsConstants.ServiceName, subscribers: Private.Subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // the subscribers that did not get the notification: the resync service calls them again later
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },
};

module.exports = { ...Public, Constants: LocationsConstants };
