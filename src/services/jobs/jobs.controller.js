/**
 * Jobs controller
 */

const CommonUtils = require('../../core/utils/common.utils.js');
const RestApiUtils = require('../../core/utils/rest-api.utils.js');
const RestMessagesUtils = require('../../core/utils/rest-messages.utils.js');

const JobsConstants = require('./jobs.constants.js');
const JobsService = require('./jobs.service.js');
const JobsReferencesService = require('./jobs.references.service.js');

/**
 * controller functions called from router
 */
const Public = {
  /**
   * get all
   */
  getAll: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      console.log(
        `\n${_ctx.serviceName}: Get all called, query ${JSON.stringify(
          CommonUtils.protectData(req.query),
          CommonUtils.stringifyFilter,
          2
        )}`
      );

      // get all (a call of another service: with the options of its read)
      const r = await JobsService.getAllForReq(req, _ctx, req.s2sOptions);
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
   * get one
   */
  getOne: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      console.log(
        `\n${_ctx.serviceName}: Get one called, param ${JSON.stringify(CommonUtils.protectData(req.params), null, 2)}`
      );
      const objID = req.params.id;
      // projection
      const rf = await RestApiUtils.buildFilterFromReq(req, null /*no schema*/, _ctx);
      if (rf.error) {
        const message = await RestMessagesUtils.statusError(rf.status, rf.error, _ctx);
        return res.status(rf.status).json(message);
      }

      // get
      const r = await JobsService.getOne(objID, rf.value.projection, _ctx);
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
   * post
   */
  post: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      console.log(
        `\n${_ctx.serviceName}: Post called, body ${JSON.stringify(
          CommonUtils.protectData(req.body),
          CommonUtils.stringifyList,
          2
        )}`
      );

      // post
      const r = await JobsService.post(req.body, _ctx);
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
   * put (only the services): the progress, the state, the texts of a job or of an inner job
   */
  put: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      const objID = req.params.id;
      console.log(
        `\n${_ctx.serviceName}: Put called, param ${JSON.stringify(
          CommonUtils.protectData(req.params)
        )}, body ${JSON.stringify(CommonUtils.protectData(req.body), CommonUtils.stringifyList, 2)}`
      );

      // put
      const r = await JobsService.put(objID, req.body, _ctx);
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
   * patch (only the services)
   */
  patch: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      const objID = req.params.id;
      console.log(
        `\n${_ctx.serviceName}: Patch called, param ${JSON.stringify(
          CommonUtils.protectData(req.params)
        )}, body ${JSON.stringify(CommonUtils.protectData(req.body), CommonUtils.stringifyList, 2)}`
      );

      // patch
      const r = await JobsService.patch(objID, req.body, _ctx);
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
   * put state (the admins of the school; the portal admins in the Portal School): cancel a job
   */
  putState: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      const objID = req.params.id;
      console.log(
        `\n${_ctx.serviceName}: Put state called, param ${JSON.stringify(
          CommonUtils.protectData(req.params)
        )}, body ${JSON.stringify(CommonUtils.protectData(req.body), CommonUtils.stringifyList, 2)}`
      );

      // put
      const r = await JobsService.putState(objID, req.body, _ctx);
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
   * patch state (the admins of the school; the portal admins in the Portal School): cancel a job
   */
  patchState: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      const objID = req.params.id;
      console.log(
        `\n${_ctx.serviceName}: Patch state called, param ${JSON.stringify(
          CommonUtils.protectData(req.params)
        )}, body ${JSON.stringify(CommonUtils.protectData(req.body), CommonUtils.stringifyList, 2)}`
      );

      // patch
      const r = await JobsService.patchState(objID, req.body, _ctx);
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
   * notification
   */
  notification: async (req, res, next) => {
    let _ctx = req._ctx;
    _ctx.serviceName = JobsConstants.ServiceName;

    try {
      console.log(
        `\n${_ctx.serviceName}: Notification called, body ${JSON.stringify(
          CommonUtils.protectData(req.body),
          CommonUtils.stringifyList,
          2
        )}`
      );

      // notification
      const r = await JobsReferencesService.notification(req.body, _ctx);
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
