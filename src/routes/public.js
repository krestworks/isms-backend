"use strict";
const { Router } = require("express");
const cors = require("cors");
const express = require("express");
const recruitment = require("../controllers/hrRecruitmentController");

const router = Router();

// Any-origin CORS for all public endpoints (company website integration)
const publicCors = cors({ origin: "*", methods: ["GET", "POST", "OPTIONS"] });
router.use(publicCors);

// Larger body limit for CV uploads (base64 ~5MB resume)
router.use(express.json({ limit: "8mb" }));

// ── Public job board API (scoped to business account) ─────────────────────────
// GET  /api/v1/public/:accountId/jobs             — list published jobs
// GET  /api/v1/public/:accountId/jobs/:id         — single published job details
// POST /api/v1/public/:accountId/jobs/:id/apply   — submit an application

router.get ("/:accountId/jobs",             recruitment.publicListJobs);
router.get ("/:accountId/jobs/:id",         recruitment.publicGetJob);
router.post("/:accountId/jobs/:id/apply",   recruitment.publicApply);

module.exports = router;
