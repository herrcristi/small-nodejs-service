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
  Notification: Joi.object().keys({
    serviceName: Joi.string().min(1).max(64).required(),
    added: SchemaNotificationsObjects,
    modified: SchemaNotificationsObjects,
    removed: SchemaNotificationsObjects,
  }),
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
   * broadcast to send async notifications (via an exchange)
   */
  broadcast: async (config, notificationType, objs, _ctx) => {
    // TODO impl
    return { status: 200, value: true };
  },

  /**
   * subscribe to receive async notifications (via a queue)
   * subscriber: {callback, projection }
   */
  consume: async (subscriber, _ctx) => {
    // TODO impl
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
