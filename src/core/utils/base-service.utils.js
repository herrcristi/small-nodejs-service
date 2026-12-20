/**
 * Base service: the constants and the projections shared by the services (each service has its own calls)
 */
const CommonUtils = require('./common.utils');
const NotificationsUtils = require('./base-service.notifications.utils.js');

const Constants = {
  /**
   * action
   */
  Action: {
    GetAll: 'getAll',
    GetOne: 'getOne',
    Post: 'post',
    Delete: 'delete',
    Put: 'put',
    Patch: 'patch',
  },

  /**
   * notification
   */
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * default projection
   */
  DefaultProjection: {
    _id: 0,
    id: 1,
    name: 1,
    type: 1,
    status: 1,
    description: 1,
    createdTimestamp: 1,
    lastModifiedTimestamp: 1,
    modifiedCount: 1,
  },
};

const Public = {
  /**
   * get combined projection from notifications
   * config: { notifications: { projection } }
   */
  getProjection: (config, _ctx) => {
    let projection = { ...Constants.DefaultProjection };

    if (config.notifications?.projection) {
      for (const field in config.notifications.projection) {
        if (config.notifications.projection[field]) {
          projection[field] = 1;
        }
      }
    }

    return projection;
  },

  /**
   * get projected object from
   * config: { notifications: { projection } }
   */
  getProjectedResponse: (r, projection, _ctx) => {
    projection = projection || { ...Constants.DefaultProjection };
    const projectedValue = CommonUtils.getProjectedObj(r.value, projection);
    return {
      ...r,
      value: projectedValue,
    };
  },
};

module.exports = { ...Public, Constants };
