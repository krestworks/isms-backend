"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requestAction } = require("../controllers/approvalsController");
const c = require("../controllers/settingsController");

const router = Router();
router.use(authenticate);

// Station config (business details, vat global config, etc.)
router.get("/config/:section",  requirePermission("settings.view"),              c.getConfig);
router.put("/config/:section",  requirePermission("settings.station.configure"), c.setConfig);

// VAT rate schedule
router.get("/vat-rates",        requirePermission("settings.view"), c.listVatRates);
router.post("/vat-rates",       requirePermission("settings.edit"), c.createVatRate);
router.put("/vat-rates/:id",    requirePermission("settings.edit"), c.updateVatRate);
router.delete("/vat-rates/:id", requirePermission("settings.edit"), requestAction("VatRate"));

module.exports = router;
