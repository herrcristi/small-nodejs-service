/**
 * Router
 */

const express = require('express');

const AdminsConstants = require('./admins.constants.js');
const AdminsController = require('./admins.controller.js');

const router = express.Router();

/**
 * Admins
 */
router.route(`${AdminsConstants.ApiPath}`).get(AdminsController.getAll);
router.route(`${AdminsConstants.ApiPath}/:id`).get(AdminsController.getOne);

router.route(`${AdminsConstants.ApiPath}/:id`).delete(AdminsController.delete);
router.route(`${AdminsConstants.ApiPath}/:id`).put(AdminsController.put);
router.route(`${AdminsConstants.ApiPath}/:id`).patch(AdminsController.patch);

/**
 * Internal
 */
router.route(`${AdminsConstants.ApiPathInternal}/get-by-ids`).post(AdminsController.getAllByIDs); // called from the other services
router.route(`${AdminsConstants.ApiPathInternal}/notifications`).post(AdminsController.notification);
router.route(`${AdminsConstants.ApiPathInternal}/resync`).post(AdminsController.resync); // called from resync
router.route(`${AdminsConstants.ApiPathInternal}/relink-traces`).post(AdminsController.relinkTraces); // called from the invite

module.exports = router;
