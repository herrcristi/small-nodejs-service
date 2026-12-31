/**
 * Professors service
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncRest = require('./resync.rest.js');
const ProfessorsConstants = require('../professors/professors.constants.js');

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
  getAll: async (queryParams, _ctx, options) => {
    return await RestCommsUtils.getAll(ProfessorsConstants.ServiceName, queryParams, _ctx, options);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(ProfessorsConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(ProfessorsConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    return await RestCommsUtils.delete(ProfessorsConstants.ServiceName, objID, _ctx);
  },

  /**
   * put
   * objInfo: { classes: [{ id }] }
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(ProfessorsConstants.ServiceName, objID, objInfo, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(ProfessorsConstants.ServiceName, objID, patchInfo, _ctx);
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(ProfessorsConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): the resync service calls the professors service, to update its objects as their
   * references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(ProfessorsConstants.ServiceNameInternal, resyncInfo, _ctx);
  },

  /**
   * relink traces (internal) called from the invite: the traces of a deleted account with the email take the id of the
   * user invited again
   * objInfo: { email, userID }
   */
  relinkTraces: async (objInfo, _ctx) => {
    const config = {
      serviceName: ProfessorsConstants.ServiceNameInternal,
      method: 'POST',
      path: '/relink-traces',
      body: objInfo,
      localCall: { fn: 'relinkTraces', params: { objInfo } },
    };
    return await RestCommsUtils.call(config, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some professors
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed professors
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const config = { serviceName: ProfessorsConstants.ServiceName, subscribers: Private.Subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // the subscribers that did not get the notification: the resync service calls them again later
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },
};

module.exports = { ...Public, Constants: ProfessorsConstants };
