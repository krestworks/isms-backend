"use strict";
const prisma = require("../config/prisma");
const { hasPermission } = require("../services/permissionService");

/**
 * Returns all station IDs belonging to the given accountId.
 * Returns null when accountId is falsy (SuperAdmin — unrestricted).
 */
async function getAccountStationIds(accountId) {
  if (!accountId) return null;
  const stations = await prisma.station.findMany({
    where: { accountId, deletedAt: null },
    select: { id: true },
  });
  return stations.map(s => s.id);
}

/**
 * Resolves the active station ID for the current request.
 *
 * Admin (has "stations.view" permission):
 *   Returns the x-station-id header value (validated to belong to the user's
 *   account), or null (cross-station for list ops).
 *
 * All other roles:
 *   Returns user.homeLocation — which is stored as a station ID.
 *   Returns null if the user has no home station assigned.
 */
async function resolveStation(req) {
  const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
  if (isAdmin) {
    const h = req.headers["x-station-id"];
    if (!h || h === "global") return null;
    // Validate the requested station belongs to this admin's account
    const accountId = req.user.accountId;
    if (accountId) {
      const station = await prisma.station.findFirst({
        where: { id: h, accountId },
        select: { id: true },
      });
      return station?.id ?? null;
    }
    return h; // SuperAdmin has no accountId — allow any station
  }
  const u = await prisma.user.findUnique({
    where: { id: req.user.sub },
    select: { homeLocation: true },
  });
  return u?.homeLocation ?? null;
}

/**
 * Express middleware — attaches req.stationId and req.isAdmin after authentication.
 * Apply after authenticate() on any router that needs station context.
 */
async function attachStation(req, res, next) {
  try {
    req.isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (req.isAdmin) {
      const h = req.headers["x-station-id"];
      req.stationId = h && h !== "global" ? h : null;
    } else {
      const u = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { homeLocation: true },
      });
      req.stationId = u?.homeLocation ?? null;
    }
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Like attachStation but rejects the request when no station can be resolved.
 * Use on write operations where a definite station context is mandatory.
 */
function requireStation(req, res, next) {
  attachStation(req, res, () => {
    if (!req.stationId) {
      return res.status(422).json({
        success: false,
        message:
          "Station context required. Admins: send x-station-id header. " +
          "All others: your account must have a home station assigned.",
      });
    }
    next();
  });
}

/**
 * Returns true when the requesting user may access data belonging to targetStationId.
 * Assumes req.isAdmin has already been set (call attachStation or resolveStation first).
 */
async function canAccessStation(req, targetStationId) {
  const isAdmin = req.isAdmin !== undefined
    ? req.isAdmin
    : await hasPermission(req.user.sub, "global", "stations.view");

  if (isAdmin) {
    const accountId = req.user.accountId;
    if (!accountId) return true; // SuperAdmin — unrestricted
    const station = await prisma.station.findFirst({
      where: { id: targetStationId, accountId },
      select: { id: true },
    });
    return !!station;
  }

  const u = await prisma.user.findUnique({
    where: { id: req.user.sub },
    select: { homeLocation: true },
  });
  return u?.homeLocation === targetStationId;
}

/**
 * Build a Prisma WHERE fragment that scopes a query to the correct station(s).
 *
 * If a specific station was resolved → { stationId }
 * If no station but has accountId   → { stationId: { in: <all account stations> } }
 * SuperAdmin (no accountId)         → {} (unrestricted)
 *
 * Pass includeGlobal = true to also match records where stationId === "global"
 * (used for leave types, holidays, and other system-wide records).
 */
async function stationScopeWhere(req, { includeGlobal = false } = {}) {
  const stationId = await resolveStation(req);
  const accountId = req.user?.accountId ?? null;

  if (stationId) {
    return includeGlobal
      ? { OR: [{ stationId }, { stationId: "global" }] }
      : { stationId };
  }

  if (accountId) {
    const ids = await getAccountStationIds(accountId);
    if (ids && ids.length > 0) {
      return includeGlobal
        ? { OR: [{ stationId: { in: ids } }, { stationId: "global" }] }
        : { stationId: { in: ids } };
    }
    // Account exists but has no stations — return impossible filter to return 0 rows
    return { stationId: "__none__" };
  }

  // SuperAdmin — no filter
  return {};
}

module.exports = { resolveStation, attachStation, requireStation, canAccessStation, getAccountStationIds, stationScopeWhere };
