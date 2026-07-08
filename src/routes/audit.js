"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { listAuditLog } = require("../controllers/auditController");

const router = Router();
router.use(authenticate);

router.get("/", requirePermission("audit.view"), listAuditLog);

module.exports = router;
