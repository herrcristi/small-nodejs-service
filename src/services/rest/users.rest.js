/**
 * Users service
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');
const ValidationUtils = require('../../core/utils/validation.utils.js');

const ResyncRest = require('./resync.rest.js');
const UsersConstants = require('../users/users.constants.js');

const Private = {
  /**
   * the types of the users notifications: the ones of every service and the ones of the users (roleRemoved)
   */
  NotificationTypes: [
    ...Object.values(NotificationsUtils.Constants.Notification),
    ...Object.values(UsersConstants.Notification),
  ],

  /**
   * subscribers for notifications { serviceName, callback, projection }
   */
  Subscribers: [],
};

const Public = {
  /**
   * get all (internal) called from signup / invite by email
   * queryParams
   * options: { readPreference? } the options of the read (DbOpsUtils.getAll)
   */
  getAll: async (queryParams, _ctx, options) => {
    return await RestCommsUtils.getAll(UsersConstants.ServiceNameInternal, queryParams, _ctx, options);
  },

  /**
   * enum all: go through all the users, some of them each time (RestCommsUtils.enumAll)
   * iterator: an empty object the first time, then the same one each time
   * options: { chunkSize?, readPreference? }
   */
  enumAll: async (queryParams, iterator, _ctx, options) => {
    return await RestCommsUtils.enumAll(UsersConstants.ServiceNameInternal, queryParams, iterator, _ctx, options);
  },

  /**
   * get all by ids
   * options: { readPreference? } the options of the read, built by the caller
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    return await RestCommsUtils.getAllByIDs(UsersConstants.ServiceNameInternal, ids, projection, _ctx, options);
  },

  /**
   * get the portal admins (internal) called from the bootstrap: the users with the portal-admin role on the portal
   * school (the tenant of _ctx must be the portal school)
   * queryParams: the filters of the list (status=active, projection, limit)
   * returns { status, value: { data, meta } } or { status, error }
   */
  getPortalAdmins: async (queryParams, _ctx) => {
    const config = {
      serviceName: UsersConstants.ServiceNameInternal,
      method: 'GET',
      path: '/portal-admins',
      query: queryParams,
      localCall: { fn: 'getPortalAdminsForReq', params: { req: { query: queryParams } } },
    };
    return await RestCommsUtils.call(config, _ctx);
  },

  /**
   * get one
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(UsersConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * get one (internal) called from users-auth
   * options: { readPreference? } the options of the read (DbOpsUtils.getAll)
   */
  getOneByEmail: async (email, projection, _ctx, options) => {
    // the emails are stored normalized (lower case): look up the normalized value (a token, a setting, an old link)
    email = ValidationUtils.normalizeEmail(email);

    // the email is a VALUE: encode it, so characters like & = % + # can never add or change a filter
    // (the email format is also restricted by the validators, this is the second protection)
    const query = new URLSearchParams({ email: `${email}`, limit: '1' });
    if (projection) {
      const projectionFields = Object.keys(projection).join(',');
      query.set('projection', projectionFields);
    }

    const queryParams = query.toString();
    const r = await Public.getAll(queryParams, _ctx, options);
    if (r.error) {
      return r;
    }

    if (!r.value.length) {
      const msg = `Not found ${email}`;
      return { status: 404, error: { message: msg, error: new Error(msg) }, time: r.time };
    }

    r.value = r.value[0];

    // the identity must be exactly the requested email, whatever the filter produced
    if (r.value.email !== undefined && r.value.email !== email) {
      const msg = `Not found ${email}`;
      return { status: 404, error: { message: msg, error: new Error(msg) }, time: r.time };
    }

    return r;
  },

  /**
   * post (internal) called from signup / invite
   * objInfo: { id?, email, name?, language?, schools: [{ id, roles }] }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(UsersConstants.ServiceNameInternal, objInfo, _ctx);
  },

  /**
   * delete (internal) called from users-auth
   */
  delete: async (objID, _ctx) => {
    return await RestCommsUtils.delete(UsersConstants.ServiceNameInternal, objID, _ctx);
  },

  /**
   * put
   * objInfo: { name?, birthday?, phoneNumber?, address?, language? }
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(UsersConstants.ServiceName, objID, objInfo, _ctx);
  },

  /**
   * activate (internal) called from users-auth at login: a pending user becomes active, the others are not changed
   * returns the user with its current status
   */
  activate: async (objID, _ctx) => {
    const config = {
      serviceName: UsersConstants.ServiceNameInternal,
      method: 'POST',
      path: `/${objID}/activate`,
      body: {},
      localCall: { fn: 'activate', params: { objID } },
    };
    return await RestCommsUtils.call(config, _ctx);
  },

  /**
   * put email (internal) called from users-auth
   * objInfo: { email }
   */
  putEmail: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(UsersConstants.ServiceNameInternal, objID, objInfo, _ctx, 'email');
  },

  /**
   * the user accepts the agreements (users-auth, at the setup of the account)
   * objInfo: { eula: version, terms: version, privacy: version }
   */
  postAgreements: async (objID, objInfo, _ctx) => {
    const config = {
      serviceName: UsersConstants.ServiceNameInternal,
      method: 'POST',
      path: `/${objID}/agreements`,
      body: objInfo,
      localCall: { fn: 'postAgreements', params: { objID, objInfo } },
    };
    return await RestCommsUtils.call(config, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(UsersConstants.ServiceName, objID, patchInfo, _ctx);
  },

  /**
   * patch school (internal) called from users-auth
   */
  patchSchool: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(UsersConstants.ServiceNameInternal, objID, patchInfo, _ctx, 'school');
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(UsersConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): the resync service calls the users service, to update its objects as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(UsersConstants.ServiceNameInternal, resyncInfo, _ctx);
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
   * raise notification (sync + async): tell the subscribers about the change of some users
   * notificationType: 'added', 'modified', 'removed'
   * objs: the changed users
   * subscribers: [{ serviceName, callback, projection }]
   * returns { status, value } or { status, error, failed } (NotificationsUtils.raiseNotification)
   */
  raiseNotification: async (notificationType, objs, _ctx) => {
    const config = { serviceName: UsersConstants.ServiceName, subscribers: Private.Subscribers };
    const r = await NotificationsUtils.raiseNotification(config, notificationType, objs, _ctx);

    // the subscribers that did not get the notification: the resync service calls them again later
    if (r.error) {
      await ResyncRest.post(r.failed, _ctx);
    }

    return r;
  },

  /**
   * user notification is filter only for coresponding school role
   * notification: { serviceName, added: [ { id, name, type, status, schools: [{id, roles}] } ], removed, modified  }
   */
  filterNotificationByRole: (notification, role, _ctx) => {
    // return a new notification
    let newNotification = {
      serviceName: notification.serviceName,
    };

    const actions = Private.NotificationTypes; // ['added', 'modified', 'removed', 'roleRemoved']
    for (const action of actions) {
      const users = notification[action];

      // user: { id, name, type, status, schools: [{id, roles}] }
      for (const user of users || []) {
        let schools = [];

        for (const school of user.schools || []) {
          const filteredRoles = (school.roles || []).filter((item) => item === role);
          if (filteredRoles.length) {
            schools.push({
              ...school,
              roles: filteredRoles,
            });
          }
        }

        if (schools.length) {
          newNotification[action] ??= [];
          newNotification[action].push({
            ...user,
            schools,
          });
        }
      }
    }

    const logNotification = JSON.stringify(newNotification, CommonUtils.stringifyList, 2);
    console.log(`\nNotification filtered only to ${role} notifications: ${logNotification}`);

    return newNotification;
  },

  /**
   * user notification is split by tenant
   * notification: { serviceName, added: [ { id, name, type, status, schools: [{id, roles}] } ], removed, modified  }
   */
  convertToTenantNotifications: (notification, _ctx) => {
    let tenantNotifications = [];

    const actions = Private.NotificationTypes; // ['added', 'modified', 'removed', 'roleRemoved']
    for (const action of actions) {
      const users = notification[action];
      // user: { id, name, type, status, schools: [{id, roles}] }
      for (const user of users || []) {
        for (const school of user.schools || []) {
          const n = {
            tenantID: school.id,
            notification: {
              serviceName: notification.serviceName,
              [action]: [
                {
                  ...user,
                  schools: [school],
                },
              ],
            },
          };
          tenantNotifications.push(n);
        }
      }
    }

    const logNotifications = JSON.stringify(tenantNotifications, CommonUtils.stringifyList, 2);
    console.log(`\nNotifications splitted by tenant: ${logNotifications}`);

    return tenantNotifications;
  },
};

module.exports = { ...Public, Constants: UsersConstants };
