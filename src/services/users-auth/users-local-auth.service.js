/**
 * Users auth: the local provider (the passwords are kept in the database of the local logins)
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const crypto = require('crypto');

const CommonUtils = require('../../core/utils/common.utils.js');
const JwtUtils = require('../../core/utils/jwt.utils.js');
const QueueUtils = require('../../core/utils/queue.utils.js');
const TranslationsUtils = require('../../core/utils/translations.utils.js');

const UsersAuthConstants = require('./users-auth.constants.js');
const UsersAuthDatabase = require('./users-local-auth.database.js');
const UsersAuthSessionsService = require('./users-auth.sessions.service.js');
const EmailsUtils = require('../../core/utils/emails.utils.js');

const Private = {
  Issuer: `${UsersAuthConstants.ServiceName}-local`,

  // will be initialized on init
  SiteSalt: null,

  // the passwords that are hashed: only some at the same time (a school that logs in at 8:00), the next ones wait: the
  // new passwords have a high priority, the logins a medium one
  PasswordsQueue: QueueUtils.create({
    maxRunning: UsersAuthConstants.PasswordHashLimits.MaxRunning,
    turns: UsersAuthConstants.PasswordHashLimits.Turns,
    turnTime: UsersAuthConstants.PasswordHashLimits.TurnTime,
    maxWait: UsersAuthConstants.PasswordHashLimits.MaxWait,
    refuseDelay: UsersAuthConstants.PasswordHashLimits.RefuseDelay,
  }),

  /**
   * set config for local auth
   * returns { serviceName, collection, maxTimeMS, notifications.projection }
   */
  setupConfig: async (config, _ctx) => {
    config.collection = await UsersAuthDatabase.collection(_ctx);
    config.maxTimeMS = DatabaseManagerUtils.getMaxTimeMS(); // the time limit of each database call (DbOpsUtils)
    config.notifications = {
      projection: { id: 1, type: 1, userID: 1 } /* for sync+async */,
    };
    return config;
  },

  /**
   * generate salt
   */
  genSalt: () => {
    return CommonUtils.getRandomBytes(32).toString('hex');
  },

  /**
   * a salt for the accounts that do not exist: the login does the same work, so its time does not tell if an account
   * exists
   */
  DummySalt: CommonUtils.getRandomBytes(32).toString('hex'),

  /**
   * compare two hashes in a constant time
   */
  equalHashes: (hash1, hash2) => {
    const buffer1 = Buffer.from(`${hash1}`);
    const buffer2 = Buffer.from(`${hash2}`);
    return buffer1.length === buffer2.length && crypto.timingSafeEqual(buffer1, buffer2);
  },

  /**
   * the error of a token that can not be used
   */
  invalidToken: (msg) => {
    return { status: 401, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * the error of a wrong password
   */
  wrongPassword: () => {
    const msg = 'Invalid username/password';
    return { status: 401, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * hash a password (called in a turn of PasswordsQueue)
   */
  hashPassword: async (password, salt, _ctx) => {
    // hash password using user salt
    let hash = await CommonUtils.getHash(password, salt);

    // hash password again using site salt
    hash = await CommonUtils.getHash(hash, Private.SiteSalt);

    return hash;
  },

  /**
   * hash a new password with a new salt, when its turn comes: a high priority, so it goes before the logins and it is
   * never refused: what was done before it (the emailed link is used, the user of an invite is created) is not lost
   * returns { salt, password } the fields of the auth record
   */
  hashNewPassword: async (password, _ctx) => {
    const salt = Private.genSalt();
    const hashPassword = () => Private.hashPassword(password, salt, _ctx);
    const hash = await QueueUtils.run(Private.PasswordsQueue, QueueUtils.Constants.Priority.High, hashPassword);
    return { salt, password: hash };
  },

  /**
   * check the password of an account now (called in a turn of PasswordsQueue): the account is read in its turn, not
   * before it, so a password changed while the login waited is the one that decides
   * objInfo: { username, password }
   * returns { status, value } the auth record (with the password and the salt), or { status, error }
   */
  checkPasswordNow: async (config, objInfo, projection, _ctx) => {
    // get one (read on the primary: a password set or changed by the request before decides the login)
    const passProjection = { ...projection, password: 1, salt: 1 };
    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const r = await DbOpsUtils.getOne(config, objInfo.username /*id*/, passProjection, _ctx, options);
    if (r.error) {
      // the same work as for an existing account (the time of the answer does not tell if the account exists)
      await Private.hashPassword(objInfo.password, Private.DummySalt, _ctx);
      return r;
    }

    // check password
    const currHashValue = r.value.password;
    const checkHashValue = await Private.hashPassword(objInfo.password, r.value.salt, _ctx);
    if (!Private.equalHashes(checkHashValue, currHashValue)) {
      return Private.wrongPassword();
    }

    return r;
  },

  /**
   * check the password of an account when its turn comes: a medium priority, so it is not checked (503) when too many
   * wait already (it is refused after a second) or when its turn came too late
   * objInfo: { username, password }
   * returns { status, value } the auth record (with the password and the salt), or { status, error }
   */
  checkPassword: async (config, objInfo, projection, _ctx) => {
    const checkPasswordNow = () => Private.checkPasswordNow(config, objInfo, projection, _ctx);
    return await QueueUtils.run(Private.PasswordsQueue, QueueUtils.Constants.Priority.Medium, checkPasswordNow);
  },

  /**
   * change the auth record of a user who gave its password: only while this password is still the one of the account
   * (each new password has a new salt), so of two changes at the same time the second one is refused
   * salt: the one of the password that was checked
   * objInfo: { password, salt } or { id }
   * returns { status, value } or { status, error } (401: the password was changed meanwhile)
   */
  putWithSalt: async (config, username, salt, objInfo, projection, _ctx) => {
    const options = { filter: { salt } };
    const r = await DbOpsUtils.put(config, username /*id*/, objInfo, projection, _ctx, options);
    if (r.status !== 409) {
      return r;
    }

    // not changed: the password is another one now, otherwise the value is already used (a new email)
    const rSame = await Public.checkSamePassword(config, username, salt, _ctx);
    return rSame.error ? rSame : r;
  },
};

const Public = {
  /**
   * init
   */
  init: async () => {
    // the database of the local logins: only this provider uses it
    await UsersAuthDatabase.init();

    Private.SiteSalt = process.env.SMALL_API_SALT;
    // (due to multipod env password must be the same for all pods)
    // allow rotation of password by providing mutiple password to support old tokens
    await JwtUtils.init(Private.Issuer, [process.env.SMALL_API_PREVAUTHPASS, process.env.SMALL_API_AUTHPASS]);
    await EmailsUtils.init(process.env.SMALL_API_SMTP_CONFIG);
  },

  /**
   * login: the password is checked when its turn comes, or not at all when too many logins wait (503)
   * config: { serviceName }
   * objInfo: { username, password }
   * returns { status, value, salt } or { status, error }; salt: the one of this password, for checkSamePassword
   */
  login: async (config, objInfo, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // check password
    const r = await Private.checkPassword(config, objInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // success
    const salt = r.value.salt;
    const rProjected = BaseServiceUtils.getProjectedResponse(r, projection, _ctx);
    return { ...rProjected, salt };
  },

  /**
   * check that an account still has the password of a login (each new password has a new salt): a login calls it after
   * its session is created. A new password ends the sessions that it finds: the session is created before (it is ended)
   * or after (the login is refused here), so no session of the old password stays open
   * config: { serviceName }
   * salt: the one given by login
   * returns { status, value: true } or { status, error } (401: the password was changed meanwhile)
   */
  checkSamePassword: async (config, username, salt, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    // read on the primary: a secondary may still have the old password
    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const r = await DbOpsUtils.getOne(config, username /*id*/, { _id: 0, id: 1, salt: 1 }, _ctx, options);
    if (r.error && r.status !== 404) {
      return r;
    }
    if (r.value?.salt !== salt) {
      return Private.wrongPassword();
    }

    return { status: 200, value: true };
  },

  /**
   * logout: the part of the provider in a logout (UsersAuthService.logout calls it, then ends the session of the
   * request). The local provider keeps nothing for a login: the session is a record of the sessions service (ended by
   * the caller) and the cookie is cleared by the controller, so there is nothing to end here. It is kept so that every
   * provider has the same calls: a provider with its own sessions ends them here (firebase: revoke its tokens)
   * config: { serviceName }
   * returns { status: 200, value: true }
   */
  logout: async (config, _ctx) => {
    return { status: 200, value: true };
  },

  /**
   * get the session token (the cookie): it carries the secret of the session (its record is checked at every request)
   * config: { serviceName }
   * userInfo: { username, userID, secret }
   */
  getToken: async (config, userInfo, _ctx) => {
    const data = {
      purpose: UsersAuthConstants.TokenPurpose.Session,
      username: userInfo.username,
      userID: userInfo.userID,
      secret: userInfo.secret,
      creatingTimestamp: new Date().toISOString(),
    };
    const expiresIn = UsersAuthConstants.TokenExpiresIn.session;
    return JwtUtils.getJwt(data, Private.Issuer, _ctx, expiresIn);
  },

  /**
   * validate a session token: a valid jwt made for a session (a reset token is not a session)
   * config: { serviceName }
   * objInfo: { token }
   */
  validateToken: async (config, objInfo, _ctx) => {
    const r = JwtUtils.validateJwt(objInfo.token, Private.Issuer, _ctx);
    if (r.error) {
      return r;
    }
    if (r.value.purpose !== UsersAuthConstants.TokenPurpose.Session) {
      return Private.invalidToken('Not a session token');
    }

    return r;
  },

  /**
   * get the auth record of a user (without the password): it exists, or 404
   * config: { serviceName }
   * options: { readPreference? } the options of the read (DbOpsUtils.getOne)
   */
  getOne: async (config, username, _ctx, options) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    return await DbOpsUtils.getOne(config, username /*id*/, { _id: 0, id: 1, userID: 1 }, _ctx, options);
  },

  /**
   * enum all: go through all the logins, some of them each time (DbOpsUtils.enumAll)
   * config: { serviceName }
   * returns { status, value: [{ id, userID }] } or { status, error }
   */
  enumAll: async (config, iterator, _ctx, options) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const filter = { filter: {}, projection: { _id: 0, id: 1, userID: 1 } };
    return await DbOpsUtils.enumAll(config, filter, iterator, _ctx, options);
  },

  /**
   * post
   * config: { serviceName }
   * objInfo: { username, password, userID }
   */
  post: async (config, objInfo, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // hash password
    const passwordPost = await Private.hashNewPassword(objInfo.password, _ctx);

    // post
    const r = await DbOpsUtils.post(config, { id: objInfo.username, userID: objInfo.userID, ...passwordPost }, _ctx);
    if (r.error) {
      return r;
    }

    // success
    return BaseServiceUtils.getProjectedResponse(r, projection, _ctx);
  },

  /**
   * delete
   * config: { serviceName }
   */
  delete: async (config, username, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    const r = await DbOpsUtils.delete(config, username /*id*/, projection, _ctx);
    if (r.error) {
      return r;
    }

    // success
    return BaseServiceUtils.getProjectedResponse(r, projection, _ctx);
  },

  /**
   * delete the logins of some users
   * config: { serviceName }
   * returns { status, value: count } or { status, error }
   */
  deleteAllOfUsers: async (config, usersIDs, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    return await DbOpsUtils.deleteAll(config, { filter: { userID: { $in: usersIDs } } }, _ctx);
  },

  /**
   * put password
   * config: { serviceName }
   * objInfo: { oldPassword, newPassword }
   */
  putPassword: async (config, username, objInfo, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // check if equal
    if (objInfo.oldPassword === objInfo.newPassword) {
      const msg = 'New password is the same as old password';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    // check old password
    const passwordCheck = { username, password: objInfo.oldPassword };
    const rCheck = await Private.checkPassword(config, passwordCheck, projection, _ctx);
    if (rCheck.error) {
      return rCheck;
    }

    // hash password with new salt
    const passwordPut = await Private.hashNewPassword(objInfo.newPassword, _ctx);

    // put
    const r = await Private.putWithSalt(config, username, rCheck.value.salt, passwordPut, projection, _ctx);
    if (r.error) {
      return r;
    }

    // success
    return BaseServiceUtils.getProjectedResponse(r, projection, _ctx);
  },

  /**
   * put id (email)
   * config: { serviceName }
   * objInfo: { username, password }
   */
  putID: async (config, username, objInfo, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // check if equal
    if (username === objInfo.username) {
      const msg = 'New username is the same as current one';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    // check old password
    const passwordCheck = { username, password: objInfo.password };
    const rCheck = await Private.checkPassword(config, passwordCheck, projection, _ctx);
    if (rCheck.error) {
      return rCheck;
    }

    // put new id
    const newIdPutInfo = { id: objInfo.username };
    const r = await Private.putWithSalt(config, username, rCheck.value.salt, newIdPutInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // success
    return BaseServiceUtils.getProjectedResponse(r, projection, _ctx);
  },

  /**
   * reset password: a link (a token) to set the password
   * config: { serviceName }
   * account: { username, userID } of the auth record when the caller has just written or found it (the invite): it is
   *   not read again; never from a request
   */
  resetPassword: async (config, username, resetType, _ctx, account) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    // the user of the link: the account of the caller (written or found by the invite in the same request: it is not
    // read again), otherwise its auth record is read (the public form: check user exists)
    let user = account;
    if (!user) {
      const r = await Public.getOne(config, username, _ctx);
      if (r.error) {
        return r;
      }
      user = { userID: r.value.userID, username: r.value.id };
    }

    // the record of the link: used once, replaced by a newer link, ended by a password change
    const rLink = await UsersAuthSessionsService.create(resetType, user, _ctx);
    if (rLink.error) {
      return rLink;
    }

    // create the reset token: for this purpose only, short lived, with the secret of its record
    const data = {
      purpose: resetType,
      username: user.username,
      userID: user.userID,
      secret: rLink.value.secret,
    };
    const expiresIn = UsersAuthConstants.TokenExpiresIn[resetType];
    return JwtUtils.getJwt(data, Private.Issuer, _ctx, expiresIn);
  },

  /**
   * put the time of an email of a type sent to a user (emailTimestamps.<type> of its auth record), only when the last
   * one is older than EmailInterval seconds: at most one each interval, in one database call, so it holds with several
   * processes
   * returns { status: 200, value } when it can be sent now, 409 when one was sent less than EmailInterval ago, 404
   * when the user has no auth record, or { status, error }
   */
  putEmailTimestamp: async (config, username, emailType, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const field = `emailTimestamps.${emailType}`;
    const now = new Date();
    const sentBefore = new Date(now.getTime() - UsersAuthConstants.EmailInterval * 1000).toISOString();
    const options = { filter: { $or: [{ [field]: { $exists: false } }, { [field]: { $lt: sentBefore } }] } };
    const projection = { _id: 0, id: 1 };
    return await DbOpsUtils.put(config, username, { [field]: now.toISOString() }, projection, _ctx, options);
  },

  /**
   * check reset token is valid: a valid jwt made for a reset (not a session), and its link is still valid (not used,
   * not replaced by a newer link, not ended by a password change)
   * config: { serviceName }
   * objInfo: { token }
   * returns { status, value: { purpose, username, userID, linkID } } or { status, error }
   */
  validateResetToken: async (config, objInfo, _ctx) => {
    // validate jwt
    const r = JwtUtils.validateJwt(objInfo.token, Private.Issuer, _ctx);
    if (r.error) {
      return r;
    }

    // check purpose is a reset type
    const resetTypes = Object.values(UsersAuthConstants.ResetTokenType);
    if (!resetTypes.includes(r.value.purpose)) {
      return Private.invalidToken('Not a reset token');
    }

    // check the record of the link
    const rLink = await UsersAuthSessionsService.check(r.value, _ctx);
    if (rLink.error) {
      return rLink;
    }

    // success (the id of the record, to use the link)
    const value = { purpose: r.value.purpose, username: r.value.username, userID: r.value.userID };

    return { status: 200, value: { ...value, linkID: rLink.value.id } };
  },

  /**
   * check reset token is valid
   * config: { serviceName }
   * objInfo: { password }
   */
  putResetPassword: async (config, username, objInfo, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // hash password with new salt
    const passwordPut = await Private.hashNewPassword(objInfo.password, _ctx);

    // put
    const r = await DbOpsUtils.put(config, username /*id*/, passwordPut, projection, _ctx);
    if (r.error) {
      return r;
    }

    // success
    return BaseServiceUtils.getProjectedResponse(r, projection, _ctx);
  },

  /**
   * send email
   * config: { serviceName }
   * args: { token, resetType, emailType, language } language: of the email and of the page of its link (an unknown one:
   *   English)
   * returns { status, value } or { status, error } (the email could not be delivered to the mail server)
   */
  sendEmail: async (config, username, args, _ctx) => {
    // { serviceName, collection, notifications.projection }
    await Private.setupConfig(config, _ctx);

    const uiUrl = process.env.SMALL_UI_URL;
    let emailArgs = {
      user: username, // the email of the recipient ("Hi {user}")
      school: _ctx.tenantName || _ctx.tenantID,
      appUrl: uiUrl,
    };

    // the link opens the page of the UI for its purpose: an invitation sets up the account (setup-account), a reset
    // sets the password (reset-password); the token is in the fragment (after #), which the browser never sends to a
    // server, so it is not in the logs or the history of a server; the page opens in the language of the email
    if (args.resetType != null) {
      const page =
        args.resetType === UsersAuthConstants.ResetTokenType.SetupAccount ? 'setup-account' : 'reset-password';
      const token = encodeURIComponent(args.token);
      const lang = encodeURIComponent(args.language);
      emailArgs.resetUrl = `${uiUrl}/${page}#token=${token}&lang=${lang}`;
    }

    // the email in its language (an unknown one: English)
    const emailTemplates = TranslationsUtils.email(args.emailType, _ctx, emailArgs);
    const email = emailTemplates[args.language] || emailTemplates['en'];

    // send email (the result tells if it was delivered to the mail server)
    return await EmailsUtils.sendEmail(username, email.subject, email.email, _ctx);
  },
};

module.exports = {
  ...Public,
  Constants: UsersAuthConstants,
};
