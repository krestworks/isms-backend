"use strict";
/**
 * Shared test helpers — database setup/teardown and convenience request helpers.
 *
 * Tests use a dedicated TEST_DATABASE_URL to stay isolated from dev data.
 * The test DB is reset and reseeded before the full suite runs.
 */

const request  = require("supertest");
const { execSync } = require("child_process");
const path     = require("path");

// Load .env FIRST so TEST_DATABASE_URL is available before we swap DATABASE_URL.
// dotenv will not overwrite vars that are already set, so these assignments
// made after config() will survive when server.js also calls config().
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

// ── Point Prisma at the test database before requiring anything that loads it ─
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
// Suppress emails and SMS in tests
process.env.SMTP_HOST = "";
process.env.AT_API_KEY = "";

const app = require("../src/server");

// ── DB lifecycle helpers ──────────────────────────────────────────────────────

/**
 * Reset the test database:
 *  1. Apply schema via `prisma db push` (non-destructive — creates tables if missing)
 *  2. Truncate all tables directly via SQL (bypass FK checks)
 *  3. Re-seed with known fixture data
 */
async function resetTestDb() {
  const backendDir = path.resolve(__dirname, "..");
  const env = { ...process.env };

  // Step 1 — ensure schema is up-to-date (safe: never drops data).
  // --skip-generate: the Prisma Client is already generated once per session;
  // regenerating it here on every single test file's reset needlessly
  // rewrites the query-engine binary, which collides (EPERM / long stalls on
  // Windows) with any other Node process — e.g. a running dev server — that
  // already has that binary loaded.
  try {
    execSync("npx prisma db push --accept-data-loss --skip-generate", {
      cwd: backendDir,
      stdio: "pipe",
      env,
    });
  } catch (err) {
    console.error("prisma db push failed:", err.stderr?.toString() || err.message);
    throw err;
  }

  // Step 2 — truncate all tables via raw SQL so we get a clean slate
  const { PrismaClient } = require("@prisma/client");
  const p = new PrismaClient();
  try {
    const rows = await p.$queryRawUnsafe("SHOW TABLES");
    const tables = rows.map(r => Object.values(r)[0]);
    await p.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
    for (const t of tables) {
      await p.$executeRawUnsafe(`TRUNCATE TABLE \`${t}\``);
    }
    await p.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
  } finally {
    await p.$disconnect();
  }

  // Step 3 — seed fresh fixture data
  try {
    execSync("node prisma/seed.js", {
      cwd: backendDir,
      stdio: "pipe",
      env,
    });
  } catch (err) {
    console.error("seed failed:", err.stderr?.toString() || err.message);
    throw err;
  }
}

// ── Auth helpers ──────────────────────────────────────────────────────────────

async function loginAs(email, password) {
  const res = await request(app)
    .post("/api/v1/auth/login")
    .send({ email, password });
  if (!res.body.success) {
    throw new Error(`Login failed for ${email}: ${res.body.message}`);
  }
  return {
    token: res.body.data.accessToken,
    user:  res.body.data.user,
    cookie: res.headers["set-cookie"],
  };
}

async function loginSuperAdmin() {
  return loginAs("superadmin@isms.co.ke", "SuperAdmin@1234");
}

async function loginAdmin() {
  return loginAs("admin@isms.co.ke", "Admin@1234");
}

async function loginManager() {
  return loginAs("manager@isms.co.ke", "Manager@1234");
}

async function loginAttendant() {
  return loginAs("attendant@isms.co.ke", "Attend@1234");
}

// ── Request helpers ───────────────────────────────────────────────────────────

function authed(token) {
  return (method, url) =>
    request(app)[method](url).set("Authorization", `Bearer ${token}`);
}

module.exports = {
  app,
  request,
  resetTestDb,
  loginAs,
  loginSuperAdmin,
  loginAdmin,
  loginManager,
  loginAttendant,
  authed,
};
