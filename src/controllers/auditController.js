"use strict";
const prisma = require("../config/prisma");

// ── GET /audit?module=fuel&entityType=&entityId=&limit= ───────────────────────
// Per-module audit/history trail. Scoped to the caller's account so one
// tenant can never see another tenant's audit rows.

async function listAuditLog(req, res, next) {
  try {
    const { module, entityType, entityId } = req.query;
    if (!module) {
      return res.status(400).json({ success: false, message: "module is required" });
    }

    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));

    const where = { module };
    if (entityType) where.entityType = entityType;
    if (entityId) where.entityId = entityId;
    if (req.user.accountId) where.user = { accountId: req.user.accountId };

    const rows = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      include: { user: { select: { id: true, name: true, email: true } } },
    });

    res.json({ success: true, data: rows });
  } catch (err) {
    next(err);
  }
}

module.exports = { listAuditLog };
