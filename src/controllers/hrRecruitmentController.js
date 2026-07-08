"use strict";
const crypto = require("crypto");
const prisma = require("../config/prisma");
const { resolveStation, canAccessStation, stationScopeWhere } = require("../middleware/station");

// ── AI clients: Gemini (primary) → GPT (fallback) ────────────────────────────

let genai = null;
let openai = null;

try {
  const { GoogleGenerativeAI } = require("@google/generative-ai");
  if (process.env.GOOGLE_API_KEY) genai = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY);
} catch { /* Gemini SDK not installed */ }

try {
  const OpenAI = require("openai");
  if (process.env.OPENAI_API_KEY) openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
} catch { /* OpenAI SDK not installed */ }

function isAIAvailable() { return !!(genai || openai); }

async function callAI(prompt, { system = null, maxTokens = 1024 } = {}) {
  if (genai) {
    const model = genai.getGenerativeModel({
      model: "gemini-1.5-flash",
      ...(system ? { systemInstruction: system } : {}),
    });
    const result = await model.generateContent(prompt);
    return result.response.text();
  }
  if (openai) {
    const msgs = system ? [{ role: "system", content: system }] : [];
    msgs.push({ role: "user", content: prompt });
    const c = await openai.chat.completions.create({ model: "gpt-4o-mini", messages: msgs, max_tokens: maxTokens });
    return c.choices[0].message.content;
  }
  return null;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

async function generateJobCode(stationId) {
  const d = new Date();
  const yy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const prefix = `JOB-${yy}${mm}`;
  const count = await prisma.job.count({
    where: { stationId, createdAt: { gte: new Date(yy, d.getMonth(), 1) } },
  });
  return `${prefix}-${String(count + 1).padStart(4, "0")}`;
}

const JOB_INCLUDE = {
  department: { select: { id: true, name: true } },
  _count: { select: { applications: true } },
};

const APPLICATION_INCLUDE = {
  job: { select: { id: true, title: true, jobCode: true, stationId: true } },
  stages: { orderBy: { changedAt: "desc" }, take: 5 },
};

// ── Jobs ─────────────────────────────────────────────────────────────────────

async function listJobs(req, res, next) {
  try {
    const { status, departmentId, page = "1", limit = "25" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

    const where = await stationScopeWhere(req);
    if (status)       where.status       = status;
    if (departmentId) where.departmentId = departmentId;

    const [jobs, total] = await prisma.$transaction([
      prisma.job.findMany({
        where, include: JOB_INCLUDE,
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum, take: limitNum,
      }),
      prisma.job.count({ where }),
    ]);

    res.json({ success: true, data: jobs, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

async function createJob(req, res, next) {
  try {
    const stationId = req.body.stationId || await resolveStation(req);
    if (!stationId) return res.status(422).json({ success: false, message: "Station context required — select a station or set x-station-id header" });

    const {
      title, departmentId, description, requirements, responsibilities,
      salaryMin, salaryMax, currency = "KES",
      employmentType = "FullTime", location, isRemote = false,
      slots = 1, closingDate, tags,
    } = req.body;

    if (!title) return res.status(422).json({ success: false, message: "title is required" });
    if (!description) return res.status(422).json({ success: false, message: "description is required" });

    const jobCode = await generateJobCode(stationId);

    const job = await prisma.job.create({
      data: {
        jobCode, stationId, title,
        departmentId: departmentId || null,
        description,
        requirements: requirements || null,
        responsibilities: responsibilities || null,
        salaryMin: salaryMin ? parseFloat(salaryMin) : null,
        salaryMax: salaryMax ? parseFloat(salaryMax) : null,
        currency, employmentType,
        location: location || null,
        isRemote: Boolean(isRemote),
        slots: parseInt(slots, 10) || 1,
        closingDate: closingDate ? new Date(closingDate) : null,
        tags: tags || null,
        status: "Draft",
        createdBy: req.user.sub,
      },
      include: JOB_INCLUDE,
    });

    res.status(201).json({ success: true, message: "Job created", data: job });
  } catch (err) { next(err); }
}

async function getJob(req, res, next) {
  try {
    const job = await prisma.job.findUnique({
      where: { id: req.params.id },
      include: {
        ...JOB_INCLUDE,
        applications: {
          select: {
            id: true, applicantName: true, applicantEmail: true,
            status: true, aiScore: true, createdAt: true,
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!job) return res.status(404).json({ success: false, message: "Job not found" });
    if (!await canAccessStation(req, job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    res.json({ success: true, data: job });
  } catch (err) { next(err); }
}

async function updateJob(req, res, next) {
  try {
    const job = await prisma.job.findUnique({ where: { id: req.params.id } });
    if (!job) return res.status(404).json({ success: false, message: "Job not found" });
    if (!await canAccessStation(req, job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });
    if (job.status === "Archived") return res.status(409).json({ success: false, message: "Archived jobs cannot be edited" });

    const {
      title, departmentId, description, requirements, responsibilities,
      salaryMin, salaryMax, currency, employmentType, location, isRemote,
      slots, closingDate, tags,
    } = req.body;

    const updated = await prisma.job.update({
      where: { id: req.params.id },
      data: {
        title:            title            ?? undefined,
        departmentId:     departmentId !== undefined ? (departmentId || null) : undefined,
        description:      description      ?? undefined,
        requirements:     requirements     !== undefined ? (requirements || null) : undefined,
        responsibilities: responsibilities !== undefined ? (responsibilities || null) : undefined,
        salaryMin:        salaryMin        !== undefined ? (salaryMin ? parseFloat(salaryMin) : null) : undefined,
        salaryMax:        salaryMax        !== undefined ? (salaryMax ? parseFloat(salaryMax) : null) : undefined,
        currency:         currency         ?? undefined,
        employmentType:   employmentType   ?? undefined,
        location:         location         !== undefined ? (location || null) : undefined,
        isRemote:         isRemote         !== undefined ? Boolean(isRemote) : undefined,
        slots:            slots            !== undefined ? (parseInt(slots, 10) || 1) : undefined,
        closingDate:      closingDate      !== undefined ? (closingDate ? new Date(closingDate) : null) : undefined,
        tags:             tags             !== undefined ? (tags || null) : undefined,
      },
      include: JOB_INCLUDE,
    });

    res.json({ success: true, message: "Job updated", data: updated });
  } catch (err) { next(err); }
}

async function publishJob(req, res, next) {
  try {
    const job = await prisma.job.findUnique({ where: { id: req.params.id } });
    if (!job) return res.status(404).json({ success: false, message: "Job not found" });
    if (!await canAccessStation(req, job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });
    if (!["Draft", "Closed"].includes(job.status)) return res.status(409).json({ success: false, message: `Job is already ${job.status}` });

    const updated = await prisma.job.update({
      where: { id: req.params.id },
      data: { status: "Published", publishedAt: new Date() },
      include: JOB_INCLUDE,
    });

    res.json({ success: true, message: "Job published", data: updated });
  } catch (err) { next(err); }
}

async function closeJob(req, res, next) {
  try {
    const { archive = false } = req.body;
    const job = await prisma.job.findUnique({ where: { id: req.params.id } });
    if (!job) return res.status(404).json({ success: false, message: "Job not found" });
    if (!await canAccessStation(req, job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const updated = await prisma.job.update({
      where: { id: req.params.id },
      data: { status: archive ? "Archived" : "Closed" },
      include: JOB_INCLUDE,
    });

    res.json({ success: true, message: `Job ${archive ? "archived" : "closed"}`, data: updated });
  } catch (err) { next(err); }
}

async function deleteJob(req, res, next) {
  try {
    const job = await prisma.job.findUnique({ where: { id: req.params.id } });
    if (!job) return res.status(404).json({ success: false, message: "Job not found" });
    if (!await canAccessStation(req, job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });
    if (job.status === "Published") return res.status(409).json({ success: false, message: "Close the job before deleting" });

    await prisma.job.delete({ where: { id: req.params.id } });
    res.json({ success: true, message: "Job deleted" });
  } catch (err) { next(err); }
}

// ── Applications (internal management) ────────────────────────────────────────

async function listApplications(req, res, next) {
  try {
    const { jobId, status, page = "1", limit = "50", aiScoreMin } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));

    const where = {};
    if (jobId) {
      where.jobId = jobId;
    } else {
      const scopeWhere = await stationScopeWhere(req);
      if (Object.keys(scopeWhere).length > 0) where.job = scopeWhere;
    }
    if (status) where.status = status;
    if (aiScoreMin) where.aiScore = { gte: parseFloat(aiScoreMin) };

    const [applications, total] = await prisma.$transaction([
      prisma.jobApplication.findMany({
        where, include: APPLICATION_INCLUDE,
        orderBy: [{ aiScore: "desc" }, { createdAt: "asc" }],
        skip: (pageNum - 1) * limitNum, take: limitNum,
      }),
      prisma.jobApplication.count({ where }),
    ]);

    res.json({ success: true, data: applications, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) { next(err); }
}

async function getApplication(req, res, next) {
  try {
    const app = await prisma.jobApplication.findUnique({
      where: { id: req.params.id },
      include: {
        job: { include: { department: true } },
        stages: { orderBy: { changedAt: "asc" } },
      },
    });
    if (!app) return res.status(404).json({ success: false, message: "Application not found" });
    if (!await canAccessStation(req, app.job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    res.json({ success: true, data: app });
  } catch (err) { next(err); }
}

async function updateApplicationStage(req, res, next) {
  try {
    const { status, note } = req.body;
    const VALID = ["Applied", "Screening", "Shortlisted", "Interview", "Offered", "Rejected", "Withdrawn"];

    if (!status || !VALID.includes(status)) {
      return res.status(422).json({ success: false, message: `status must be one of: ${VALID.join(", ")}` });
    }

    const app = await prisma.jobApplication.findUnique({
      where: { id: req.params.id },
      include: { job: { select: { stationId: true } } },
    });
    if (!app) return res.status(404).json({ success: false, message: "Application not found" });
    if (!await canAccessStation(req, app.job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const [updated] = await prisma.$transaction([
      prisma.jobApplication.update({
        where: { id: req.params.id },
        data: {
          status,
          reviewedBy: req.user.sub,
          reviewedAt: new Date(),
          interviewDate: status === "Interview" && req.body.interviewDate ? new Date(req.body.interviewDate) : undefined,
          internalNotes: req.body.internalNotes !== undefined ? req.body.internalNotes : undefined,
          offerSalary:   status === "Offered" && req.body.offerSalary ? parseFloat(req.body.offerSalary) : undefined,
          offerDate:     status === "Offered" ? new Date() : undefined,
          rejectionReason: status === "Rejected" ? (req.body.rejectionReason || note || null) : undefined,
        },
        include: APPLICATION_INCLUDE,
      }),
      prisma.applicationStageLog.create({
        data: {
          applicationId: req.params.id,
          fromStage: app.status,
          toStage: status,
          note: note || null,
          changedBy: req.user.sub,
        },
      }),
    ]);

    res.json({ success: true, message: `Application moved to ${status}`, data: updated });
  } catch (err) { next(err); }
}

async function updateApplicationNotes(req, res, next) {
  try {
    const { internalNotes, interviewNotes, interviewDate } = req.body;
    const app = await prisma.jobApplication.findUnique({
      where: { id: req.params.id },
      include: { job: { select: { stationId: true } } },
    });
    if (!app) return res.status(404).json({ success: false, message: "Application not found" });
    if (!await canAccessStation(req, app.job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const updated = await prisma.jobApplication.update({
      where: { id: req.params.id },
      data: {
        internalNotes:  internalNotes  !== undefined ? internalNotes  : undefined,
        interviewNotes: interviewNotes !== undefined ? interviewNotes : undefined,
        interviewDate:  interviewDate  !== undefined ? (interviewDate ? new Date(interviewDate) : null) : undefined,
      },
      include: APPLICATION_INCLUDE,
    });

    res.json({ success: true, message: "Notes saved", data: updated });
  } catch (err) { next(err); }
}

// ── AI Screening ───────────────────────────────────────────────────────────────

async function screenApplicationAI(req, res, next) {
  try {
    if (!isAIAvailable()) {
      return res.status(503).json({ success: false, message: "AI screening not available — configure GOOGLE_API_KEY or OPENAI_API_KEY" });
    }

    const app = await prisma.jobApplication.findUnique({
      where: { id: req.params.id },
      include: { job: { include: { department: true } } },
    });
    if (!app) return res.status(404).json({ success: false, message: "Application not found" });
    if (!await canAccessStation(req, app.job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    // Format structured education and work experience for the AI
    const eduText = (() => {
      try {
        const list = JSON.parse(app.education || "[]");
        return list.length ? list.map(e =>
          `• ${e.level} in ${e.field} — ${e.institution} (${e.yearGraduated})${e.grade ? `, ${e.grade}` : ""}`
        ).join("\n") : "(Not provided)";
      } catch { return app.education || "(Not provided)"; }
    })();

    const expText = (() => {
      try {
        const list = JSON.parse(app.workExperience || "[]");
        return list.length ? list.map(e =>
          `• ${e.jobTitle} at ${e.company} (${e.fromDate} – ${e.isCurrent ? "Present" : e.toDate})\n  ${e.description}`
        ).join("\n\n") : "(Not provided)";
      } catch { return app.workExperience || "(Not provided)"; }
    })();

    const prompt = `You are a recruitment specialist AI. Evaluate this job application.

JOB DETAILS:
Title: ${app.job.title}
Department: ${app.job.department?.name || "Not specified"}
Employment Type: ${app.job.employmentType}
Location: ${app.job.location || "Not specified"}${app.job.isRemote ? " (Remote)" : ""}
${app.job.salaryMin ? `Salary Range: KES ${app.job.salaryMin.toLocaleString()} – ${(app.job.salaryMax || app.job.salaryMin).toLocaleString()}` : ""}

JOB DESCRIPTION:
${app.job.description}
${app.job.requirements ? `\nREQUIREMENTS:\n${app.job.requirements}` : ""}
${app.job.responsibilities ? `\nRESPONSIBILITIES:\n${app.job.responsibilities}` : ""}

CANDIDATE:
Name: ${app.applicantName}
Cover Letter: ${app.coverLetter || "(None provided)"}
Expected Salary: ${app.expectedSalary ? `KES ${app.expectedSalary.toLocaleString()}` : "Not specified"}
Notice Period: ${app.noticePeriod || "Not specified"}

EDUCATION:
${eduText}

WORK EXPERIENCE:
${expText}

Evaluate suitability and respond ONLY with valid JSON:
{
  "score": <0-100>,
  "recommendation": "Shortlist" | "Interview" | "Hold" | "Reject",
  "summary": "<2-3 paragraph assessment>",
  "strengths": ["<item>"],
  "gaps": ["<item>"],
  "redFlags": []
}`;

    const text = await callAI(prompt, { maxTokens: 1024 });
    if (!text) throw new Error("No AI response received");

    let aiResult;
    try {
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      aiResult = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    } catch {
      return res.status(500).json({ success: false, message: "AI returned unexpected format. Please try again." });
    }

    const updated = await prisma.jobApplication.update({
      where: { id: req.params.id },
      data: {
        aiScore: Math.min(100, Math.max(0, Number(aiResult.score) || 0)),
        aiSummary: JSON.stringify(aiResult),
        aiScreenedAt: new Date(),
      },
      include: APPLICATION_INCLUDE,
    });

    res.json({ success: true, message: "AI screening complete", data: updated, ai: aiResult });
  } catch (err) { next(err); }
}

async function generateInterviewQuestions(req, res, next) {
  try {
    if (!isAIAvailable()) {
      return res.status(503).json({ success: false, message: "AI not available — configure GOOGLE_API_KEY or OPENAI_API_KEY" });
    }

    const app = await prisma.jobApplication.findUnique({
      where: { id: req.params.id },
      include: { job: { include: { department: true } } },
    });
    if (!app) return res.status(404).json({ success: false, message: "Application not found" });
    if (!await canAccessStation(req, app.job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const aiSummary = app.aiSummary ? (() => { try { return JSON.parse(app.aiSummary); } catch { return null; } })() : null;

    const expText = (() => {
      try {
        const list = JSON.parse(app.workExperience || "[]");
        return list.length ? list.map(e => `${e.jobTitle} at ${e.company}`).join("; ") : "(Not provided)";
      } catch { return "(Not provided)"; }
    })();

    const prompt = `You are an experienced interviewer. Generate tailored interview questions for this candidate.

JOB: ${app.job.title} at ${app.job.department?.name || "the company"}
REQUIREMENTS: ${app.job.requirements || app.job.description}
CANDIDATE: ${app.applicantName}
WORK EXPERIENCE: ${expText}
${aiSummary ? `AI ASSESSMENT: Strengths: ${aiSummary.strengths?.join(", ")}. Gaps: ${aiSummary.gaps?.join(", ")}` : ""}

Generate 10 interview questions:
- 3 technical/role-specific
- 3 behavioural (STAR method)
- 2 situational/scenario-based
- 1 cultural fit
- 1 addressing a gap

Respond ONLY with valid JSON:
{
  "questions": [
    { "type": "Technical", "question": "...", "probe": "Follow-up: ..." }
  ]
}`;

    const text = await callAI(prompt, { maxTokens: 1500 });
    if (!text) throw new Error("No AI response received");

    let questions;
    try {
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      questions = JSON.parse(jsonMatch ? jsonMatch[0] : text);
    } catch {
      return res.status(500).json({ success: false, message: "AI returned unexpected format" });
    }

    await prisma.jobApplication.update({
      where: { id: req.params.id },
      data: { aiInterviewQ: JSON.stringify(questions) },
    });

    res.json({ success: true, data: questions });
  } catch (err) { next(err); }
}

async function batchScreenAI(req, res, next) {
  try {
    if (!isAIAvailable()) {
      return res.status(503).json({ success: false, message: "AI not available — configure GOOGLE_API_KEY or OPENAI_API_KEY" });
    }

    const job = await prisma.job.findUnique({
      where: { id: req.params.id },
      include: { department: true },
    });
    if (!job) return res.status(404).json({ success: false, message: "Job not found" });
    if (!await canAccessStation(req, job.stationId)) return res.status(403).json({ success: false, message: "Access denied" });

    const applications = await prisma.jobApplication.findMany({
      where: { jobId: req.params.id, status: { notIn: ["Rejected", "Withdrawn"] } },
      orderBy: { createdAt: "asc" },
      take: 20, // limit for batch to avoid rate limits
    });

    if (!applications.length) {
      return res.json({ success: true, message: "No applications to screen", screened: 0 });
    }

    let screened = 0;
    const results = [];

    for (const app of applications) {
      try {
        const expSummary = (() => {
          try {
            const list = JSON.parse(app.workExperience || "[]");
            return list.length ? list.map(e => `${e.jobTitle} at ${e.company}`).join("; ") : "None";
          } catch { return "None"; }
        })();

        const prompt = `Score this applicant for "${job.title}" (0-100).
Requirements: ${job.requirements || job.description}
Applicant: ${app.applicantName}
Cover Letter: ${app.coverLetter || "None"}
Work Experience: ${expSummary}
Return ONLY JSON: {"score":<0-100>,"recommendation":"Shortlist"|"Interview"|"Hold"|"Reject","summary":"<1 paragraph>","strengths":[],"gaps":[],"redFlags":[]}`;

        const text = await callAI(prompt, { maxTokens: 512 });
        if (!text) continue;
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        const aiResult = JSON.parse(jsonMatch ? jsonMatch[0] : text);

        await prisma.jobApplication.update({
          where: { id: app.id },
          data: {
            aiScore: Math.min(100, Math.max(0, Number(aiResult.score) || 0)),
            aiSummary: JSON.stringify(aiResult),
            aiScreenedAt: new Date(),
          },
        });

        results.push({ id: app.id, name: app.applicantName, score: aiResult.score, recommendation: aiResult.recommendation });
        screened++;
      } catch { /* skip individual failures */ }
    }

    res.json({ success: true, message: `Screened ${screened} applications`, screened, results });
  } catch (err) { next(err); }
}

// ── Public facing API (exposed to company website) ────────────────────────────

async function listPublishedJobsForAccount(accountId, query = {}) {
  const { employmentType, departmentId, remote } = query;

  // Resolve all station IDs that belong to this business account
  const accountStations = await prisma.station.findMany({
    where: { accountId },
    select: { id: true },
  });
  const stationIds = accountStations.map(s => s.id);
  if (stationIds.length === 0) return [];

  const where = { status: "Published", stationId: { in: stationIds } };
  if (employmentType)    where.employmentType  = employmentType;
  if (departmentId)      where.departmentId    = departmentId;
  if (remote === "true") where.isRemote        = true;

  // Only show jobs not past their closing date
  where.OR = [
    { closingDate: null },
    { closingDate: { gte: new Date() } },
  ];

  return prisma.job.findMany({
    where,
    select: {
      id: true, jobCode: true, stationId: true, title: true,
      description: true, requirements: true, responsibilities: true,
      salaryMin: true, salaryMax: true, currency: true,
      employmentType: true, location: true, isRemote: true,
      slots: true, closingDate: true, publishedAt: true, tags: true,
      department: { select: { id: true, name: true } },
      _count: { select: { applications: true } },
    },
    orderBy: { publishedAt: "desc" },
  });
}

async function publicListJobs(req, res, next) {
  try {
    const jobs = await listPublishedJobsForAccount(req.params.accountId, req.query);
    res.json({ success: true, data: jobs, total: jobs.length });
  } catch (err) { next(err); }
}

// ── GET /public/embed/:accountId/jobs — external-site embed, key-gated ────────
// Requires "Authorization: Bearer <key>" where <key> was generated in
// Settings → Recruitment → API Access. The key is scoped to one exact origin
// (checked against the Origin/Referer header) and expires — a leaked key only
// works from the one site it was issued for, until its expiry date.

async function embedListJobs(req, res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const raw = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
    if (!raw) return res.status(401).json({ success: false, message: "Missing API key" });

    const tokenHash = crypto.createHash("sha256").update(raw).digest("hex");
    const key = await prisma.careersApiKey.findUnique({ where: { tokenHash } });
    if (!key || key.revoked || key.accountId !== req.params.accountId) {
      return res.status(401).json({ success: false, message: "Invalid API key" });
    }
    if (key.expiresAt < new Date()) {
      return res.status(401).json({ success: false, message: "API key has expired" });
    }

    const origin = req.headers.origin || (req.headers.referer ? new URL(req.headers.referer).origin : null);
    if (!origin || origin !== key.allowedOrigin) {
      return res.status(403).json({ success: false, message: "This key is not authorized for this origin" });
    }

    prisma.careersApiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => {});

    const jobs = await listPublishedJobsForAccount(req.params.accountId, req.query);
    res.json({ success: true, data: jobs, total: jobs.length });
  } catch (err) { next(err); }
}

async function publicGetJob(req, res, next) {
  try {
    const { accountId, id } = req.params;
    const job = await prisma.job.findFirst({
      where: { id, status: "Published" },
      select: {
        id: true, jobCode: true, stationId: true, title: true,
        description: true, requirements: true, responsibilities: true,
        salaryMin: true, salaryMax: true, currency: true,
        employmentType: true, location: true, isRemote: true,
        slots: true, closingDate: true, publishedAt: true, tags: true,
        department: { select: { id: true, name: true } },
      },
    });
    if (!job) return res.status(404).json({ success: false, message: "Job not found or no longer accepting applications" });

    // Verify job's station belongs to the requested account
    const station = await prisma.station.findFirst({ where: { id: job.stationId, accountId } });
    if (!station) return res.status(404).json({ success: false, message: "Job not found or no longer accepting applications" });

    res.json({ success: true, data: job });
  } catch (err) { next(err); }
}

async function publicApply(req, res, next) {
  try {
    const { accountId, id } = req.params;
    const job = await prisma.job.findFirst({
      where: { id, status: "Published" },
    });
    if (!job) return res.status(404).json({ success: false, message: "Job not found or closed" });

    // Verify job belongs to the requested account
    const station = await prisma.station.findFirst({ where: { id: job.stationId, accountId } });
    if (!station) return res.status(404).json({ success: false, message: "Job not found or closed" });

    // Check closing date
    if (job.closingDate && new Date() > job.closingDate) {
      return res.status(409).json({ success: false, message: "This job is no longer accepting applications" });
    }

    const {
      applicantName, applicantEmail, applicantPhone,
      coverLetter, resumeText,
      resumeFile, cvFileName,
      otherDocFile, otherDocFileName,
      education, workExperience,
      linkedinUrl, portfolioUrl,
      expectedSalary, noticePeriod, source = "website",
    } = req.body;

    if (!applicantName) return res.status(422).json({ success: false, message: "applicantName is required" });
    if (!applicantEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(applicantEmail)) {
      return res.status(422).json({ success: false, message: "Valid applicantEmail is required" });
    }
    if (!resumeFile) return res.status(422).json({ success: false, message: "CV/Resume file is required" });

    // Reject duplicate applications
    const exists = await prisma.jobApplication.findUnique({
      where: { jobId_applicantEmail: { jobId: job.id, applicantEmail: applicantEmail.toLowerCase() } },
    });
    if (exists) return res.status(409).json({ success: false, message: "You have already applied for this position" });

    const application = await prisma.jobApplication.create({
      data: {
        jobId: job.id,
        applicantName: applicantName.trim(),
        applicantEmail: applicantEmail.toLowerCase().trim(),
        applicantPhone: applicantPhone || null,
        coverLetter: coverLetter || null,
        resumeText: resumeText || null,
        resumeFile: resumeFile || null,
        cvFileName: cvFileName || null,
        otherDocFile: otherDocFile || null,
        otherDocFileName: otherDocFileName || null,
        education: education || null,
        workExperience: workExperience || null,
        linkedinUrl: linkedinUrl || null,
        portfolioUrl: portfolioUrl || null,
        expectedSalary: expectedSalary ? parseFloat(expectedSalary) : null,
        noticePeriod: noticePeriod || null,
        source,
        status: "Applied",
      },
    });

    res.status(201).json({
      success: true,
      message: "Application submitted successfully. We will be in touch.",
      data: {
        id: application.id,
        jobTitle: job.title,
        reference: application.id.slice(-8).toUpperCase(),
      },
    });
  } catch (err) { next(err); }
}

async function generateJobPostAI(req, res, next) {
  try {
    if (!isAIAvailable()) return res.status(503).json({ success: false, message: "AI service not configured. Set GOOGLE_API_KEY or OPENAI_API_KEY." });

    const { title, employmentType = "FullTime", department } = req.body;
    if (!title) return res.status(422).json({ success: false, message: "title is required" });

    const context = [
      `Job Title: ${title}`,
      `Employment Type: ${employmentType}`,
      department ? `Department: ${department}` : null,
    ].filter(Boolean).join("\n");

    const system = "You are an expert HR professional writing clear, professional job descriptions for African businesses. Be concise and practical.";
    const prompt = `Write a job post for:\n${context}\n\nReturn ONLY valid JSON (no markdown):\n{"description":"2-3 paragraph overview","requirements":"bullet list (• prefix, newline-separated)","responsibilities":"bullet list (• prefix, newline-separated)"}`;

    const text = await callAI(prompt, { system, maxTokens: 1024 });
    if (!text) throw new Error("No AI response");
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("AI returned unexpected format");
    const result = JSON.parse(jsonMatch[0]);

    res.json({ success: true, data: result });
  } catch (err) { next(err); }
}

// ── Careers API Keys — admin-generated, for embedding the job board on an ─────
// external site (Settings → Recruitment → API Access). See embedListJobs above
// for how these are checked at request time.

async function listCareersApiKeys(req, res, next) {
  try {
    const accountId = req.user.accountId;
    if (!accountId) return res.status(422).json({ success: false, message: "Not associated with a business account" });
    const keys = await prisma.careersApiKey.findMany({
      where: { accountId },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true, allowedOrigin: true, expiresAt: true, lastUsedAt: true, revoked: true, createdAt: true },
    });
    res.json({ success: true, data: keys });
  } catch (err) { next(err); }
}

async function createCareersApiKey(req, res, next) {
  try {
    const accountId = req.user.accountId;
    if (!accountId) return res.status(422).json({ success: false, message: "Not associated with a business account" });

    const { name, allowedOrigin, expiresAt } = req.body;
    if (!name || !allowedOrigin || !expiresAt) {
      return res.status(422).json({ success: false, message: "name, allowedOrigin, and expiresAt are required" });
    }
    let originUrl;
    try { originUrl = new URL(allowedOrigin).origin; }
    catch { return res.status(422).json({ success: false, message: "allowedOrigin must be a valid URL, e.g. https://example.com" }); }

    const expiry = new Date(expiresAt);
    if (Number.isNaN(expiry.getTime()) || expiry <= new Date()) {
      return res.status(422).json({ success: false, message: "expiresAt must be a valid future date" });
    }

    const rawKey    = crypto.randomBytes(32).toString("hex");
    const tokenHash = crypto.createHash("sha256").update(rawKey).digest("hex");

    const key = await prisma.careersApiKey.create({
      data: { accountId, name, tokenHash, allowedOrigin: originUrl, expiresAt: expiry, createdBy: req.user.sub },
    });

    // rawKey is only ever returned here — only the hash is persisted.
    res.status(201).json({
      success: true,
      message: "API key created — copy it now, it will not be shown again",
      data: { id: key.id, name: key.name, allowedOrigin: key.allowedOrigin, expiresAt: key.expiresAt, key: rawKey },
    });
  } catch (err) { next(err); }
}

async function revokeCareersApiKey(req, res, next) {
  try {
    const accountId = req.user.accountId;
    const key = await prisma.careersApiKey.findUnique({ where: { id: req.params.id } });
    if (!key || key.accountId !== accountId) return res.status(404).json({ success: false, message: "API key not found" });
    await prisma.careersApiKey.update({ where: { id: key.id }, data: { revoked: true } });
    res.json({ success: true, message: "API key revoked" });
  } catch (err) { next(err); }
}

module.exports = {
  // Internal
  listJobs, createJob, getJob, updateJob, publishJob, closeJob, deleteJob,
  listApplications, getApplication, updateApplicationStage, updateApplicationNotes,
  screenApplicationAI, generateInterviewQuestions, batchScreenAI,
  generateJobPostAI,
  // Public (no auth — mounted separately)
  publicListJobs, publicGetJob, publicApply, embedListJobs,
  // Careers API keys (external embed access)
  listCareersApiKeys, createCareersApiKey, revokeCareersApiKey,
};
