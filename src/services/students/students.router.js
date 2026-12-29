/**
 * Router
 */

const express = require('express');

const StudentsConstants = require('./students.constants.js');
const StudentsController = require('./students.controller.js');

const router = express.Router();

/**
 * Students
 */
router.route(`${StudentsConstants.ApiPath}`).get(StudentsController.getAll);
router.route(`${StudentsConstants.ApiPath}/:id`).get(StudentsController.getOne);

router.route(`${StudentsConstants.ApiPath}/:id`).delete(StudentsController.delete);
router.route(`${StudentsConstants.ApiPath}/:id`).put(StudentsController.put);
router.route(`${StudentsConstants.ApiPath}/:id`).patch(StudentsController.patch);

/**
 * Internal
 */
router.route(`${StudentsConstants.ApiPathInternal}/get-by-ids`).post(StudentsController.getAllByIDs); // called from the other services
router.route(`${StudentsConstants.ApiPathInternal}/notifications`).post(StudentsController.notification);
router.route(`${StudentsConstants.ApiPathInternal}/resync`).post(StudentsController.resync); // called from resync
router.route(`${StudentsConstants.ApiPathInternal}/relink-traces`).post(StudentsController.relinkTraces); // called from the invite

module.exports = router;
