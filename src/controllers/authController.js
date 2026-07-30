"use strict";
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const prisma = require("../config/prisma");
const {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  hashResetToken,
  generateResetToken,
  generateOtpChallengeToken,
  verifyOtpChallengeToken,
} = require("../utils/jwt");
const { config } = require("../config/env");
const { getEffectivePermissions, hasPermission, invalidateCache } = require("../services/permissionService");
const { sendSMS } = require("../services/smsService");
const { sendInviteEmail, sendEmailVerificationEmail, sendLoginOtpEmail } = require("../services/emailService");

const INVITE_TTL_MS = 48 * 60 * 60 * 1000;

const LOGIN_MAX_ATTEMPTS = 5;
const LOCKOUT_MINUTES    = 15;

// Refresh-token rotation: a token that's already been rotated but is presented
// again within this window is treated as a benign race (e.g. two near-simultaneous
// requests from the same client), not theft — it's re-rotated instead of nuking
// every session. Reuse *after* this window elapses is treated as a real replay.
const REFRESH_REUSE_GRACE_MS = 20 * 1000;

// Absolute session lifetime cap. The refresh cookie itself slides forward on every
// rotation (each new token gets a fresh 7-day expiresAt), so an active session never
// hits that ceiling — this separate, non-sliding cap forces a full re-login
// periodically even for a continuously-active session, bounding how long a stolen
// cookie stays useful.
const ABSOLUTE_SESSION_MAX_MS = 30 * 24 * 60 * 60 * 1000;

// "Trust this device" — skips the login-OTP challenge for this long after the user
// opts in once.
const TRUSTED_DEVICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// ── helpers ──────────────────────────────────────────────────────────────────

async function buildUserResponse(user) {
  const userRoles = await prisma.userRole.findMany({
    where: { userId: user.id },
    include: { role: true },
  });
  const roles = [...new Set(userRoles.map(ur => ur.role.name))];
  const permSet = await getEffectivePermissions(user.id, "global");

  // homeLocation is stored as a station ID — resolve to name for the frontend
  let homeLocationName = undefined;
  if (user.homeLocation) {
    const station = await prisma.station.findUnique({
      where: { id: user.homeLocation },
      select: { name: true },
    });
    homeLocationName = station?.name ?? undefined;
  }

  // Module/business assignment from the linked Employee record — used by the
  // frontend to scope operational (non-managerial) roles to only the specific
  // businesses they were assigned to during onboarding.
  let workModules = undefined;
  if (user.isEmployee) {
    const employee = await prisma.employee.findUnique({ where: { userId: user.id }, select: { workModules: true } });
    if (employee?.workModules) {
      try { workModules = JSON.parse(employee.workModules); } catch { workModules = undefined; }
    }
  }

  return {
    id: user.id,
    accountId: user.accountId ?? undefined,
    name: user.name,
    email: user.email,
    phone: user.phone ?? undefined,
    roles,
    activeRole: user.activeRole,
    isEmployee: user.isEmployee,
    permissions: Array.from(permSet),
    homeLocation: homeLocationName,
    employeeId: user.employeeId,
    status: user.status,
    lastLogin: user.lastLogin,
    createdAt: user.createdAt,
    hasPin: !!user.pinHash,
    workModules,
  };
}

function buildTokenPayload(user) {
  return { sub: user.id, email: user.email, activeRole: user.activeRole, accountId: user.accountId ?? null };
}

function hashToken(raw) {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

/** Generate a cryptographically random 6-digit OTP string. */
function generateOTP() {
  // Uniform distribution: draw until we get a value < 1_000_000
  let n;
  do { n = crypto.randomBytes(4).readUInt32BE(0); } while (n >= 4_000_000_000);
  return String(n % 1_000_000).padStart(6, "0");
}

function setRefreshCookie(res, token) {
  res.cookie("refresh_token", token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: config.isProd ? "strict" : "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/api/v1/auth",
  });
}

function clearRefreshCookie(res) {
  res.clearCookie("refresh_token", { path: "/api/v1/auth" });
}

function setTrustedDeviceCookie(res, token) {
  res.cookie("trusted_device", token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: config.isProd ? "strict" : "lax",
    maxAge: TRUSTED_DEVICE_TTL_MS,
    path: "/api/v1/auth",
  });
}

/**
 * @param {string} userId
 * @param {import('express').Request} req
 * @param {Date} [sessionCreatedAt] - carried forward from the parent token on
 *   rotation so the absolute session cap is measured from the original login,
 *   not from the most recent refresh.
 */
async function issueRefreshToken(userId, req, sessionCreatedAt) {
  const raw = generateRefreshToken({ sub: userId });
  await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: hashToken(raw),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      sessionCreatedAt: sessionCreatedAt || new Date(),
      ipAddress: req.ip,
      userAgent: req.headers["user-agent"] || "",
    },
  });
  return raw;
}

async function writeAudit(userId, action, subject, detail, req) {
  try {
    await prisma.auditLog.create({
      data: {
        userId,
        action,
        subject,
        detail,
        ipAddress: req.ip,
        userAgent: req.headers["user-agent"] || "",
      },
    });
  } catch { /* non-critical */ }
}

// ── Session anomaly detection ─────────────────────────────────────────────────
// After issuing a new session, check if the login IP differs from the most
// recent previous session. If so, send an SMS warning to the user.

async function detectSessionAnomaly(userId, currentIP, req) {
  if (!currentIP) return;

  // The two most recent tokens: [0] = just created, [1] = previous
  const recent = await prisma.refreshToken.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 2,
  });

  const previous = recent[1];
  if (!previous || !previous.ipAddress || previous.ipAddress === currentIP) return;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { phone: true, email: true },
  });

  const msg = `ISMS Security: New login to your account from ${currentIP}. Previous session was from ${previous.ipAddress}. If this wasn't you, change your password immediately.`;

  if (user?.phone) {
    await sendSMS(user.phone, msg);
  }

  await writeAudit(userId, "auth.session.anomaly", "security",
    `New IP login: ${currentIP} (previous: ${previous.ipAddress})`, req);
}

// ── Account lockout helpers ───────────────────────────────────────────────────

async function notifyAdminsOfLockout(email, ip) {
  const admins = await prisma.user.findMany({
    where: {
      status: "Active",
      userRoles: { some: { role: { name: "Admin" } } },
    },
    select: { phone: true },
  });

  const phones = admins.map(a => a.phone).filter(Boolean);
  if (phones.length === 0) return;

  await sendSMS(phones,
    `ISMS Security Alert: Account ${email} locked after ${LOGIN_MAX_ATTEMPTS} failed login attempts from IP ${ip}.`
  );
}

// ── controllers ──────────────────────────────────────────────────────────────

async function login(req, res, next) {
  try {
    const { email, password } = req.body;

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      // Generic message — don't reveal whether email exists
      return res.status(401).json({ success: false, message: "Invalid email or password" });
    }

    // ── Lockout check ────────────────────────────────────────────────────────
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutesLeft = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000);
      return res.status(423).json({
        success: false,
        message: `Account temporarily locked. Try again in ${minutesLeft} minute(s).`,
        code: "ACCOUNT_LOCKED",
      });
    }

    if (user.status === "Pending") {
      return res.status(403).json({
        success: false,
        message: "Account not activated. Check your email or SMS for an activation link.",
        code: "ACCOUNT_PENDING",
      });
    }
    if (user.status !== "Active") {
      return res.status(403).json({
        success: false,
        message: `Account is ${user.status.toLowerCase()}. Contact your administrator.`,
      });
    }

    // ── Password check ───────────────────────────────────────────────────────
    const passwordMatch = await bcrypt.compare(password, user.password);
    if (!passwordMatch) {
      const attempts = user.loginAttempts + 1;
      const reachedLimit = attempts >= LOGIN_MAX_ATTEMPTS;

      await prisma.user.update({
        where: { id: user.id },
        data: {
          loginAttempts: reachedLimit ? 0 : attempts,
          lockedUntil: reachedLimit
            ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000)
            : null,
        },
      });

      await writeAudit(user.id, "auth.login.failed", user.email,
        `Failed login attempt ${attempts}${reachedLimit ? " — account locked" : ""}`, req);

      if (reachedLimit) {
        // Fire-and-forget — don't delay the 401 response
        notifyAdminsOfLockout(user.email, req.ip).catch(() => {});
        return res.status(423).json({
          success: false,
          message: `Too many failed attempts. Account locked for ${LOCKOUT_MINUTES} minutes.`,
          code: "ACCOUNT_LOCKED",
        });
      }

      return res.status(401).json({ success: false, message: "Invalid email or password" });
    }

    // ── Email verification gate ──────────────────────────────────────────────
    // Every user must prove control of their email — either by completing the
    // invite-accept flow (acceptInvite sets emailVerifiedAt automatically) or,
    // for accounts created with a direct password, by clicking the standalone
    // verification link sent at creation time.
    if (!user.emailVerifiedAt) {
      return res.status(403).json({
        success: false,
        message: "Please verify your email address before logging in. Check your inbox, or request a new verification link.",
        code: "EMAIL_NOT_VERIFIED",
      });
    }

    // ── Login OTP gate (per role, admin-configurable via Settings → Roles) ───
    const activeRoleRecord = await prisma.role.findUnique({
      where: { name: user.activeRole },
      select: { requiresOtpLogin: true },
    });
    if (activeRoleRecord?.requiresOtpLogin) {
      // Skip the challenge on a device the user previously marked as trusted.
      const trustedRaw = req.cookies?.trusted_device;
      if (trustedRaw) {
        const trusted = await prisma.trustedDevice.findUnique({ where: { tokenHash: hashToken(trustedRaw) } });
        if (trusted && trusted.userId === user.id && trusted.trustedUntil > new Date()) {
          await completeLogin(user, req, res, "auth.login", "Successful login (trusted device — OTP skipped)");
          return;
        }
      }

      const otp    = generateOTP();
      const expiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
      await prisma.user.update({
        where: { id: user.id },
        data: { loginOtpHash: hashResetToken(otp), loginOtpExpiry: expiry },
      });

      const challenge = generateOtpChallengeToken(user.id);
      await writeAudit(user.id, "auth.login.otp.requested", user.email, "Login OTP requested", req);

      // Login OTP is delivered by email only (not SMS) — keeps it out of view on a
      // shared POS screen and off the phone's lock-screen notification banner.
      const emailResult = await sendLoginOtpEmail(user.email, user.name, otp);
      if (!emailResult.sent) {
        console.error(`[AUTH] Login OTP email failed for ${user.email}: ${emailResult.reason}`);
      }

      return res.json({
        success: true,
        requiresOtp: true,
        message: emailResult.sent
          ? "Enter the code sent to your registered email to finish logging in."
          : "We couldn't send the verification email right now. Please try again shortly or contact your administrator.",
        data: { otpChallenge: challenge },
      });
    }

    await completeLogin(user, req, res, "auth.login", "Successful login");
  } catch (err) {
    next(err);
  }
}

// Shared tail for both the direct-login success path and the post-OTP
// completion path — issues tokens, records the session, and responds.
async function completeLogin(user, req, res, auditAction, auditDetail) {
  const accessToken = generateAccessToken(buildTokenPayload(user));
  const rawRefresh  = await issueRefreshToken(user.id, req);

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLogin: new Date(), loginAttempts: 0, lockedUntil: null },
  });

  // Session anomaly detection — async, non-blocking
  detectSessionAnomaly(user.id, req.ip, req).catch(() => {});

  setRefreshCookie(res, rawRefresh);
  await writeAudit(user.id, auditAction, user.email, auditDetail, req);

  res.json({
    success: true,
    message: "Login successful",
    data: { accessToken, user: await buildUserResponse(user) },
  });
}

async function verifyLoginOtp(req, res, next) {
  try {
    const { otpChallenge, otp, trustDevice } = req.body;
    if (!otpChallenge || !otp) {
      return res.status(422).json({ success: false, message: "otpChallenge and otp are required" });
    }

    let payload;
    try { payload = verifyOtpChallengeToken(otpChallenge); }
    catch { return res.status(401).json({ success: false, message: "OTP challenge expired or invalid. Please log in again." }); }

    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.loginOtpHash || !user.loginOtpExpiry) {
      return res.status(401).json({ success: false, message: "No pending OTP for this session. Please log in again." });
    }
    if (user.loginOtpExpiry < new Date()) {
      return res.status(401).json({ success: false, message: "OTP has expired. Please log in again." });
    }
    if (hashResetToken(otp) !== user.loginOtpHash) {
      await writeAudit(user.id, "auth.login.otp.failed", user.email, "Incorrect login OTP", req);
      return res.status(401).json({ success: false, message: "Incorrect code" });
    }

    await prisma.user.update({ where: { id: user.id }, data: { loginOtpHash: null, loginOtpExpiry: null } });

    if (trustDevice) {
      const rawDeviceToken = generateResetToken();
      await prisma.trustedDevice.create({
        data: {
          userId: user.id,
          tokenHash: hashToken(rawDeviceToken),
          trustedUntil: new Date(Date.now() + TRUSTED_DEVICE_TTL_MS),
          ipAddress: req.ip,
          userAgent: req.headers["user-agent"] || "",
        },
      });
      setTrustedDeviceCookie(res, rawDeviceToken);
      await writeAudit(user.id, "auth.device.trusted", user.email, "Device marked as trusted — future logins skip OTP", req);
    }

    await completeLogin(user, req, res, "auth.login.otp", "Successful login (OTP verified)");
  } catch (err) {
    next(err);
  }
}

async function logout(req, res, next) {
  try {
    const userId    = req.user?.sub;
    const rawToken  = req.cookies?.refresh_token;

    if (userId) {
      if (rawToken) {
        await prisma.refreshToken.updateMany({
          where: { userId, tokenHash: hashToken(rawToken), revoked: false },
          data: { revoked: true },
        });
      } else {
        await prisma.refreshToken.updateMany({
          where: { userId, revoked: false },
          data: { revoked: true },
        });
      }
      invalidateCache(userId);
      await writeAudit(userId, "auth.logout", "session", "User logged out", req);
    }

    clearRefreshCookie(res);
    res.json({ success: true, message: "Logged out successfully" });
  } catch (err) {
    next(err);
  }
}

async function refresh(req, res, next) {
  try {
    const rawToken = req.cookies?.refresh_token;
    if (!rawToken) {
      return res.status(401).json({
        success: false, message: "Refresh token not found", code: "NO_REFRESH_TOKEN",
      });
    }

    const incomingHash = hashToken(rawToken);
    const existingRecord = await prisma.refreshToken.findUnique({ where: { tokenHash: incomingHash } });

    if (existingRecord?.revoked) {
      // Explicitly revoked (logout, password change, or a prior confirmed-reuse
      // event) — always a hard stop, no grace window applies here.
      clearRefreshCookie(res);
      return res.status(401).json({
        success: false, message: "Invalid or expired refresh token", code: "INVALID_REFRESH_TOKEN",
      });
    }

    if (existingRecord?.rotatedAt) {
      const ageMs = Date.now() - existingRecord.rotatedAt.getTime();
      if (ageMs > REFRESH_REUSE_GRACE_MS) {
        // Reused well after it was rotated out — a real replay, not a race. Kill
        // every session on the account.
        await prisma.refreshToken.updateMany({
          where: { userId: existingRecord.userId },
          data: { revoked: true },
        });
        clearRefreshCookie(res);
        await writeAudit(existingRecord.userId, "auth.refresh.reuse", "security",
          "Refresh token reuse detected — all sessions revoked", req);
        return res.status(401).json({
          success: false, message: "Token reuse detected. Please log in again.", code: "TOKEN_REUSE",
        });
      }
      // Within the grace window — treat as a benign concurrent-request race
      // (e.g. two in-flight requests both triggered a refresh) and let it rotate
      // again rather than punishing the whole session.
    }

    if (!existingRecord || existingRecord.expiresAt < new Date()) {
      clearRefreshCookie(res);
      return res.status(401).json({
        success: false, message: "Invalid or expired refresh token", code: "INVALID_REFRESH_TOKEN",
      });
    }

    if (Date.now() - existingRecord.sessionCreatedAt.getTime() > ABSOLUTE_SESSION_MAX_MS) {
      await prisma.refreshToken.updateMany({
        where: { userId: existingRecord.userId },
        data: { revoked: true },
      });
      clearRefreshCookie(res);
      await writeAudit(existingRecord.userId, "auth.refresh.max_age", "security",
        "Session exceeded absolute lifetime cap — all sessions on this chain revoked", req);
      return res.status(401).json({
        success: false, message: "Your session has expired for security. Please log in again.", code: "SESSION_MAX_AGE",
      });
    }

    try { verifyRefreshToken(rawToken); } catch {
      clearRefreshCookie(res);
      return res.status(401).json({
        success: false, message: "Invalid or expired refresh token", code: "INVALID_REFRESH_TOKEN",
      });
    }

    const user = await prisma.user.findUnique({ where: { id: existingRecord.userId } });
    if (!user) {
      clearRefreshCookie(res);
      return res.status(401).json({ success: false, message: "User not found", code: "USER_NOT_FOUND" });
    }
    if (user.status !== "Active") {
      clearRefreshCookie(res);
      return res.status(403).json({ success: false, message: "Account is no longer active" });
    }

    // Rotate token — mark superseded (not hard-revoked) so the grace window above
    // can still recognize and tolerate a near-simultaneous duplicate request.
    await prisma.refreshToken.update({ where: { id: existingRecord.id }, data: { rotatedAt: new Date() } });
    const newAccessToken = generateAccessToken(buildTokenPayload(user));
    const newRawRefresh  = await issueRefreshToken(user.id, req, existingRecord.sessionCreatedAt);
    setRefreshCookie(res, newRawRefresh);

    res.json({ success: true, data: { accessToken: newAccessToken } });
  } catch (err) {
    next(err);
  }
}

async function getMe(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });
    res.json({ success: true, data: { user: await buildUserResponse(user) } });
  } catch (err) {
    next(err);
  }
}

// ── GET /auth/my-account  — branding for the current user's business account ──

async function getMyAccount(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { accountId: true } });
    if (!user?.accountId) return res.json({ success: true, data: null });
    const account = await prisma.account.findUnique({
      where: { id: user.accountId },
      select: { id: true, name: true, slug: true, logo: true, tagline: true, website: true, address: true, country: true, contactEmail: true, contactPhone: true, status: true },
    });
    res.json({ success: true, data: account });
  } catch (err) { next(err); }
}

// ── PUT /auth/my-account  — Admin updates their own account branding ──────────

async function updateMyAccount(req, res, next) {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { accountId: true } });
    if (!user?.accountId) return res.status(403).json({ success: false, message: "Not associated with a business account" });

    const { name, logo, tagline, website, address, country, contactEmail, contactPhone } = req.body;

    // Guard logo size (~2MB base64 limit)
    if (logo && logo.length > 2_500_000) {
      return res.status(422).json({ success: false, message: "Logo file too large. Maximum 1.5 MB." });
    }

    const updated = await prisma.account.update({
      where: { id: user.accountId },
      data: {
        name:         name         !== undefined ? (name || undefined)         : undefined,
        logo:         logo         !== undefined ? logo                        : undefined,
        tagline:      tagline      !== undefined ? (tagline || null)           : undefined,
        website:      website      !== undefined ? (website || null)           : undefined,
        address:      address      !== undefined ? (address || null)           : undefined,
        country:      country      !== undefined ? (country || null)           : undefined,
        contactEmail: contactEmail !== undefined ? (contactEmail || null)      : undefined,
        contactPhone: contactPhone !== undefined ? (contactPhone || null)      : undefined,
      },
      select: { id: true, name: true, logo: true, tagline: true, website: true, address: true, country: true, contactEmail: true, contactPhone: true, status: true },
    });

    res.json({ success: true, message: "Business profile updated", data: updated });
  } catch (err) { next(err); }
}

async function updateProfile(req, res, next) {
  try {
    const { name, phone } = req.body;
    const user = await prisma.user.update({
      where: { id: req.user.sub },
      data: { name: name || undefined, phone: phone || undefined },
    });
    await writeAudit(user.id, "auth.profile.update", "profile", "Profile updated", req);
    res.json({ success: true, message: "Profile updated", data: { user: await buildUserResponse(user) } });
  } catch (err) {
    next(err);
  }
}

async function changePassword(req, res, next) {
  try {
    const { currentPassword, newPassword } = req.body;
    const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const match = await bcrypt.compare(currentPassword, user.password);
    if (!match) {
      return res.status(400).json({ success: false, message: "Current password is incorrect" });
    }

    const hashed = await bcrypt.hash(newPassword, config.bcryptRounds);
    await prisma.user.update({ where: { id: user.id }, data: { password: hashed } });
    await prisma.refreshToken.updateMany({ where: { userId: user.id, revoked: false }, data: { revoked: true } });

    invalidateCache(user.id);
    clearRefreshCookie(res);
    await writeAudit(user.id, "auth.password.change", "password", "Password changed — all sessions invalidated", req);

    res.json({ success: true, message: "Password changed. Please log in again." });
  } catch (err) {
    next(err);
  }
}

// ── Re-authentication (confirm current password before a sensitive action) ────
// Generic re-auth step for UI flows that need proof-of-presence beyond "you
// have a valid session" — e.g. activating/suspending/deactivating a business
// account. Doesn't mutate anything itself; callers gate their own action on
// a 200 here. Rate-limited by the same login lockout counters would be
// overkill for this — it's a confirm step behind an already-authenticated
// session, not a fresh credential guess — but failures are still audited.
async function verifyCurrentPassword(req, res, next) {
  try {
    const { password } = req.body;
    if (!password) return res.status(422).json({ success: false, message: "password is required" });

    const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      await writeAudit(user.id, "auth.password.verify.failed", "reauth", "Incorrect password on re-auth confirmation", req);
      // 403, not 401 — the caller's access token/session is perfectly valid
      // here (this is a re-auth confirmation gate, not a login attempt), so
      // this must not trip the frontend's generic "401 on an authenticated
      // request means the session is dead" handling in api.ts, which would
      // otherwise force a full logout on a simple mistyped password (same
      // class of bug already fixed for verifyPin — see project_auth_module.md).
      return res.status(403).json({ success: false, message: "Incorrect password", code: "INCORRECT_PASSWORD" });
    }

    res.json({ success: true, message: "Password verified" });
  } catch (err) {
    next(err);
  }
}

// ── OTP Password Reset ────────────────────────────────────────────────────────
// Spec §20.1: 6-digit OTP, 10-minute expiry, single-use, sent via Africa's Talking SMS.

async function requestPasswordReset(req, res, next) {
  try {
    const { email } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });

    if (user) {
      const otp     = generateOTP();
      const expiry  = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

      await prisma.user.update({
        where: { id: user.id },
        data: { resetToken: hashResetToken(otp), resetTokenExpiry: expiry },
      });

      await writeAudit(user.id, "auth.password.reset.request", email, "Password reset OTP requested", req);

      await sendSMS(
        user.phone,
        `Your ISMS password reset code is: ${otp}. It expires in 10 minutes. Do not share it.`,
      );
    }

    // Same response whether the email exists or not — prevents enumeration
    res.json({ success: true, message: "If an account with that email exists, a reset code has been sent to the registered phone number." });
  } catch (err) {
    next(err);
  }
}

async function confirmPasswordReset(req, res, next) {
  try {
    const { token, password } = req.body;

    const user = await prisma.user.findFirst({
      where: {
        resetToken:     hashResetToken(token),
        resetTokenExpiry: { gt: new Date() },
      },
    });

    if (!user) {
      return res.status(400).json({ success: false, message: "Invalid or expired reset code" });
    }

    const hashed = await bcrypt.hash(password, config.bcryptRounds);
    await prisma.user.update({
      where: { id: user.id },
      data: { password: hashed, resetToken: null, resetTokenExpiry: null },
    });

    await prisma.refreshToken.updateMany({ where: { userId: user.id, revoked: false }, data: { revoked: true } });

    invalidateCache(user.id);
    clearRefreshCookie(res);
    await writeAudit(user.id, "auth.password.reset", "password", "Password reset successfully", req);

    res.json({ success: true, message: "Password reset successfully. Please log in." });
  } catch (err) {
    next(err);
  }
}

async function switchRole(req, res, next) {
  try {
    const { role }  = req.body;
    const userId    = req.user.sub;

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const roleRecord = await prisma.role.findUnique({ where: { name: role } });
    if (!roleRecord) {
      return res.status(400).json({ success: false, message: `Role "${role}" does not exist` });
    }

    const userRole = await prisma.userRole.findFirst({ where: { userId, roleId: roleRecord.id } });
    if (!userRole) {
      return res.status(403).json({ success: false, message: `You do not have the ${role} role` });
    }

    const updated = await prisma.user.update({ where: { id: userId }, data: { activeRole: role } });
    invalidateCache(userId);

    const newAccessToken = generateAccessToken(buildTokenPayload(updated));
    await writeAudit(userId, "auth.role.switch", role, `Switched from ${user.activeRole} to ${role}`, req);

    res.json({
      success: true,
      message: `Switched to ${role}`,
      data: { accessToken: newAccessToken, user: await buildUserResponse(updated) },
    });
  } catch (err) {
    next(err);
  }
}

// ── Invite / Account Activation ───────────────────────────────────────────────
// Users created by Admin receive an invite token via email/SMS. They must call
// POST /auth/invite/accept to set a password and activate their account before
// they can log in.

async function getInvite(req, res, next) {
  try {
    const { token } = req.params;
    const user = await prisma.user.findFirst({
      where: {
        inviteToken: token,
        inviteTokenExpiry: { gt: new Date() },
        status: "Pending",
      },
      select: { id: true, name: true, email: true, activeRole: true },
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: "Invite link is invalid or has expired. Request a new one from your administrator.",
        code: "INVALID_INVITE",
      });
    }

    res.json({ success: true, data: user });
  } catch (err) {
    next(err);
  }
}

async function acceptInvite(req, res, next) {
  try {
    const { token, password } = req.body;

    if (!token || !password) {
      return res.status(422).json({ success: false, message: "token and password are required" });
    }
    if (password.length < 8) {
      return res.status(422).json({ success: false, message: "Password must be at least 8 characters" });
    }

    const user = await prisma.user.findFirst({
      where: {
        inviteToken: token,
        inviteTokenExpiry: { gt: new Date() },
        status: "Pending",
      },
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: "Invite link is invalid or has expired. Request a new one from your administrator.",
        code: "INVALID_INVITE",
      });
    }

    const hashed = await bcrypt.hash(password, config.bcryptRounds);
    const activated = await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashed,
        status: "Active",
        inviteToken: null,
        inviteTokenExpiry: null,
        // Only the account owner could have received and opened this link,
        // so completing the invite is itself proof of email ownership — no
        // separate verification step needed for this path.
        emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
      },
    });

    invalidateCache(user.id);
    await writeAudit(user.id, "auth.account.activated", user.email, "Account activated via invite link", req);

    res.json({ success: true, message: "Account activated successfully. You can now log in." });
  } catch (err) {
    next(err);
  }
}

// ── Standalone Email Verification ─────────────────────────────────────────────
// For accounts created with a direct password (no invite link) — the only
// path where nothing else already proves the user controls their inbox.

async function verifyEmail(req, res, next) {
  try {
    const { token } = req.body.token ? req.body : req.params;
    if (!token) return res.status(422).json({ success: false, message: "token is required" });

    const user = await prisma.user.findFirst({
      where: { emailVerifyToken: hashResetToken(token), emailVerifyTokenExpiry: { gt: new Date() } },
    });
    if (!user) {
      return res.status(400).json({
        success: false,
        message: "Verification link is invalid or has expired. Request a new one.",
        code: "INVALID_VERIFY_TOKEN",
      });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date(), emailVerifyToken: null, emailVerifyTokenExpiry: null },
    });
    await writeAudit(user.id, "auth.email.verified", user.email, "Email address verified", req);

    res.json({ success: true, message: "Email verified. You can now log in." });
  } catch (err) {
    next(err);
  }
}

async function resendEmailVerification(req, res, next) {
  try {
    const { email } = req.body;
    const user = await prisma.user.findUnique({ where: { email } });

    if (user && !user.emailVerifiedAt) {
      const rawToken = generateResetToken();
      await prisma.user.update({
        where: { id: user.id },
        data: { emailVerifyToken: hashResetToken(rawToken), emailVerifyTokenExpiry: new Date(Date.now() + 48 * 60 * 60 * 1000) },
      });
      const emailResult = await sendEmailVerificationEmail(user.email, user.name, rawToken);
      if (!emailResult.sent) {
        console.error(`[AUTH] Verification email failed for ${user.email}: ${emailResult.reason}`);
      }
      await writeAudit(user.id, "auth.email.verify.resent", user.email, "Verification email resent", req);
    }

    // Same response whether the account exists, or is already verified — avoids enumeration
    res.json({ success: true, message: "If an unverified account with that email exists, a new verification link has been sent." });
  } catch (err) {
    next(err);
  }
}

// ── Quick-unlock PIN (POS lock screen) ────────────────────────────────────────
// A short PIN a user can set to re-unlock a terminal they locked themselves,
// avoiding a full re-login between customers. Verified server-side (not just in
// the frontend) so it can't be bypassed by inspecting client JS — the underlying
// JWT session is untouched throughout; this only gates the lock-screen overlay.

async function setPin(req, res, next) {
  try {
    const { pin, currentPassword } = req.body;
    if (!pin || !/^\d{4,6}$/.test(pin)) {
      return res.status(422).json({ success: false, message: "PIN must be 4-6 digits" });
    }
    if (!currentPassword) {
      return res.status(422).json({ success: false, message: "currentPassword is required to set a PIN" });
    }

    const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const match = await bcrypt.compare(currentPassword, user.password);
    if (!match) return res.status(400).json({ success: false, message: "Current password is incorrect" });

    const pinHash = await bcrypt.hash(pin, config.bcryptRounds);
    await prisma.user.update({ where: { id: user.id }, data: { pinHash } });
    await writeAudit(user.id, "auth.pin.set", "pin", "Quick-unlock PIN set/changed", req);

    res.json({ success: true, message: "PIN set" });
  } catch (err) { next(err); }
}

async function clearPin(req, res, next) {
  try {
    await prisma.user.update({ where: { id: req.user.sub }, data: { pinHash: null } });
    await writeAudit(req.user.sub, "auth.pin.cleared", "pin", "Quick-unlock PIN removed", req);
    res.json({ success: true, message: "PIN removed" });
  } catch (err) { next(err); }
}

async function verifyPin(req, res, next) {
  try {
    const { pin } = req.body;
    if (!pin) return res.status(422).json({ success: false, message: "pin is required" });

    const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
    if (!user?.pinHash) {
      return res.status(409).json({ success: false, message: "No PIN set for this account", code: "NO_PIN_SET" });
    }

    const match = await bcrypt.compare(pin, user.pinHash);
    if (!match) {
      await writeAudit(user.id, "auth.pin.failed", "pin", "Incorrect quick-unlock PIN attempt", req);
      // 403, not 401 — the caller's access token is perfectly valid here (this
      // is a PIN-lock UI gate, not a re-authentication), so this must not go
      // through the frontend's generic "401 on an authenticated request means
      // the session is dead" handling in api.ts, which would otherwise force
      // a full logout on a simple lock-screen mistype.
      return res.status(403).json({ success: false, message: "Incorrect PIN", code: "INCORRECT_PIN" });
    }

    res.json({ success: true, message: "Unlocked" });
  } catch (err) { next(err); }
}

// ── Session management (self-service) ─────────────────────────────────────────

async function listSessions(req, res, next) {
  try {
    const currentRaw  = req.cookies?.refresh_token;
    const currentHash = currentRaw ? hashToken(currentRaw) : null;

    const sessions = await prisma.refreshToken.findMany({
      where: { userId: req.user.sub, revoked: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, ipAddress: true, userAgent: true, createdAt: true, expiresAt: true, tokenHash: true },
    });

    res.json({
      success: true,
      data: sessions.map(s => ({
        id: s.id,
        ipAddress: s.ipAddress,
        userAgent: s.userAgent,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        current: s.tokenHash === currentHash,
      })),
    });
  } catch (err) { next(err); }
}

// True if the caller holds settings.sessions.manage AND (is a global admin OR
// shares the same account + station as the target user). Mirrors the
// station-scoping pattern used throughout usersController.js.
async function canManageUserSessions(req, targetUserId) {
  const canManage = await hasPermission(req.user.sub, "global", "settings.sessions.manage");
  if (!canManage) return false;

  const isGlobalAdmin = await hasPermission(req.user.sub, "global", "stations.view");
  if (isGlobalAdmin) return true;

  const [caller, target] = await Promise.all([
    prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true, accountId: true } }),
    prisma.user.findUnique({ where: { id: targetUserId }, select: { homeLocation: true, accountId: true } }),
  ]);
  if (!caller || !target) return false;
  if (caller.accountId !== target.accountId) return false;
  return !!caller.homeLocation && caller.homeLocation === target.homeLocation;
}

// ── GET /auth/sessions/all — Admin/Manager: every active session in scope ──────
// Admins (stations.view) see every session on their account; Managers/
// LocationHeads see only sessions belonging to users at their own station.

async function listAllSessions(req, res, next) {
  try {
    const canManage = await hasPermission(req.user.sub, "global", "settings.sessions.manage");
    if (!canManage) return res.status(403).json({ success: false, message: "Access denied" });

    const userWhere = {};
    if (req.user.accountId) userWhere.accountId = req.user.accountId;

    const isGlobalAdmin = await hasPermission(req.user.sub, "global", "stations.view");
    if (!isGlobalAdmin) {
      const caller = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true } });
      if (!caller?.homeLocation) return res.json({ success: true, data: [] });
      userWhere.homeLocation = caller.homeLocation;
    }

    const sessions = await prisma.refreshToken.findMany({
      where: { revoked: false, expiresAt: { gt: new Date() }, user: userWhere },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, ipAddress: true, userAgent: true, createdAt: true, expiresAt: true,
        user: { select: { id: true, name: true, email: true, activeRole: true } },
      },
    });

    res.json({ success: true, data: sessions });
  } catch (err) { next(err); }
}

// ── GET /auth/session/check — cheap read-only poll ────────────────────────────
// Access tokens are self-contained JWTs valid for their full 15-minute life
// regardless of what happens to the underlying refresh-token session — so a
// revoked/force-logged-out device would otherwise keep working normally until
// its access token happens to expire and it happens to hit a 401. The frontend
// polls this on a short interval so a revoke takes effect within seconds
// instead of up to 15 minutes. Deliberately does NOT rotate anything — just a
// read, so it's safe to call frequently.
async function checkSession(req, res) {
  const rawToken = req.cookies?.refresh_token;
  if (!rawToken) return res.status(401).json({ success: false, message: "No active session" });

  const record = await prisma.refreshToken.findUnique({ where: { tokenHash: hashToken(rawToken) } });
  if (!record || record.revoked || record.expiresAt < new Date()) {
    return res.status(401).json({ success: false, message: "Session has been revoked", code: "SESSION_REVOKED" });
  }
  res.json({ success: true });
}

async function revokeSession(req, res, next) {
  try {
    const { id } = req.params;
    const session = await prisma.refreshToken.findUnique({ where: { id } });
    if (!session || session.revoked) {
      return res.status(404).json({ success: false, message: "Session not found" });
    }

    const isOwnSession = session.userId === req.user.sub;
    if (!isOwnSession && !(await canManageUserSessions(req, session.userId))) {
      return res.status(404).json({ success: false, message: "Session not found" });
    }

    await prisma.refreshToken.update({ where: { id }, data: { revoked: true } });
    await writeAudit(req.user.sub, "auth.session.revoked", "session",
      isOwnSession
        ? `Revoked own session from ${session.ipAddress || "unknown IP"}`
        : `Revoked a session for another user (${session.userId})`, req);
    res.json({ success: true, message: "Session revoked" });
  } catch (err) { next(err); }
}

module.exports = {
  login,
  verifyLoginOtp,
  logout,
  refresh,
  getMe,
  getMyAccount,
  updateMyAccount,
  updateProfile,
  changePassword,
  verifyCurrentPassword,
  requestPasswordReset,
  confirmPasswordReset,
  switchRole,
  getInvite,
  acceptInvite,
  verifyEmail,
  resendEmailVerification,
  setPin,
  clearPin,
  verifyPin,
  listSessions,
  listAllSessions,
  revokeSession,
  checkSession,
};
