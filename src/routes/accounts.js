"use strict";
const { Router } = require("express");
const { authenticate }    = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const {
  listAccounts,
  createAccount,
  getAccount,
  updateAccount,
  updateAccountStatus,
  resendAdminInvite,
} = require("../controllers/accountsController");

const router = Router();

router.use(authenticate);

// All account management is SuperAdmin-gated
router.get(  "/",                    requirePermission("accounts.view"),   listAccounts);
router.post( "/",                    requirePermission("accounts.create"), createAccount);
router.get(  "/:id",                 requirePermission("accounts.view"),   getAccount);
router.put(  "/:id",                 requirePermission("accounts.manage"), updateAccount);
router.put(  "/:id/status",          requirePermission("accounts.manage"), updateAccountStatus);
router.post( "/:id/resend-invite",   requirePermission("accounts.manage"), resendAdminInvite);

module.exports = router;
