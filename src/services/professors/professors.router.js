/**
 * Router
 */

const express = require('express');

const ProfessorsConstants = require('./professors.constants.js');
const ProfessorsController = require('./professors.controller.js');

const router = express.Router();

/**
 * Professors
 */
router.route(`${ProfessorsConstants.ApiPath}`).get(ProfessorsController.getAll);
router.route(`${ProfessorsConstants.ApiPath}/:id`).get(ProfessorsController.getOne);

router.route(`${ProfessorsConstants.ApiPath}/:id`).delete(ProfessorsController.delete);
router.route(`${ProfessorsConstants.ApiPath}/:id`).put(ProfessorsController.put);
router.route(`${ProfessorsConstants.ApiPath}/:id`).patch(ProfessorsController.patch);

/**
 * Internal
 */
router.route(`${ProfessorsConstants.ApiPathInternal}/get-by-ids`).post(ProfessorsController.getAllByIDs); // called from the other services
router.route(`${ProfessorsConstants.ApiPathInternal}/notifications`).post(ProfessorsController.notification);
router.route(`${ProfessorsConstants.ApiPathInternal}/resync`).post(ProfessorsController.resync); // called from resync
router.route(`${ProfessorsConstants.ApiPathInternal}/relink-traces`).post(ProfessorsController.relinkTraces); // called from the invite

module.exports = router;
