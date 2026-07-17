"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const c = require("../controllers/approvalsController");

const router = Router();
router.use(authenticate);

// Permission checks are dynamic here (based on each request's actionKey),
// so they're enforced inside the controller/service rather than via a
// static requirePermission(code) at the route level.
router.get("/",              c.list);
router.get("/pending-ids",   c.pendingIds);
router.post("/:id/approve",  c.approve);
router.post("/:id/reject",   c.reject);

module.exports = router;
