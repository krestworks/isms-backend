"use strict";
const { Router } = require("express");
const cors = require("cors");
const express = require("express");
const prisma = require("../config/prisma");
const recruitment = require("../controllers/hrRecruitmentController");

const router = Router();

// Any-origin CORS for all public endpoints (company website integration)
const publicCors = cors({ origin: "*", methods: ["GET", "POST", "OPTIONS"] });
router.use(publicCors);

// Larger body limit for CV uploads (base64 ~5MB resume)
router.use(express.json({ limit: "8mb" }));

// The public careers URL uses the account's slug (e.g. /careers/krestworks)
// instead of its raw id. Resolve it here and rewrite req.params.accountId so
// the controller functions below don't need to know slugs exist — falls back
// to treating the param as a raw id for old bookmarked/shared links.
async function resolveAccountSlug(req, res, next) {
  try {
    const { accountId: slugOrId } = req.params;
    const account = await prisma.account.findFirst({
      where: { OR: [{ slug: slugOrId }, { id: slugOrId }] },
      select: { id: true },
    });
    if (!account) return res.status(404).json({ success: false, message: "Careers page not found" });
    req.params.accountId = account.id;
    next();
  } catch (err) { next(err); }
}

// ── Embed API (external sites) — requires an origin+expiry-scoped API key ─────
// GET /api/v1/public/embed/:accountId/jobs
// Must be registered before the generic "/:accountId/jobs" route below, or
// "embed" would be captured as the :accountId param instead of matching here.

router.get("/embed/:accountId/jobs", resolveAccountSlug, recruitment.embedListJobs);

// ── Public job board API (scoped to business account) ─────────────────────────
// GET  /api/v1/public/:accountId/jobs             — list published jobs
// GET  /api/v1/public/:accountId/jobs/:id         — single published job details
// POST /api/v1/public/:accountId/jobs/:id/apply   — submit an application
// :accountId accepts either the account's slug or its raw id.

router.get ("/:accountId/jobs",             resolveAccountSlug, recruitment.publicListJobs);
router.get ("/:accountId/jobs/:id",         resolveAccountSlug, recruitment.publicGetJob);
router.post("/:accountId/jobs/:id/apply",   resolveAccountSlug, recruitment.publicApply);

module.exports = router;
