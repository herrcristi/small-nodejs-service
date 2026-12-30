/**
 * Router
 */

const express = require('express');

const ResyncConstants = require('./resync.constants.js');
const ResyncController = require('./resync.controller.js');

const router = express.Router();

/**
 * Resync
 */
router.route(`${ResyncConstants.ApiPath}`).post(ResyncController.startResyncAllSchools); // called from the UI: the resync of all the schools

router.route(`${ResyncConstants.ApiPath}/:id`).post(ResyncController.resyncOneSchool); // called from the UI: the resync of a school

/**
 * Internal
 */
router.route(`${ResyncConstants.ApiPathInternal}`).post(ResyncController.post); // called from the services whose notification failed

router.route(`${ResyncConstants.ApiPathInternal}/notifications`).post(ResyncController.notification); // called from schools

module.exports = router;
