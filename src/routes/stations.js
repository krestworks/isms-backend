"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const {
  listStations, createStation, getStation, updateStation,
  deleteStation, restoreStation, purgeStation,
  getStationModules, updateStationModule,
} = require("../controllers/stationsController");

const router = Router();

router.use(authenticate);

router.get(    "/",                       listStations);
router.post(   "/",                       requirePermission("stations.create"),  createStation);
router.get(    "/:id",                    getStation);
router.put(    "/:id",                    requirePermission("stations.manage"),  updateStation);
router.delete( "/:id",                    requirePermission("stations.manage"),  deleteStation);
router.post(   "/:id/restore",            requirePermission("stations.manage"),  restoreStation);
router.delete( "/:id/purge",              requirePermission("stations.manage"),  purgeStation);
router.get(    "/:id/modules",            getStationModules);                                    // auth only — controller enforces own-station for non-admins
router.put(    "/:id/modules/:module",    requirePermission("stations.manage"),  updateStationModule);

module.exports = router;
