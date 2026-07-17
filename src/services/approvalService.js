"use strict";
/**
 * Generic two-person approval engine for sensitive/destructive actions.
 *
 * A "Tier 1" action (see the deletion audit in project memory) is registered
 * once here with a plain async `execute(entityId)` function — usually an
 * extracted "core" function that already existed inline in a controller's
 * void/delete handler. Requesting the action creates a pending
 * ApprovalRequest instead of running it; a DIFFERENT user must approve it
 * before `execute` actually runs.
 *
 * The registry is keyed by `entityType` (e.g. "FuelTank"), NOT by permission
 * code — several distinct actions often share one permission code (fuel's
 * tank/pump/product deletes are all gated by "fuel.tanks.edit"), so the
 * permission code alone isn't a unique registry key. Each registration still
 * carries its permission code (`actionKey`) separately, used for the
 * approve/reject-time `hasPermission` check and stored on the ApprovalRequest
 * row for audit purposes.
 */
const prisma = require("../config/prisma");
const { hasPermission } = require("./permissionService");
const { notify } = require("./notificationService");

const registry = new Map(); // entityType -> { module, actionKey, label, execute(entityId) }

/**
 * Register a Tier-1 action.
 * @param {string} entityType - unique registry key, e.g. "FuelTank"
 * @param {object} opts
 * @param {string} opts.module - "fuel" | "lpg" | ...
 * @param {string} opts.actionKey - the permission code that already gates this action
 * @param {string} opts.label - human-readable action description, e.g. "Delete fuel tank"
 * @param {(entityId: string) => Promise<any>} opts.execute
 */
function register(entityType, { module, actionKey, label, execute }) {
  registry.set(entityType, { module, actionKey, label: label || `${entityType} action`, execute });
}

function getRegistration(entityType) {
  return registry.get(entityType);
}

async function getUserName(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  return user?.name || "Unknown user";
}

async function writeAudit({ userId, action, subject, detail, module, entityType, entityId }) {
  try {
    await prisma.auditLog.create({
      data: { userId, action, subject, detail, module, entityType, entityId },
    });
  } catch (_) { /* never let audit logging break the main flow */ }
}

/** Requests a registered action. Does NOT execute it — creates a pending approval. */
async function createRequest({ entityType, entityId, stationId, accountId, reason, userId }) {
  const reg = getRegistration(entityType);
  if (!reg) throw Object.assign(new Error(`Unknown approval action for entity type: ${entityType}`), { status: 400 });

  const requestedByName = await getUserName(userId);
  const request = await prisma.approvalRequest.create({
    data: {
      module: reg.module, actionKey: reg.actionKey, entityType, entityId,
      stationId: stationId || null, accountId: accountId || null, reason: reason || null,
      requestedBy: userId, requestedByName,
    },
  });

  await writeAudit({
    userId, action: "approval_requested", subject: `${entityType}:${entityId}`,
    detail: `${requestedByName} requested "${reg.label}" on ${entityType} ${entityId}${reason ? ` — ${reason}` : ""}`,
    module: reg.module, entityType, entityId,
  });

  return request;
}

/** Approves a pending request as a DIFFERENT user than the requester, then executes it. */
async function approveRequest(id, { userId }) {
  const request = await prisma.approvalRequest.findUnique({ where: { id } });
  if (!request) throw Object.assign(new Error("Approval request not found"), { status: 404 });
  if (request.status !== "pending") throw Object.assign(new Error(`Request is already ${request.status}`), { status: 409 });
  if (request.requestedBy === userId) throw Object.assign(new Error("You cannot approve your own request — a different user must approve it"), { status: 403 });

  const reg = getRegistration(request.entityType);
  if (!reg) throw Object.assign(new Error(`Unknown approval action for entity type: ${request.entityType}`), { status: 500 });

  const allowed = await hasPermission(userId, request.stationId || "global", reg.actionKey);
  if (!allowed) throw Object.assign(new Error("You do not have permission to approve this action"), { status: 403 });

  const approvedByName = await getUserName(userId);
  const result = await reg.execute(request.entityId);

  const updated = await prisma.approvalRequest.update({
    where: { id },
    data: { status: "approved", approvedBy: userId, approvedByName, approvedAt: new Date() },
  });

  await writeAudit({
    userId, action: "approval_approved", subject: `${request.entityType}:${request.entityId}`,
    detail: `${approvedByName} approved "${reg.label}" on ${request.entityType} ${request.entityId} (requested by ${request.requestedByName})`,
    module: reg.module, entityType: request.entityType, entityId: request.entityId,
  });

  if (request.requestedBy) {
    await notify(request.requestedBy, {
      type: "approval_approved",
      title: "Request approved",
      message: `Your request to "${reg.label}" has been approved by ${approvedByName}.`,
      link: null,
    });
  }

  return { request: updated, result };
}

/** Rejects a pending request as a DIFFERENT user than the requester. Nothing executes. */
async function rejectRequest(id, { userId, reason }) {
  const request = await prisma.approvalRequest.findUnique({ where: { id } });
  if (!request) throw Object.assign(new Error("Approval request not found"), { status: 404 });
  if (request.status !== "pending") throw Object.assign(new Error(`Request is already ${request.status}`), { status: 409 });
  if (request.requestedBy === userId) throw Object.assign(new Error("You cannot reject your own request"), { status: 403 });

  const reg = getRegistration(request.entityType);
  const allowed = await hasPermission(userId, request.stationId || "global", request.actionKey);
  if (!allowed) throw Object.assign(new Error("You do not have permission to review this action"), { status: 403 });

  const approvedByName = await getUserName(userId);
  const updated = await prisma.approvalRequest.update({
    where: { id },
    data: { status: "rejected", approvedBy: userId, approvedByName, approvedAt: new Date(), rejectionReason: reason || null },
  });

  await writeAudit({
    userId, action: "approval_rejected", subject: `${request.entityType}:${request.entityId}`,
    detail: `${approvedByName} rejected "${reg?.label ?? request.actionKey}" on ${request.entityId} (requested by ${request.requestedByName})${reason ? ` — ${reason}` : ""}`,
    module: reg?.module ?? request.module, entityType: request.entityType, entityId: request.entityId,
  });

  if (request.requestedBy) {
    await notify(request.requestedBy, {
      type: "approval_rejected",
      title: "Request rejected",
      message: `Your request to "${reg?.label ?? request.actionKey}" was rejected by ${approvedByName}.${reason ? ` Reason: ${reason}` : ""}`,
      link: null,
    });
  }

  return updated;
}

/** Lists pending requests a user could act on: they have the action's permission and did NOT request it themselves. */
async function listActionable({ userId, module }) {
  const where = { status: "pending" };
  if (module) where.module = module;
  const requests = await prisma.approvalRequest.findMany({ where, orderBy: { requestedAt: "desc" } });

  const actionable = [];
  for (const r of requests) {
    if (r.requestedBy === userId) continue;
    if (await hasPermission(userId, r.stationId || "global", r.actionKey)) actionable.push(attachLabel(r));
  }
  return actionable;
}

async function listMine({ userId, module, status }) {
  const where = { requestedBy: userId };
  if (module) where.module = module;
  if (status) where.status = status;
  const requests = await prisma.approvalRequest.findMany({ where, orderBy: { requestedAt: "desc" } });
  return requests.map(attachLabel);
}

function attachLabel(request) {
  const reg = getRegistration(request.entityType);
  return { ...request, label: reg?.label || request.actionKey };
}

/** Returns the entityIds with a pending request for a given entityType — used by list views to badge "Pending Deletion".
 *  Scoped by accountId (the tenant boundary — works even for account-wide entities with a null stationId);
 *  `accountId: null` means unrestricted (SuperAdmin). */
async function listPendingEntityIds({ entityType, accountId }) {
  const where = { entityType, status: "pending" };
  if (accountId) where.accountId = accountId;
  const requests = await prisma.approvalRequest.findMany({ where, select: { entityId: true } });
  return requests.map(r => r.entityId);
}

module.exports = { register, getRegistration, createRequest, approveRequest, rejectRequest, listActionable, listMine, listPendingEntityIds };
