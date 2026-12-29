/**
 * Resync service
 *
 * a service calls it from its own wrapper (raiseNotification), when a subscriber did not get its notification (post), or
 * for a change that is not notified because very many objects can reference it (startResync); see resync.service.js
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
  getObjInfo: (subscriber, notification) => {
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
   * if a failed notification is saved; not for:
   * - the cache of the process of the service (a subscriber without a name): it is not another service
   * - the resync service itself: it looks regularly for the schools that were deleted
   */
  isSaved: (subscriber) => {
    return !!subscriber && subscriber !== ResyncConstants.ServiceName;
  },
};

const Public = {
  /**
   * post (is internal): save the failed notifications of a service, one call for each subscriber that did not get it
   * it never throws: the change of the service is done, and it is not refused because its notification can not be saved
   * (it is logged, and the regular resync of the school updates the references)
   * failed: [{ subscriber, notification }] (NotificationsUtils.raiseNotification)
   * returns { status, value } or { status, error } (the first failure, the next ones are still saved)
   */
  post: async (failed, _ctx) => {
    let failure = null; // the first failure (the next subscribers are still done)
    for (const { subscriber, notification } of failed) {
      if (!Private.isSaved(subscriber)) {
        continue;
      }

      // only the ids are saved
      const objInfo = Private.getObjInfo(subscriber, notification);
      let r = null;
      try {
        r = await RestCommsUtils.post(ResyncConstants.ServiceNameInternal, objInfo, _ctx);
      } catch (e) {
        // the resync service is in the same process and it has thrown: a failure like the others
        r = { status: 500, error: { message: e.message, error: e } };
      }
      if (r.error) {
        console.log(
          `\n${objInfo.serviceName}: the failed notification for ${subscriber} was not saved: ${r.status} ${r.error.message}`
        );
        failure ??= r;
      }
    }

    return failure || { status: 201, value: true };
  },

  /**
   * start a resync (is internal): for a change that is not notified, because very many objects can reference it
   * the resync service saves the change and answers; after the answer it calls the target service, that updates its own
   * objects
   * serviceName: the service that has the change, targetServiceName: the service that references it
   * objs: the changed objects
   * returns { status, value } or { status, error }: the change was not saved and nobody is called; it never throws
   * example: the school A was renamed, its users have to be updated: startResync('schools', 'users', [{ id: 'A' }])
   */
  startResync: async (serviceName, targetServiceName, objs, _ctx) => {
    const objInfo = { serviceName, targetServiceName, startResync: true, objs: objs.map(({ id }) => ({ id })) };
    try {
      return await RestCommsUtils.post(ResyncConstants.ServiceNameInternal, objInfo, _ctx);
    } catch (e) {
      // the resync service is in the same process and it has thrown: a failure like the others
      return { status: 500, error: { message: e.message, error: e } };
    }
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
