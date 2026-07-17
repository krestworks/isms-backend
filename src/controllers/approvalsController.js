"use strict";
const approvalService = require("../services/approvalService");

const ok  = (res, data, status = 200) => res.status(status).json({ success: true, data });
const err = (res, message, status = 500) => res.status(status).json({ success: false, message });

/**
 * Factory used by route files to turn an existing DELETE/void route into a
 * request-for-approval route. `entityType` must match a key registered in
 * approvalRegistrations.js (e.g. "FuelTank") — the route-level
 * `requirePermission` gate is unchanged, it now gates *requesting* rather
 * than *executing*.
 */
function requestAction(entityType) {
  return async (req, res) => {
    try {
      const stationId = req.headers["x-station-id"] && req.headers["x-station-id"] !== "global"
        ? req.headers["x-station-id"] : null;
      const request = await approvalService.createRequest({
        entityType,
        entityId: req.params.id,
        stationId,
        accountId: req.user.accountId || null,
        reason: req.body?.reason,
        userId: req.user.sub,
      });
      res.status(202).json({ success: true, message: "Approval requested — a different user must approve this before it takes effect", data: request });
    } catch (e) { err(res, e.message, e.status || 500); }
  };
}

// GET /approvals?scope=actionable|mine&module=&status=
async function list(req, res) {
  try {
    const { scope = "actionable", module, status } = req.query;
    const data = scope === "mine"
      ? await approvalService.listMine({ userId: req.user.sub, module, status })
      : await approvalService.listActionable({ userId: req.user.sub, module });
    ok(res, data);
  } catch (e) { err(res, e.message, e.status || 500); }
}

// GET /approvals/pending-ids?entityType=FuelTank — entityIds with a pending delete request, for list-view badges.
// Scoped to the caller's own account — this is the tenant boundary, not station (account-wide entities
// like Payroll/Role/Client are requested with a null stationId, so station-only scoping would leak them).
async function pendingIds(req, res) {
  try {
    const { entityType } = req.query;
    if (!entityType) return err(res, "entityType required", 400);
    const ids = await approvalService.listPendingEntityIds({ entityType, accountId: req.user.accountId || null });
    ok(res, ids);
  } catch (e) { err(res, e.message, e.status || 500); }
}

async function approve(req, res) {
  try {
    const { request, result } = await approvalService.approveRequest(req.params.id, { userId: req.user.sub });
    ok(res, { request, result });
  } catch (e) { err(res, e.message, e.status || 500); }
}

async function reject(req, res) {
  try {
    const data = await approvalService.rejectRequest(req.params.id, { userId: req.user.sub, reason: req.body?.reason });
    ok(res, data);
  } catch (e) { err(res, e.message, e.status || 500); }
}

module.exports = { requestAction, list, pendingIds, approve, reject };
