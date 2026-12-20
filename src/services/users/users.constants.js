/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/users`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/users`,

  // service name
  ServiceName: 'users',
  ServiceNameInternal: 'users-internal',

  // type
  Type: 'user',

  // the types of the users notifications of their own, next to added, modified and removed:
  // roleRemoved: some roles of a user were removed, the user still exists; the notified user has only the schools and
  //   the roles that it lost, e.g. { id: 'U1', status: 'active', schools: [{ id: 'A', roles: ['student'] }] }
  // removed is only for a user that does not exist anymore (its account was deleted, or its invitation expired)
  Notification: {
    RoleRemoved: 'roleRemoved',
  },

  // status
  // pending: invited, never logged in (removed when the invitation is not used in time, see PendingExpiresDays)
  // the users referenced by the schools (students, professors, admins) as traces have also:
  // deleted: the user deleted its account (the user does not exist anymore), removed: its role was removed
  Status: {
    Pending: 'pending',
    Active: 'active',
    Disabled: 'disabled',
    Deleted: 'deleted',
    Removed: 'removed',
  },

  // how often the pending users are checked for an expired invitation (seconds)
  PendingCleanupInterval: 60 * 60,

  // the agreements that a user accepts to use its account, one checkbox each, all required: the end user license
  // agreement, the terms and conditions, the privacy policy (GDPR); each is one document
  // version: the folder of its documents, src/translations/legal/v<version>/<lang>.<name>.md (the older versions stay:
  // they are what the users accepted); date: its effective date
  // a changed document gets a new version (a new folder) and its date: every user accepts it again
  Agreements: {
    eula: { version: 1, date: '2026-11-25' },
    terms: { version: 2, date: '2026-12-01' },
    privacy: { version: 1, date: '2026-11-25' },
  },

  // roles (must match the services types)
  Roles: {
    PortalAdmin: 'portal-admin',
    Admin: 'admin',
    Professor: 'professor',
    Student: 'student',
  },
};

module.exports = { ...Public };
