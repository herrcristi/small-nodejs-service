/**
 * Resync controller
 */

const CommonUtils = require('../../core/utils/common.utils.js');
const RestMessagesUtils = require('../../core/utils/rest-messages.utils.js');

const ResyncConstants = require('./resync.constants.js');
const ResyncService = require('./resync.service.js');
const ResyncReferencesService = require('./resync.references.service.js');

/**
 * controller functions called from router
 */
const Public = {
  /**
   * resync all the references of all the schools (a portal admin): it answers before the work, with its job
   */
  startResyncAllSchools: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = ResyncConstants.ServiceName;

    try {
      console.log(`\n${_ctx.serviceName}: Resync all the schools called`);

      // resync all the schools
      const r = await ResyncService.startResyncAllSchools(_ctx);
      if (r.error) {
        const message = await RestMessagesUtils.statusError(r.status, r.error, _ctx);
        return res.status(r.status).json(message);
      }

      res.status(r.status).json(r.value);
    } catch (e) {
      const message = await RestMessagesUtils.exception(e, _ctx);
      return res.status(500).json(message);
    } finally {
      res.end();
    }
  },

  /**
   * resync all the references of a school (a portal admin): it answers before the work, with its job
   */
  resyncOneSchool: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = ResyncConstants.ServiceName;

    try {
      console.log(
        `\n${_ctx.serviceName}: Resync one school called, param ${JSON.stringify(
          CommonUtils.protectData(req.params),
          null,
          2
        )}`
      );

      // resync one school
      const r = await ResyncService.resyncOneSchool(req.params.id, _ctx);
      if (r.error) {
        const message = await RestMessagesUtils.statusError(r.status, r.error, _ctx);
        return res.status(r.status).json(message);
      }

      res.status(r.status).json(r.value);
    } catch (e) {
      const message = await RestMessagesUtils.exception(e, _ctx);
      return res.status(500).json(message);
    } finally {
      res.end();
    }
  },

  /**
   * post (internal): called by the service that has a change, when a subscriber did not get its notification
   */
  post: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = ResyncConstants.ServiceName;

    try {
      console.log(
        `\n${_ctx.serviceName}: Post called, body ${JSON.stringify(
          CommonUtils.protectData(req.body),
          CommonUtils.stringifyList,
          2
        )}`
      );

      // post
      const r = await ResyncService.post(req.body, _ctx);
      if (r.error) {
        const message = await RestMessagesUtils.statusError(r.status, r.error, _ctx);
        return res.status(r.status).json(message);
      }

      res.status(r.status).json(r.value);
    } catch (e) {
      const message = await RestMessagesUtils.exception(e, _ctx);
      return res.status(500).json(message);
    } finally {
      res.end();
    }
  },

  /**
   * notification (internal): called by the schools service when a school was deleted
   */
  notification: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = ResyncConstants.ServiceName;

    try {
      console.log(
        `\n${_ctx.serviceName}: Notification called, body ${JSON.stringify(
          CommonUtils.protectData(req.body),
          CommonUtils.stringifyList,
          2
        )}`
      );

      // notification
      const r = await ResyncReferencesService.notification(req.body, _ctx);
      if (r.error) {
        const message = await RestMessagesUtils.statusError(r.status, r.error, _ctx);
        return res.status(r.status).json(message);
      }

      res.status(r.status).json(r.value);
    } catch (e) {
      const message = await RestMessagesUtils.exception(e, _ctx);
      return res.status(500).json(message);
    } finally {
      res.end();
    }
  },
};

module.exports = { ...Public };
