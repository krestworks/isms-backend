"use strict";
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const prisma = require("../config/prisma");
const { config } = require("../config/env");
const { getEffectivePermissions, hasPermission, invalidateCache } = require("../services/permissionService");
const { sendInviteEmail, sendEmailVerificationEmail } = require("../services/emailService");
const { sendSMS } = require("../services/smsService");
const { hashResetToken } = require("../utils/jwt");

// SuperAdmin is excluded from this list — Admins cannot create SuperAdmin users
const VALID_ROLES    = ["Admin", "Manager", "LocationHead", "Accountant", "Attendant", "Employee"];
const VALID_STATUSES = ["Active", "Inactive", "Suspended", "Pending"];
const INVITE_TTL_MS  = 48 * 60 * 60 * 1000;

function generateInviteToken() {
  return crypto.randomBytes(32).toString("hex");
}

async function buildUserSummary(user) {
  const userRoles = await prisma.userRole.findMany({
    where: { userId: user.id },
    include: { role: true },
  });
  const roles = [...new Set(userRoles.map(ur => ur.role.name))];
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone ?? undefined,
    employeeId: user.employeeId ?? undefined,
    activeRole: user.activeRole,
    isEmployee: user.isEmployee,
    homeLocation: user.homeLocation ?? undefined,
    status: user.status,
    roles,
    lastLogin: user.lastLogin,
    createdAt: user.createdAt,
  };
}

// ── GET /users ────────────────────────────────────────────────────────────────
// Admin: all users (filterable by station via ?stationId=).
// Manager/LocationHead: only users whose homeLocation matches their own station.
// Others: 403.

async function listUsers(req, res, next) {
  try {
    const { status, role, page = "1", limit = "25" } = req.query;
    const pageNum  = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");

    const where = {};
    if (status) where.status = status;
    if (role) where.userRoles = { some: { role: { name: role } } };

    // Always scope by account — prevents cross-account user leakage
    if (req.user.accountId) where.accountId = req.user.accountId;

    if (!isAdmin) {
      // Non-admins only see users assigned to their station
      const caller = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { homeLocation: true },
      });
      if (!caller?.homeLocation) {
        return res.json({ success: true, data: [], meta: { page: pageNum, limit: limitNum, total: 0, pages: 0 } });
      }
      where.homeLocation = caller.homeLocation;
    } else if (req.query.stationId) {
      // Admin can optionally filter by a specific station
      where.homeLocation = req.query.stationId;
    }

    const [users, total] = await prisma.$transaction([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.user.count({ where }),
    ]);

    const data = await Promise.all(users.map(buildUserSummary));
    res.json({ success: true, data, meta: { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) } });
  } catch (err) {
    next(err);
  }
}

// ── POST /users ───────────────────────────────────────────────────────────────
// Admin: can set homeLocation freely.
// Manager/LocationHead: homeLocation is forced to their own station.
//
// If `password` is omitted (or `sendInvite: true` is passed), the user is
// created with Pending status and an activation invite is sent via email/SMS.
// The user must call POST /auth/invite/accept to set their password and go Active.

async function createUser(req, res, next) {
  try {
    const {
      email, password, name, phone, employeeId,
      activeRole = "Employee", homeLocation,
      isEmployee = false, roles = [],
      sendInvite,
    } = req.body;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(409).json({ success: false, message: "A user with this email already exists" });

    const defaultRole = activeRole || "Employee";
    if (!VALID_ROLES.includes(defaultRole)) {
      return res.status(422).json({ success: false, message: `Invalid activeRole: ${defaultRole}` });
    }

    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");

    let resolvedHomeLocation = homeLocation || undefined;

    if (!isAdmin) {
      // Non-admins must create users at their own station
      const caller = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { homeLocation: true, accountId: true },
      });
      if (!caller?.homeLocation) {
        return res.status(422).json({ success: false, message: "Your account has no home station — cannot create users" });
      }
      resolvedHomeLocation = caller.homeLocation;
    }

    // Determine invite vs direct password
    const useInvite = sendInvite === true || !password;

    let rawToken  = null;
    let userStatus = "Active";
    let hashedPw   = "";
    let rawVerifyToken = null;

    if (useInvite) {
      rawToken   = generateInviteToken();
      userStatus = "Pending";
    } else {
      hashedPw = await bcrypt.hash(password, config.bcryptRounds);
      // Direct-password accounts skip the invite link, so nothing else proves
      // the address is real — send a standalone verification link instead.
      // Login is blocked until it's clicked (see authController.login).
      rawVerifyToken = crypto.randomBytes(32).toString("hex");
    }

    // Inherit accountId from the creating Admin's account
    const creator = await prisma.user.findUnique({
      where: { id: req.user.sub },
      select: { accountId: true },
    });

    const user = await prisma.user.create({
      data: {
        email,
        password: hashedPw,
        name,
        phone: phone || undefined,
        employeeId: employeeId || undefined,
        activeRole: defaultRole,
        homeLocation: resolvedHomeLocation,
        isEmployee,
        status: userStatus,
        accountId: creator?.accountId || undefined,
        inviteToken:       rawToken ? rawToken : undefined,
        inviteTokenExpiry: rawToken ? new Date(Date.now() + INVITE_TTL_MS) : undefined,
        emailVerifyToken:       rawVerifyToken ? hashResetToken(rawVerifyToken) : undefined,
        emailVerifyTokenExpiry: rawVerifyToken ? new Date(Date.now() + INVITE_TTL_MS) : undefined,
      },
    });

    // Assign roles
    const roleNames = roles.length > 0 ? roles : [defaultRole];
    for (const roleName of roleNames) {
      if (!VALID_ROLES.includes(roleName)) continue;
      const roleRecord = await prisma.role.findUnique({ where: { name: roleName } });
      if (!roleRecord) continue;
      await prisma.userRole.upsert({
        where: { userId_roleId_stationId: { userId: user.id, roleId: roleRecord.id, stationId: "global" } },
        update: {},
        create: { userId: user.id, roleId: roleRecord.id, stationId: "global" },
      });
    }

    // Always ensure the base Employee role is present
    if (!roleNames.includes("Employee")) {
      const empRole = await prisma.role.findUnique({ where: { name: "Employee" } });
      if (empRole) {
        await prisma.userRole.upsert({
          where: { userId_roleId_stationId: { userId: user.id, roleId: empRole.id, stationId: "global" } },
          update: {},
          create: { userId: user.id, roleId: empRole.id, stationId: "global" },
        });
      }
    }

    let emailResult;
    if (useInvite) {
      emailResult = await sendInviteEmail(email, name, rawToken, defaultRole);
      if (phone) {
        const link = `${config.frontendUrl}/activate?token=${rawToken}`;
        sendSMS(phone, `You've been added to ISMS as ${defaultRole}. Activate your account: ${link}`).catch(() => {});
      }
    } else {
      emailResult = await sendEmailVerificationEmail(email, name, rawVerifyToken);
    }
    if (!emailResult.sent) {
      console.error(`[USERS] ${useInvite ? "Invite" : "Verification"} email failed for ${email}: ${emailResult.reason}`);
    }

    res.status(201).json({
      success: true,
      message: useInvite
        ? (emailResult.sent
            ? `User created. Activation invite sent to ${email}.`
            : `User created, but the activation invite email failed to send (${emailResult.reason}). Use "Resend Invite" once the issue is fixed.`)
        : (emailResult.sent
            ? `User created. A verification email was sent to ${email} — they must verify it before logging in.`
            : `User created, but the verification email failed to send (${emailResult.reason}). Ask them to use "Resend verification email".`),
      data: await buildUserSummary(user),
      emailSent: emailResult.sent,
      ...(!emailResult.sent ? { emailError: emailResult.reason } : {}),
      // Admin-facing manual fallback — lets the invite be shared through another
      // channel (WhatsApp/Slack/etc.) if the email bounces or lands in spam.
      ...(useInvite ? { inviteLink: `${config.frontendUrl}/activate?token=${rawToken}` } : {}),
    });
  } catch (err) {
    next(err);
  }
}

// ── GET /users/:id ────────────────────────────────────────────────────────────
// Admin: any user.
// Others: only users at their own station.

async function getUser(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isAdmin) {
      const caller = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { homeLocation: true },
      });
      if (caller?.homeLocation !== user.homeLocation) {
        return res.status(403).json({ success: false, message: "Access denied" });
      }
    }

    const permCodes = await getEffectivePermissions(user.id, "global");
    const summary   = await buildUserSummary(user);
    res.json({ success: true, data: { ...summary, permissions: Array.from(permCodes) } });
  } catch (err) {
    next(err);
  }
}

// ── PUT /users/:id ────────────────────────────────────────────────────────────

async function updateUser(req, res, next) {
  try {
    const { id } = req.params;
    const { name, phone, homeLocation } = req.body;

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isAdmin) {
      const caller = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { homeLocation: true },
      });
      if (caller?.homeLocation !== user.homeLocation) {
        return res.status(403).json({ success: false, message: "Access denied" });
      }
    }

    const data = {
      name:  name  !== undefined ? (name  || undefined) : undefined,
      phone: phone !== undefined ? (phone || null)      : undefined,
    };
    if (isAdmin && homeLocation !== undefined) {
      data.homeLocation = homeLocation || null;
    }

    const updated = await prisma.user.update({ where: { id }, data });
    res.json({ success: true, message: "User updated", data: await buildUserSummary(updated) });
  } catch (err) {
    next(err);
  }
}

// ── PUT /users/:id/roles ──────────────────────────────────────────────────────
// Replaces all global role assignments. Admin only (protected at route level).

async function assignRoles(req, res, next) {
  try {
    const { id } = req.params;
    const { roles } = req.body;

    if (!Array.isArray(roles) || roles.length === 0) {
      return res.status(422).json({ success: false, message: "roles must be a non-empty array" });
    }
    const invalid = roles.filter(r => !VALID_ROLES.includes(r));
    if (invalid.length > 0) {
      return res.status(422).json({ success: false, message: `Invalid roles: ${invalid.join(", ")}` });
    }

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    // Non-admins can only manage users at their own station
    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isAdmin) {
      const caller = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { homeLocation: true },
      });
      if (caller?.homeLocation !== user.homeLocation) {
        return res.status(403).json({ success: false, message: "Access denied" });
      }
    }

    // Remove all existing global role assignments
    const existingGlobal = await prisma.userRole.findMany({ where: { userId: id, stationId: "global" } });
    await prisma.userRole.deleteMany({ where: { id: { in: existingGlobal.map(r => r.id) } } });

    const finalRoles = [...new Set([...roles, "Employee"])];
    for (const roleName of finalRoles) {
      const roleRecord = await prisma.role.findUnique({ where: { name: roleName } });
      if (!roleRecord) continue;
      await prisma.userRole.create({ data: { userId: id, roleId: roleRecord.id, stationId: "global" } });
    }

    if (!finalRoles.includes(user.activeRole)) {
      await prisma.user.update({ where: { id }, data: { activeRole: finalRoles[0] } });
    }

    invalidateCache(id);
    res.json({ success: true, message: "Roles updated", data: await buildUserSummary(await prisma.user.findUnique({ where: { id } })) });
  } catch (err) {
    next(err);
  }
}

// ── PUT /users/:id/status ─────────────────────────────────────────────────────

async function updateUserStatus(req, res, next) {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!VALID_STATUSES.includes(status)) {
      return res.status(422).json({ success: false, message: `Status must be one of: ${VALID_STATUSES.join(", ")}` });
    }

    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    if (id === req.user.sub && status !== "Active") {
      return res.status(403).json({ success: false, message: "You cannot deactivate your own account" });
    }

    // Non-admins can only manage users at their own station
    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isAdmin) {
      const caller = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { homeLocation: true },
      });
      if (caller?.homeLocation !== user.homeLocation) {
        return res.status(403).json({ success: false, message: "Access denied" });
      }
    }

    const updated = await prisma.user.update({ where: { id }, data: { status } });

    if (status !== "Active") {
      await prisma.refreshToken.updateMany({ where: { userId: id, revoked: false }, data: { revoked: true } });
      invalidateCache(id);
    }

    res.json({ success: true, message: `User status updated to ${status}`, data: await buildUserSummary(updated) });
  } catch (err) {
    next(err);
  }
}

// ── POST /users/:id/resend-invite ─────────────────────────────────────────────
// Admin resends activation invite for a Pending user.

async function resendInvite(req, res, next) {
  try {
    const { id } = req.params;
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    if (user.status !== "Pending") {
      return res.status(400).json({ success: false, message: "User account is already activated" });
    }

    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isAdmin) {
      const caller = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true } });
      if (caller?.homeLocation !== user.homeLocation) {
        return res.status(403).json({ success: false, message: "Access denied" });
      }
    }

    const rawToken = generateInviteToken();
    await prisma.user.update({
      where: { id },
      data: {
        inviteToken: rawToken,
        inviteTokenExpiry: new Date(Date.now() + INVITE_TTL_MS),
      },
    });

    const emailResult = await sendInviteEmail(user.email, user.name, rawToken, user.activeRole);
    if (user.phone) {
      const link = `${config.frontendUrl}/activate?token=${rawToken}`;
      sendSMS(user.phone, `Your ISMS activation link (expires 48h): ${link}`).catch(() => {});
    }
    if (!emailResult.sent) {
      console.error(`[USERS] Resend invite email failed for ${user.email}: ${emailResult.reason}`);
    }

    res.json({
      success: true,
      message: emailResult.sent
        ? `Invite resent to ${user.email}`
        : `Invite token refreshed, but the email failed to send (${emailResult.reason}). Try again shortly.`,
      emailSent: emailResult.sent,
      ...(!emailResult.sent ? { emailError: emailResult.reason } : {}),
      inviteLink: `${config.frontendUrl}/activate?token=${rawToken}`,
    });
  } catch (err) {
    next(err);
  }
}

// ── POST /users/bulk-invite-from-hr ──────────────────────────────────────────
// Takes an array of { employeeId, email?, name?, roles, homeLocation? }.
// For each:
//   - employeeId with userId=null → creates a Pending user, links to employee
//   - employeeId with userId + status=Pending → refreshes invite token
// Returns an array of { employeeId, email, inviteLink? } results.

async function bulkInviteFromHr(req, res, next) {
  try {
    const { employees: entries = [] } = req.body;
    if (!Array.isArray(entries) || entries.length === 0) {
      return res.status(422).json({ success: false, message: "employees array is required" });
    }

    const creator = await prisma.user.findUnique({
      where: { id: req.user.sub },
      select: { accountId: true, homeLocation: true },
    });

    const results = [];

    for (const entry of entries) {
      const { employeeId, email, name: empName, roles = ["Employee"], homeLocation } = entry;

      const emp = await prisma.employee.findUnique({
        where: { id: employeeId },
        include: { user: true },
      });
      if (!emp) { results.push({ employeeId, error: "Employee not found" }); continue; }

      const rawToken = generateInviteToken();
      const tokenExpiry = new Date(Date.now() + INVITE_TTL_MS);
      let userId = emp.userId;
      let userEmail = email;

      if (!userId) {
        // Truly unlinked — create a Pending system user
        if (!email || !empName) { results.push({ employeeId, error: "email and name required for unlinked employee" }); continue; }
        const exists = await prisma.user.findUnique({ where: { email } });
        if (exists) { results.push({ employeeId, email, error: "Email already in use" }); continue; }

        const resolvedHome = homeLocation || emp.stationId || creator?.homeLocation || undefined;
        const newUser = await prisma.user.create({
          data: {
            email,
            password: "",
            name: empName,
            isEmployee: true,
            employeeId: emp.employeeNumber,
            activeRole: roles[0] || "Employee",
            homeLocation: resolvedHome,
            accountId: creator?.accountId || undefined,
            status: "Pending",
            inviteToken: rawToken,
            inviteTokenExpiry: tokenExpiry,
          },
        });

        // Assign roles
        const roleNames = roles.length > 0 ? [...new Set([...roles, "Employee"])] : ["Employee"];
        for (const roleName of roleNames) {
          const roleRecord = await prisma.role.findUnique({ where: { name: roleName } });
          if (!roleRecord) continue;
          await prisma.userRole.upsert({
            where: { userId_roleId_stationId: { userId: newUser.id, roleId: roleRecord.id, stationId: "global" } },
            update: {},
            create: { userId: newUser.id, roleId: roleRecord.id, stationId: "global" },
          });
        }

        // Link employee to the new user
        await prisma.employee.update({
          where: { id: emp.id },
          data: { userId: newUser.id, name: null },
        });
        userId = newUser.id;
        userEmail = email;
      } else {
        // Already has a user — refresh invite token
        userEmail = emp.user?.email || email;
        await prisma.user.update({
          where: { id: userId },
          data: { inviteToken: rawToken, inviteTokenExpiry: tokenExpiry, status: "Pending" },
        });
        // Update roles if provided
        if (roles.length > 0) {
          const roleNames = [...new Set([...roles, "Employee"])];
          for (const roleName of roleNames) {
            const roleRecord = await prisma.role.findUnique({ where: { name: roleName } });
            if (!roleRecord) continue;
            await prisma.userRole.upsert({
              where: { userId_roleId_stationId: { userId, roleId: roleRecord.id, stationId: "global" } },
              update: {},
              create: { userId, roleId: roleRecord.id, stationId: "global" },
            });
          }
        }
      }

      const userName = emp.user?.name || empName || "Staff Member";
      const emailResult = await sendInviteEmail(userEmail, userName, rawToken, roles[0] || "Employee");
      if (!emailResult.sent) {
        console.error(`[USERS] Bulk invite email failed for ${userEmail}: ${emailResult.reason}`);
      }

      results.push({
        employeeId,
        email: userEmail,
        name: userName,
        emailSent: emailResult.sent,
        ...(emailResult.sent ? {} : { emailError: emailResult.reason }),
      });
    }

    res.json({ success: true, data: results });
  } catch (err) {
    next(err);
  }
}

// ── GET /users/:id/sessions ───────────────────────────────────────────────────
// Admin/Manager: view active sessions for a user they can manage.

async function listUserSessions(req, res, next) {
  try {
    const { id } = req.params;
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isAdmin) {
      const caller = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true } });
      if (caller?.homeLocation !== user.homeLocation) {
        return res.status(403).json({ success: false, message: "Access denied" });
      }
    }

    const sessions = await prisma.refreshToken.findMany({
      where: { userId: id, revoked: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, ipAddress: true, userAgent: true, createdAt: true, expiresAt: true },
    });

    res.json({ success: true, data: sessions });
  } catch (err) {
    next(err);
  }
}

// ── DELETE /users/:id/sessions ────────────────────────────────────────────────
// Admin/Manager: force logout — revokes every active session for a user (e.g. a
// lost/compromised device, or a terminated employee's still-open shared terminal).

async function forceLogoutUser(req, res, next) {
  try {
    const { id } = req.params;
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isAdmin) {
      const caller = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true } });
      if (caller?.homeLocation !== user.homeLocation) {
        return res.status(403).json({ success: false, message: "Access denied" });
      }
    }

    const { count } = await prisma.refreshToken.updateMany({ where: { userId: id, revoked: false }, data: { revoked: true } });
    invalidateCache(id);

    res.json({ success: true, message: `${count} active session(s) revoked` });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listUsers, createUser, getUser, updateUser, assignRoles, updateUserStatus, resendInvite, bulkInviteFromHr,
  listUserSessions, forceLogoutUser,
};
