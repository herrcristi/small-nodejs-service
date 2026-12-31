/**
 * Users auth service: the calls of the other services (the validation of a request, the check of a current password)
 * and its notifications
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncRest = require('./resync.rest.js');
const UsersAuthConstants = require('../users-auth/users-auth.constants.js');

const Private = {
  /**
   * subscribers for notifications { serviceName, callback, projection }
   */
  Subscribers: [],
};

const Public = {
  /**
   * validate (internal) called from middleware
   * objInfo: { token, method, route }
   */
  validate: async (objInfo, _ctx) => {
    return await RestCommsUtils.validate(
      UsersAuthConstants.ServiceNameInternal,
      objInfo,
      UsersAuthConstants.AuthToken,
      _ctx
    );
  },

  /**
   * check the current password of the user of the request (_ctx.username): an internal call (the disable of the own
   * school); a wrong password answers 409
   * objInfo: { password }
   */
  checkPassword: async (objInfo, _ctx) => {
    const config = {
      serviceName: UsersAuthConstants.ServiceNameInternal,
      method: 'POST',
      path: '/check-password',
      body: objInfo,
      localCall: { fn: 'checkPassword', params: { objInfo } },
    };
    return await RestCommsUtils.call(config, _ctx);
  },

  /**
   * notification (internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(UsersAuthConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): the resync service calls the users-auth service, to update its objects as their
   * references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(UsersAuthConstants.ServiceNameInternal, resyncInfo, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some users-auth
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed users-auth
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const config = { serviceName: UsersAuthConstants.ServiceName, subscribers: Private.Subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // the subscribers that did not get the notification: the resync service calls them again later
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },
};

module.exports = { ...Public, Constants: UsersAuthConstants };
