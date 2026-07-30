"use strict";
const { Router } = require("express");
const rateLimit = require("express-rate-limit");
const { authenticate } = require("../middleware/auth");
const {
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
} = require("../controllers/authController");
const {
  loginRules,
  changePasswordRules,
  forgotPasswordRules,
  resetPasswordRules,
  switchRoleRules,
  validate,
} = require("../utils/validators");

const router = Router();

// 5 attempts per IP+email per 15 minutes — per spec §20.1
// Keying on IP+email prevents cross-account rate limit consumption while
// still blocking targeted brute-force against a specific account.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skip: () => process.env.NODE_ENV === "test",
  keyGenerator: (req) => {
    const ip = (req.ip || "").replace(/^::ffff:/, "");
    return `login:${ip}:${(req.body?.email || "").toLowerCase()}`;
  },
  validate: { xForwardedForHeader: false, keyGeneratorIpFallback: false },
  message: { success: false, message: "Too many login attempts. Please try again in 15 minutes." },
  standardHeaders: true,
  legacyHeaders: false,
});

const forgotLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  skip: () => process.env.NODE_ENV === "test",
  message: { success: false, message: "Too many reset requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

// ── Public routes ─────────────────────────────────────────────────────────────
router.post("/login",             loginLimiter,   loginRules,          validate, login);
router.post("/login/otp",         loginLimiter,                                  verifyLoginOtp);
router.post("/refresh",                                                           refresh);
router.post("/password/reset",    forgotLimiter,  forgotPasswordRules, validate, requestPasswordReset);
router.post("/password/confirm",                  resetPasswordRules,  validate, confirmPasswordReset);

// Invite / account activation (public — user has no token yet)
router.get( "/invite/:token",                     getInvite);
router.post("/invite/accept",                     acceptInvite);

// Standalone email verification (public — user has no session yet)
router.post("/verify-email",                      verifyEmail);
router.post("/verify-email/resend", forgotLimiter,                              resendEmailVerification);

// ── Protected routes ──────────────────────────────────────────────────────────
router.post("/logout",            authenticate,                                   logout);
router.get( "/me",                authenticate,                                   getMe);
router.get( "/my-account",        authenticate,                                   getMyAccount);
router.put( "/my-account",        authenticate,                                   updateMyAccount);
router.put( "/profile",           authenticate,                                   updateProfile);
router.put( "/change-password",   authenticate,  changePasswordRules, validate,  changePassword);
router.post("/password/verify",   authenticate,                                   verifyCurrentPassword);
router.put( "/switch-role",       authenticate,  switchRoleRules,     validate,  switchRole);

// Quick-unlock PIN — POS lock-screen (see project memory: session-management ideas)
router.put(  "/pin",              authenticate,                                   setPin);
router.delete("/pin",             authenticate,                                   clearPin);
router.post( "/pin/verify",       authenticate,                                   verifyPin);

// Active sessions (self-service — see other devices, revoke one)
router.get(   "/sessions",        authenticate,                                   listSessions);
router.get(   "/sessions/all",    authenticate,                                   listAllSessions);
router.delete("/sessions/:id",    authenticate,                                   revokeSession);
router.get(   "/session/check",   authenticate,                                   checkSession);

module.exports = router;
