/**
 * Groups service
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const ResyncRest = require('./resync.rest.js');
const GroupsConstants = require('../groups/groups.constants.js');
const StudentsConstants = require('../students/students.constants.js');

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
    return await RestCommsUtils.getAll(GroupsConstants.ServiceName, queryParams, _ctx);
  },

  /**
   * enum all: go through all the groups, some of them each time (RestCommsUtils.enumAll)
   * iterator: an empty object the first time, then the same one each time
   * options: { chunkSize?, readPreference? }
   */
  enumAll: async (queryParams, iterator, _ctx, options) => {
    return await RestCommsUtils.enumAll(GroupsConstants.ServiceName, queryParams, iterator, _ctx, options);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(GroupsConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(GroupsConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * post
   * objInfo: { name, status?, description?, students: [{ id }] }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(GroupsConstants.ServiceName, objInfo, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    return await RestCommsUtils.delete(GroupsConstants.ServiceName, objID, _ctx);
  },

  /**
   * put
   * objInfo: { name?, status?, description?, students?: [{ id }] }
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(GroupsConstants.ServiceName, objID, objInfo, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(GroupsConstants.ServiceName, objID, patchInfo, _ctx);
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(GroupsConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): the resync service calls the groups service, to update its objects as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(GroupsConstants.ServiceNameInternal, resyncInfo, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some groups
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed groups
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const { ServiceName } = GroupsConstants;
    let subscribers = Private.Subscribers;

    // 1. a group can have very many students: the resync service calls the students service after this request, which
    // does not wait for it; also for a new group, its students get it, and for a deleted one, they lose it
    // example: a student joined a group of 20000 students
    const isStudentsService = (subscriber) => subscriber.serviceName === StudentsConstants.ServiceName;
    const studentsSubscribers = subscribers.filter((subscriber) => isStudentsService(subscriber));
    const otherSubscribers = subscribers.filter((subscriber) => !isStudentsService(subscriber));
    const rResync = await ResyncRest.startResync(ServiceName, studentsSubscribers, objs, _ctx);

    // when the resync service can not be called, the students service is notified too
    subscribers = rResync.error ? Private.Subscribers : otherSubscribers;

    // 2. the others are notified (the schedules)
    const config = { serviceName: ServiceName, subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // 3. the subscribers that did not get the notification: the resync service calls them again later
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },
};

module.exports = { ...Public, Constants: GroupsConstants };
