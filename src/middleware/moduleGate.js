"use strict";
const prisma = require("../config/prisma");
const { resolveStation } = require("./station");
const { hasPermission } = require("../services/permissionService");

const MODULE_LABELS = {
  fuel: "Fuel", lpg: "LPG", water: "Water", carwash: "Car Wash",
  auto: "Automotive", pos: "Business/POS", finance: "Finance", compliance: "Compliance",
};

/**
 * Blocks access to a business module's routes when it's disabled for the
 * current station (Settings → HR Setup → Station Modules). Previously the
 * enable/disable toggle only affected whether the frontend *showed* the
 * module (sidebar/dashboard) — RouteGuard only checked RBAC permission, not
 * module enablement, and nothing on the backend checked it at all, so a
 * disabled module's API routes worked exactly as if it were enabled (direct
 * URL nav, bookmarks, or just calling the API directly all bypassed it).
 *
 * Global admins (stations.view) bypass this, matching the frontend's
 * existing useStationModuleFilter precedent — they need to be able to reach
 * a freshly created station to turn modules on in the first place.
 */
function requireModuleEnabled(moduleName) {
  return async function moduleGate(req, res, next) {
    try {
      const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
      if (isAdmin) return next();

      const stationId = await resolveStation(req);
      if (!stationId) return next(); // no station context — downstream checks handle this case

      const row = await prisma.stationModule.findUnique({
        where: { stationId_module: { stationId, module: moduleName } },
      });
      const isEnabled = row?.isEnabled ?? (moduleName === "hr");
      if (!isEnabled) {
        return res.status(403).json({
          success: false,
          message: `The ${MODULE_LABELS[moduleName] || moduleName} module is not enabled for this station. Ask an Admin to enable it in HR Setup → Station Modules.`,
          code: "MODULE_DISABLED",
        });
      }
      next();
    } catch (err) { next(err); }
  };
}

module.exports = { requireModuleEnabled };
