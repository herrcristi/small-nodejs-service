/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/users-auth`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/users-auth`,

  // service name
  ServiceName: 'users-auth',
  ServiceNameInternal: 'users-auth-internal',

  // the sessions and the emailed links: a record for each one, in their own collection
  SessionsServiceName: 'users-auth-sessions',

  // type
  Type: 'user-auth',

  // the code of a refusal (403) because the school of the request can not be used: it is disabled, or the user is not
  // a member of it anymore; the session goes on, the UI forgets the school and shows the school selection
  SchoolUnavailableCode: 'school-unavailable',

  // the session cookie (the token of the session)
  AuthToken: 'SmallApp-token',

  // the attributes of the session cookie: HttpOnly (the UI never reads it), for every path, SameSite from
  // SMALL_API_COOKIE_SAMESITE (one of the values, or the default); it expires with the session (TokenExpiresIn)
  AuthCookie: {
    Path: '/',
    SameSiteValues: ['strict', 'lax', 'none'],
    SameSiteDefault: 'lax',
  },

  // the reason of an emailed link (its purpose)
  ResetTokenType: {
    // the link of an invitation: the invited user sets up its account (its first password and its profile, the page
    // /setup-account); for every invitation of a user without a password, not only the signup of a school. The value
    // stays 'signup', so the links already sent still work
    SetupAccount: 'signup',
    ResetPassword: 'reset-password', // user exists and resets password
  },

  // what a token is for: a session (the cookie) or a reset token (the emailed link, purpose = its ResetTokenType)
  TokenPurpose: {
    Session: 'session',
  },

  // how long a token is valid, in seconds (its record and the session cookie expire with it)
  TokenExpiresIn: {
    session: 12 * 60 * 60, // 12h
    'reset-password': 60 * 60, // 1h: the person asked for it and uses it now
    signup: 72 * 60 * 60, // 72h: an invitation can wait some days
  },

  // the shortest time between two emails of the same type to a user, in seconds (a repeated click, a flood of the
  // public forms): an email asked for sooner is not sent
  EmailInterval: 60,

  // the limits of the sessions (besides TokenExpiresIn.session, the longest a session lasts)
  SessionLimits: {
    IdleTimeout: 30 * 60, // seconds without a request: the session ends (a computer left open)
    TouchInterval: 5 * 60, // seconds: the last use is saved at most this often (a write), so the idle time is this precise
    MaxPerUser: 10, // open sessions of a user: a new login ends the oldest ones
  },

  // the limits of the hashes of the passwords in a process (each password takes about 60 ms of the processor)
  PasswordHashLimits: {
    // passwords hashed at the same time, the next ones wait: node has 4 threads for this work, and they also find the
    // address of a host, so one stays free
    MaxRunning: 3,

    // seconds: a login that waited longer is not checked (503, try again later); less than the time limit of a call
    // between two services (30 seconds), so the caller has the answer
    MaxWait: 20,
  },
};

module.exports = { ...Public };
