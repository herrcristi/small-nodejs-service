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
};

const SchemaNotificationsObjects = Joi.array().items(
  Joi.object()
    .keys({ id: Joi.string().min(1).max(64).required() })
    .unknown(true)
);
const Schema = {
  /**
   * notification schema
   */
  // the objects of each type: added, modified, removed, or a type of the service that notifies (the users notify
  // roleRemoved), e.g. { serviceName: 'users', roleRemoved: [{ id: 'U1', schools: [{ id: 'A', roles: ['student'] }] }] }
  Notification: Joi.object()
    .keys({
      serviceName: Joi.string().min(1).max(64).required(),
      added: SchemaNotificationsObjects,
      modified: SchemaNotificationsObjects,
      removed: SchemaNotificationsObjects,
    })
    .pattern(/^[a-z][a-zA-Z]{0,63}$/, SchemaNotificationsObjects),
};

const Public = {
  /**
   * raise notification and sync notify all subscribers
   * config: { ..., serviceName, subscribers: [{ callback, projection }] }
   * notificationType: Constants.Notification  - 'added', 'modified', 'removed'
   */
  raiseNotification: async (config, notificationType, objs, _ctx) => {
    const defaultProjection = {
      id: 1,
      name: 1,
      type: 1,
      status: 1,
      createdTimestamp: 1,
      lastModifiedTimestamp: 1,
      modifiedCount: 1,
    };

    for (const sub of config.subscribers || []) {
      let notifyObjs = [];
      for (const obj of objs) {
        const objProjected = CommonUtils.getProjectedObj(obj, sub.projection || defaultProjection);
        notifyObjs.push(objProjected);
      }

      const notification = {
        serviceName: config.serviceName,
        [notificationType]: notifyObjs,
      };

      console.log(`\n${config.serviceName}: Raise notification ${JSON.stringify(notification, null, 2)}`);

      // do a sync notification (a delivery that fails in a way that can pass is tried again: RestCommsUtils)
      try {
        if (sub.callback) {
          const r = await sub.callback(notification, _ctx);

          // it still failed: logged with what it was about (the type, the objects), so it can be done again; the
          // referenced objects of the subscriber stay as they are until the next change of these objects
          if (r?.error) {
            const ids = notifyObjs.map((obj) => obj.id).join(', ');
            console.log(
              `\n${config.serviceName}: Failed to deliver the notification ${notificationType} of ${ids}: ` +
                `${r.status} ${r.error.message}`
            );
          }
        }
      } catch (e) {
        console.log(
          `\nError processing notification ${JSON.stringify(notification, null, 2)}. Error: ${CommonUtils.getLogError(
            e
          )}`
        );
      }
    }

    // do async notifications
    return await Public.broadcast(config, notificationType, objs, _ctx);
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
};

module.exports = { ...Public, Constants };
