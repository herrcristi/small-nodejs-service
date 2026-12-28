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
router.route(`${JobsConstants.ApiPath}/:id/state`).put(JobsController.putState); // cancel a job
router.route(`${JobsConstants.ApiPath}/:id/state`).patch(JobsController.patchState); // cancel a job

/**
 * Internal: only the services create the jobs and update them
 */
router.route(`${JobsConstants.ApiPathInternal}`).post(JobsController.post);
// the id of a job or of an inner job
router.route(`${JobsConstants.ApiPathInternal}/:id`).put(JobsController.put);
router.route(`${JobsConstants.ApiPathInternal}/:id`).patch(JobsController.patch);

router.route(`${JobsConstants.ApiPathInternal}/notifications`).post(JobsController.notification);

module.exports = router;
