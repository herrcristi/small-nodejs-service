/**
 * Events service
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');

const ResyncRest = require('./resync.rest.js');
const EventsConstants = require('../events/events.constants.js');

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
    return await RestCommsUtils.getAll(EventsConstants.ServiceName, queryParams, _ctx);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(EventsConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(EventsConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * post (is internal)
   * objInfo: { severity, messageID, target: { id, name, type }, args?, user: { id, username } }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(EventsConstants.ServiceNameInternal, objInfo, _ctx);
  },

  /**
   * raise event for action applied to an object
   */
  raiseEventForObject: async (serviceName, action, objTarget, objArg, _ctx, severity = undefined) => {
    const protectedArg = CommonUtils.protectData(objArg);
    const argText = JSON.stringify(protectedArg);
    const event = {
      severity: severity || EventsConstants.Severity.Informational,
      messageID: `${serviceName}.${action}`,
      target: { id: objTarget.id, name: objTarget.name, type: objTarget.type },
      args: [argText],
    };

    // the user who did it: the logged-in user, or the one of the context (the pending cleanup, the start); a public
    // form without a login (reset password) is anonymous
    const anonymous = EventsConstants.NoLoginUsers.Anonymous;
    event.user = _ctx.userID ? { id: _ctx.userID, username: _ctx.username } : { id: anonymous, username: anonymous };
    return await Public.post(event, _ctx);
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(EventsConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): not called for now, the events have no references to update; the events service has no resync
   * function and no route for it yet
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(EventsConstants.ServiceNameInternal, resyncInfo, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some events
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed events
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const config = { serviceName: EventsConstants.ServiceName, subscribers: Private.Subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // the subscribers that did not get the notification: the resync service calls them again later
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },
};

module.exports = { ...Public, Constants: EventsConstants };
