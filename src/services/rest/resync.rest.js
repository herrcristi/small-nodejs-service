/**
 * Resync service
 *
 * a service calls it from its own wrapper (raiseNotification), when a subscriber did not get its notification (post),
 * or for a change that is not notified because very many objects can reference it (startResync); see resync.service.js
 */
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncConstants = require('../resync/resync.constants.js');

const Private = {
  /**
   * get what is saved of a failed notification: only the ids of the objects, they are read again when it is sent
   * subscriber: the name of the service that did not get it
   * notification: { serviceName, added?, modified?, removed?, ... }
   * returns { serviceName, targetServiceName, objs: [{ id, previousID?, schoolsIDs? }] }
   *   previousID: of an object that got another id, schoolsIDs: of a user, the schools where it has (or had) the role
   * example: the user jane was renamed, and the students service did not get it
   *   subscriber:   'students'
   *   notification: { serviceName: 'users', modified: [{ id: 'jane', name: 'Janet', schools: [{ id: 'A' }] }] }
   *   returns:      { serviceName: 'users', targetServiceName: 'students', objs: [{ id: 'jane', schoolsIDs: ['A'] }] }
   */
  getResyncInfo: (subscriber, notification) => {
    const { serviceName, ...objsByType } = notification; // { added?, modified?, removed?, ... }
    const allObjs = Object.values(objsByType).flat();

    const objs = [];
    for (const { id, previousID, schools } of allObjs) {
      const obj = { id };
      if (previousID) {
        obj.previousID = previousID;
      }
      if (schools) {
        obj.schoolsIDs = schools.map((school) => school.id);
      }

      objs.push(obj);
    }

    return { serviceName, targetServiceName: subscriber, objs };
  },

  /**
   * if a subscriber is a service that the resync service calls later; not:
   * - the cache of the process of the service (a subscriber without a name): it is not another service
   * - the resync service itself: it looks regularly for the schools that were deleted
   */
  isTargetService: (subscriber) => {
    return !!subscriber && subscriber !== ResyncConstants.ServiceName;
  },
};

const Public = {
  /**
   * post (is internal): save the failed notifications of a service, one call for each subscriber that did not get it
   * it never throws: the change of the service is done, and it is not refused because its notification can not be saved
   * (it is logged, and the regular resync of the school updates the references)
   * failed: [{ subscriber, notification }] (NotificationsUtils.raiseNotification)
   * options: { startResync? } true: the subscribers are called again now, not the next time of the timer
   * returns { status, value } or { status, error } (the first failure, the next ones are still saved)
   */
  post: async (failed, _ctx, options = null) => {
    let failure = null; // the first failure (the next subscribers are still done)
    for (const { subscriber, notification } of failed) {
      if (!Private.isTargetService(subscriber)) {
        continue;
      }

      // only the ids are saved
      const resyncInfo = Private.getResyncInfo(subscriber, notification);
      if (options?.startResync) {
        resyncInfo.startResync = true;
      }

      let r = null;
      try {
        r = await RestCommsUtils.post(ResyncConstants.ServiceNameInternal, resyncInfo, _ctx);
      } catch (e) {
        // the resync service is in the same process and it has thrown: a failure like the others
        r = { status: 500, error: { message: e.message, error: e } };
      }
      if (r.error) {
        console.log(
          `\n${resyncInfo.serviceName}: the failed notification for ${subscriber} was not saved: ${r.status} ${r.error.message}`
        );
        failure ??= r;
      }
    }

    return failure || { status: 201, value: true };
  },

  /**
   * start resync (is internal): for a change that is not notified, because very many objects can reference it
   * the resync service saves the change of each subscriber and answers; after the answer it calls the subscribers
   * serviceName: the service that has the change
   * subscribers: [{ serviceName, callback, projection }] the services that reference it
   * objs: the changed objects
   * returns [the subscribers that the resync service does not call], they have to be notified; it never throws
   * example: the class math was renamed
   *   startResync('classes', [students, professors, schedules], [{ id: 'math' }]) -> []
   */
  startResync: async (serviceName, subscribers, objs, _ctx) => {
    const notStarted = [];
    for (const subscriber of subscribers) {
      if (!Private.isTargetService(subscriber.serviceName)) {
        notStarted.push(subscriber);
        continue;
      }

      // only the ids are saved
      const resyncInfo = {
        serviceName,
        targetServiceName: subscriber.serviceName,
        startResync: true,
        objs: objs.map(({ id }) => ({ id })),
      };
      let r = null;
      try {
        r = await RestCommsUtils.post(ResyncConstants.ServiceNameInternal, resyncInfo, _ctx);
      } catch (e) {
        // the resync service is in the same process and it has thrown: a failure like the others
        r = { status: 500, error: { message: e.message, error: e } };
      }
      if (r.error) {
        console.log(
          `\n${serviceName}: the resync of ${subscriber.serviceName} was not started, it is notified: ${r.error.message}`
        );
        notStarted.push(subscriber);
      }
    }

    return notStarted;
  },

  /**
   * notification (is internal): called by the schools service when a school was deleted
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(ResyncConstants.ServiceNameInternal, notification, _ctx);
  },
};

module.exports = { ...Public, Constants: ResyncConstants };
