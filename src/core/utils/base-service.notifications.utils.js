/**
 * Base service
 */
const Joi = require('joi');

const CommonUtils = require('./common.utils.js');

const Constants = {
  /**
   * notification
   */
  Notification: {
    Added: 'added',
    Modified: 'modified',
    Removed: 'removed',
  },

  // the most objects of a notification, and their size (in bytes): the body of a call has 5 MB at most, and the
  // subscriber has 30 s to update what references them; more objects are sent in several notifications
  MaxObjs: 1000,
  MaxSize: 4 * 1000 * 1000,
};

const SchemaID = Joi.string().min(1).max(64);
const SchemaNotificationsObjects = Joi.array().items(Joi.object().keys({ id: SchemaID.required() }).unknown(true));
const Schema = {
  /**
   * notification schema: the objects of each type
   * the types: added, modified, removed, or a type of the service that notifies (the users notify roleRemoved)
   * example: jane is not a student of the school A anymore
   *   {
   *     serviceName: 'users',
   *     roleRemoved: [{ id: 'jane', schools: [{ id: 'A', roles: ['student'] }] }],
   *   }
   */
  Notification: Joi.object()
    .keys({
      serviceName: Joi.string().min(1).max(64).required(),
      added: SchemaNotificationsObjects,
      modified: SchemaNotificationsObjects,
      removed: SchemaNotificationsObjects,
    })
    .pattern(/^[a-z][a-zA-Z]{0,63}$/, SchemaNotificationsObjects),

  /**
   * resync schema: the resync service calls a service, to update its objects as their references are now
   * job: the inner job that the service updates while it works, and the tenant (the school) it is in
   * without the other fields: all the objects of the service, with all their references
   * with them: only the objects that reference some changed ones (their notification was lost)
   *   referenceServiceName: the service that has the changed objects
   *   referenceIDs: the ids of these objects (also of the deleted ones), 5000 at most
   *   previousIDs: the ones that got another id
   * example: the class math was renamed, the class art was deleted
   *   {
   *     job: { id: 'J1', tenantID: 'school1' },
   *     referenceServiceName: 'classes',
   *     referenceIDs: ['math', 'art'],
   *   }
   */
  Resync: Joi.object()
    .keys({
      job: Joi.object().keys({ id: SchemaID.required(), tenantID: SchemaID.required() }).required(),
      referenceServiceName: SchemaID,
      referenceIDs: Joi.array().items(SchemaID).min(1).max(5000),
      previousIDs: Joi.array()
        .items(Joi.object().keys({ id: SchemaID.required(), previousID: SchemaID.required() }))
        .max(5000),
    })
    .and('referenceServiceName', 'referenceIDs')
    .with('previousIDs', 'referenceIDs'),
};

const Private = {
  /**
   * the fields of the objects that a subscriber without a projection gets
   */
  DefaultProjection: {
    id: 1,
    name: 1,
    type: 1,
    status: 1,
    createdTimestamp: 1,
    lastModifiedTimestamp: 1,
    modifiedCount: 1,
  },

  /**
   * split the objects of a notification: each part has MaxObjs objects and MaxSize bytes at most (an object that is
   * larger is alone in its part)
   * returns [[objects], [objects], ...]
   * example: 667 groups with 30 students each have 6 MB
   *   returns [[the first 450 groups], [the other 217]]
   */
  getParts: (objs) => {
    if (objs.length <= 1) {
      return [objs];
    }

    const { MaxObjs, MaxSize } = Constants;
    const parts = [[]];
    let partSize = 0;
    for (const obj of objs) {
      const size = Buffer.byteLength(JSON.stringify(obj));
      const part = parts.at(-1);
      const isFull = part.length === MaxObjs || partSize + size > MaxSize;
      if (part.length && isFull) {
        parts.push([obj]);
        partSize = size;
        continue;
      }

      part.push(obj);
      partSize += size;
    }

    return parts;
  },

  /**
   * call a subscriber with a notification; a subscriber in the same process can throw, it is a failure like the others
   * returns { status, value } or { status, error }
   */
  callSubscriber: async (sub, notification, _ctx) => {
    try {
      return await sub.callback(notification, _ctx);
    } catch (e) {
      console.log(`\nError processing the notification of ${notification.serviceName}: ${CommonUtils.getLogError(e)}`);
      return { status: 500, error: { message: e.message, error: e } };
    }
  },
};

const Public = {
  /**
   * raise notification: tell the subscribers about the change of some objects
   * a subscriber that fails does not stop the next ones
   * config: { serviceName, subscribers: [{ serviceName, callback, projection }] }
   *   serviceName: the service that has the change
   *   subscribers: the services that are called, projection: the fields of the objects that each of them gets
   * notificationType: Constants.Notification  - 'added', 'modified', 'removed'
   * objs: the changed objects
   * returns { status, value } or { status, error, failed: [{ subscriber, notification }] }
   *   error: of the first subscriber that failed, failed: all the notifications that were not delivered, with the name of
   *     their subscriber (the wrapper of the service gives them to the resync service)
   * example: the class math was renamed, and the students service does not answer
   *   returns {
   *     status: 503,
   *     error: { message, error },
   *     failed: [
   *       {
   *         subscriber: 'students',
   *         notification: { serviceName: 'classes', modified: [{ id: 'math', name: 'Mathematics' }] },
   *       },
   *     ],
   *   }
   */
  raiseNotification: async (config, notificationType, objs, _ctx) => {
    let failure = null; // the first failure (the next subscribers are still called)
    const failed = [];

    for (const sub of config.subscribers || []) {
      // 1. only the fields that the subscriber asked for
      const projection = sub.projection || Private.DefaultProjection;
      const notifyObjs = objs.map((obj) => CommonUtils.getProjectedObj(obj, projection));

      // 2. many objects, or large ones, are sent in several notifications
      const parts = Private.getParts(notifyObjs);
      for (const partObjs of parts) {
        const notification = { serviceName: config.serviceName, [notificationType]: partObjs };
        const logNotification = JSON.stringify(notification, CommonUtils.stringifyList, 2);
        console.log(`\n${config.serviceName}: Raise notification ${logNotification}`);
        if (!sub.callback) {
          continue;
        }

        // 3. do a sync notification (a call that fails in a way that can pass is tried again, see RestCommsUtils)
        const r = await Private.callSubscriber(sub, notification, _ctx);

        // 4. it still failed: the subscriber has the objects as they were before the change
        if (r?.error) {
          const ids = JSON.stringify(
            partObjs.map((obj) => obj.id),
            CommonUtils.stringifyList
          );
          console.log(
            `\n${config.serviceName}: Failed to deliver the notification ${notificationType} of ${ids} to ` +
              `${sub.serviceName}: ${r.status} ${r.error.message}`
          );
          failure ??= r;
          failed.push({ subscriber: sub.serviceName, notification });
        }
      }
    }

    // 5. do async notifications
    const rBroadcast = await Public.broadcast(config, notificationType, objs, _ctx);
    return failure ? { status: failure.status, error: failure.error, failed } : rBroadcast;
  },

  /**
   * broadcast: send the notification to the asynchronous subscribers (via an exchange, e.g. RabbitMQ or Kafka); called
   * by raiseNotification after the synchronous delivery
   * not implemented yet: it does nothing and answers success, so the delivery stays synchronous only. It is kept as the
   * place of the asynchronous delivery (README.details.md, "Notification delivery runs inside the request"): it will be
   * implemented, or removed if the delivery stays synchronous (not decided yet)
   * config: { serviceName, subscribers }, notificationType: 'added', 'modified', 'removed', objs: the changed objects
   */
  broadcast: async (config, notificationType, objs, _ctx) => {
    return { status: 200, value: true };
  },

  /**
   * consume: subscribe to the asynchronous notifications of a service (via a queue), the counterpart of broadcast; the
   * *.rest.js of every service that notifies exposes it
   * not implemented yet: it does nothing and answers success, nobody calls it (the subscribers use subscribe, the
   * synchronous delivery); kept for the asynchronous delivery, like broadcast (not decided yet)
   * subscriber: { callback, projection }
   */
  consume: async (subscriber, _ctx) => {
    return { status: 200, value: true };
  },

  /**
   * notification schema
   */
  getNotificationSchema: () => {
    return Schema.Notification;
  },

  /**
   * resync schema
   */
  getResyncSchema: () => {
    return Schema.Resync;
  },
};

module.exports = { ...Public, Constants };
