"use strict";
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const prisma = require("../config/prisma");
const { config } = require("../config/env");
const { sendInviteEmail } = require("../services/emailService");
const { sendSMS } = require("../services/smsService");
const { invalidateCache } = require("../services/permissionService");

const INVITE_TTL_MS = 48 * 60 * 60 * 1000; // 48 hours

function generateInviteToken() {
  return crypto.randomBytes(32).toString("hex");
}

function slugify(name) {
  return name.toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "account";
}

// Generates a unique, stable, URL-safe slug from the account name (e.g. for
// /careers/:slug) — appends -2, -3, ... on collision.
async function generateUniqueSlug(name) {
  const base = slugify(name);
  let slug = base;
  let n = 2;
  while (await prisma.account.findUnique({ where: { slug }, select: { id: true } })) {
    slug = `${base}-${n}`;
    n++;
  }
  return slug;
}

// ── GET /accounts ─────────────────────────────────────────────────────────────
// SuperAdmin only — list all business accounts.

async function listAccounts(req, res, next) {
  try {
    const { status } = req.query;
    const where = {};
    if (status) where.status = status;

    const accounts = await prisma.account.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { users: true, stations: true } },
      },
    });

    res.json({ success: true, data: accounts });
  } catch (err) {
    next(err);
  }
}

// ── POST /accounts ────────────────────────────────────────────────────────────
// SuperAdmin creates a new business account and its initial Admin user.
// The Admin user is given a Pending status and receives an invite to activate.
//
// Body: { name, contactEmail, contactPhone, adminName, adminEmail, adminPhone? }

async function createAccount(req, res, next) {
  try {
    const { name, contactEmail, contactPhone, adminName, adminEmail, adminPhone } = req.body;

    if (!name || !adminName || !adminEmail) {
      return res.status(422).json({
        success: false,
        message: "name, adminName, and adminEmail are required",
      });
    }

    const emailLower = adminEmail.toLowerCase();

    const existing = await prisma.user.findUnique({ where: { email: emailLower } });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "A user with that admin email already exists",
      });
    }

    const account = await prisma.account.create({
      data: {
        name,
        slug: await generateUniqueSlug(name),
        contactEmail: contactEmail || emailLower,
        contactPhone: contactPhone || adminPhone || undefined,
        status: "Active",
        createdBy: req.user.sub,
      },
    });

    // Find or create the Admin role
    const adminRole = await prisma.role.findUnique({ where: { name: "Admin" } });
    if (!adminRole) {
      await prisma.account.delete({ where: { id: account.id } });
      return res.status(500).json({ success: false, message: "Admin role not found in database" });
    }
    const empRole = await prisma.role.findUnique({ where: { name: "Employee" } });

    // Create the Admin user with Pending status (no password yet)
    const rawToken = generateInviteToken();
    const adminUser = await prisma.user.create({
      data: {
        accountId: account.id,
        email: emailLower,
        password: "",           // set on activation
        name: adminName,
        phone: adminPhone || undefined,
        activeRole: "Admin",
        status: "Pending",
        isEmployee: false,
        inviteToken: rawToken,
        inviteTokenExpiry: new Date(Date.now() + INVITE_TTL_MS),
      },
    });

    await prisma.userRole.create({
      data: { userId: adminUser.id, roleId: adminRole.id, stationId: "global" },
    });
    if (empRole) {
      await prisma.userRole.create({
        data: { userId: adminUser.id, roleId: empRole.id, stationId: "global" },
      });
    }

    // Send invite
    const emailResult = await sendInviteEmail(emailLower, adminName, rawToken, "Admin");
    if (adminPhone) {
      const link = `${config.frontendUrl}/activate?token=${rawToken}`;
      sendSMS(adminPhone, `You've been invited to ISMS as Admin for ${name}. Activate your account: ${link}`).catch(() => {});
    }
    if (!emailResult.sent) {
      console.error(`[ACCOUNTS] Admin invite email failed for ${emailLower}: ${emailResult.reason}`);
    }

    res.status(201).json({
      success: true,
      message: emailResult.sent
        ? `Account "${name}" created. Invite sent to ${emailLower}.`
        : `Account "${name}" created, but the invite email failed to send (${emailResult.reason}). Use "Resend Invite" from the account list.`,
      emailSent: emailResult.sent,
      data: {
        account: { id: account.id, name: account.name, status: account.status },
        adminUser: { id: adminUser.id, email: adminUser.email, name: adminUser.name, status: adminUser.status },
      },
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /accounts/:id ─────────────────────────────────────────────────────────

async function getAccount(req, res, next) {
  try {
    const account = await prisma.account.findUnique({
      where: { id: req.params.id },
      include: {
        users: {
          select: { id: true, name: true, email: true, activeRole: true, status: true, createdAt: true },
          orderBy: { createdAt: "asc" },
        },
        stations: {
          select: { id: true, name: true, type: true, status: true },
        },
      },
    });

    if (!account) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }

    res.json({ success: true, data: account });
  } catch (err) {
    next(err);
  }
}

// ── PUT /accounts/:id ─────────────────────────────────────────────────────────

async function updateAccount(req, res, next) {
  try {
    const { name, contactEmail, contactPhone, logo, tagline, website, address, country } = req.body;

    const account = await prisma.account.findUnique({ where: { id: req.params.id } });
    if (!account) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }

    if (logo && logo.length > 2_500_000) {
      return res.status(422).json({ success: false, message: "Logo file too large. Maximum 1.5 MB." });
    }

    const updated = await prisma.account.update({
      where: { id: req.params.id },
      data: {
        name:         name         !== undefined ? name         : undefined,
        contactEmail: contactEmail !== undefined ? contactEmail : undefined,
        contactPhone: contactPhone !== undefined ? contactPhone : undefined,
        logo:         logo         !== undefined ? logo         : undefined,
        tagline:      tagline      !== undefined ? (tagline  || null) : undefined,
        website:      website      !== undefined ? (website  || null) : undefined,
        address:      address      !== undefined ? (address  || null) : undefined,
        country:      country      !== undefined ? (country  || null) : undefined,
      },
    });

    res.json({ success: true, message: "Account updated", data: updated });
  } catch (err) {
    next(err);
  }
}

// ── PUT /accounts/:id/status ──────────────────────────────────────────────────
// SuperAdmin changes account status: Active | Suspended | Cancelled.
// Suspending revokes all active sessions for users in the account.

async function updateAccountStatus(req, res, next) {
  try {
    const { status } = req.body;
    const VALID = ["Active", "Suspended", "Cancelled"];

    if (!VALID.includes(status)) {
      return res.status(422).json({
        success: false,
        message: `status must be one of: ${VALID.join(", ")}`,
      });
    }

    const account = await prisma.account.findUnique({ where: { id: req.params.id } });
    if (!account) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }

    await prisma.account.update({ where: { id: account.id }, data: { status } });

    if (status !== "Active") {
      // Revoke all sessions for every user in this account
      const users = await prisma.user.findMany({
        where: { accountId: account.id },
        select: { id: true },
      });
      const userIds = users.map(u => u.id);
      if (userIds.length > 0) {
        await prisma.refreshToken.updateMany({
          where: { userId: { in: userIds }, revoked: false },
          data: { revoked: true },
        });
        userIds.forEach(id => invalidateCache(id));
      }
    }

    res.json({ success: true, message: `Account status set to ${status}` });
  } catch (err) {
    next(err);
  }
}

// ── POST /accounts/:id/resend-invite ─────────────────────────────────────────
// Re-send the activation invite for the account's Admin user (if still Pending).

async function resendAdminInvite(req, res, next) {
  try {
    const account = await prisma.account.findUnique({ where: { id: req.params.id } });
    if (!account) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }

    const adminUser = await prisma.user.findFirst({
      where: { accountId: account.id, status: "Pending" },
      orderBy: { createdAt: "asc" },
    });

    if (!adminUser) {
      return res.status(400).json({
        success: false,
        message: "No pending admin user found for this account",
      });
    }

    const rawToken = generateInviteToken();
    await prisma.user.update({
      where: { id: adminUser.id },
      data: {
        inviteToken: rawToken,
        inviteTokenExpiry: new Date(Date.now() + INVITE_TTL_MS),
      },
    });

    const emailResult = await sendInviteEmail(adminUser.email, adminUser.name, rawToken, "Admin");
    if (adminUser.phone) {
      const link = `${config.frontendUrl}/activate?token=${rawToken}`;
      sendSMS(adminUser.phone, `Your ISMS activation link (expires in 48h): ${link}`).catch(() => {});
    }
    if (!emailResult.sent) {
      console.error(`[ACCOUNTS] Resend admin invite email failed for ${adminUser.email}: ${emailResult.reason}`);
    }

    res.json({
      success: true,
      message: emailResult.sent
        ? `Invite resent to ${adminUser.email}`
        : `Invite token refreshed, but the email failed to send (${emailResult.reason}). Try again shortly.`,
      emailSent: emailResult.sent,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listAccounts,
  createAccount,
  getAccount,
  updateAccount,
  updateAccountStatus,
  resendAdminInvite,
};
