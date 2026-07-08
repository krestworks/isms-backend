"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const c = require("../controllers/reportsController");

const router = Router();
router.use(authenticate);

// Templates
router.get("/templates",        requirePermission("reports.templates.view"),   c.listTemplates);
router.post("/templates",       requirePermission("reports.templates.manage"), c.createTemplate);
router.put("/templates/:id",    requirePermission("reports.templates.manage"), c.updateTemplate);
router.delete("/templates/:id", requirePermission("reports.templates.manage"), c.deleteTemplate);

// Generated reports (also serves as export history when format != null)
router.get("/generated",        requirePermission("reports.generated.view"),   c.listReports);
router.post("/generated",       requirePermission("reports.generated.create"), c.createReport);
router.put("/generated/:id",    requirePermission("reports.generated.create"), c.updateReport);
router.delete("/generated/:id", requirePermission("reports.generated.create"), c.deleteReport);

// Scheduled reports
router.get("/scheduled",        requirePermission("reports.scheduled.view"),   c.listScheduled);
router.post("/scheduled",       requirePermission("reports.scheduled.manage"), c.createScheduled);
router.put("/scheduled/:id",    requirePermission("reports.scheduled.manage"), c.updateScheduled);
router.delete("/scheduled/:id", requirePermission("reports.scheduled.manage"), c.deleteScheduled);

// Custom report builder
router.post("/build", requirePermission("reports.generated.create"), c.buildReport);

module.exports = router;
