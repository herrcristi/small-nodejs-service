/**
 * Router
 */

const express = require('express');

const CacheConstants = require('./cache.constants.js');
const CacheController = require('./cache.controller.js');

const router = express.Router();

/**
 * Internal (the cache has no public route)
 */
router.route(`${CacheConstants.ApiPathInternal}/notifications`).post(CacheController.notification);
router.route(`${CacheConstants.ApiPathInternal}/:serviceName/read`).post(CacheController.getAllByIDs);
router.route(`${CacheConstants.ApiPathInternal}/:serviceName`).put(CacheController.put);

module.exports = router;
