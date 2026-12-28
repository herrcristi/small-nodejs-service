/**
 * Router
 */

const express = require('express');

const JobsConstants = require('./jobs.constants.js');
const JobsController = require('./jobs.controller.js');

const router = express.Router();

/**
 * Jobs
 */
router.route(`${JobsConstants.ApiPath}`).get(JobsController.getAll);
router.route(`${JobsConstants.ApiPath}/:id`).get(JobsController.getOne);

/**
 * Internal: only the services create the jobs and update them
 */
router.route(`${JobsConstants.ApiPathInternal}`).post(JobsController.post);
router.route(`${JobsConstants.ApiPathInternal}/:id/state`).put(JobsController.putState); // ends a job: cancelled, failed
router.route(`${JobsConstants.ApiPathInternal}/:id/progress`).put(JobsController.putProgress); // the id of an inner job

router.route(`${JobsConstants.ApiPathInternal}/notifications`).post(JobsController.notification);

module.exports = router;
