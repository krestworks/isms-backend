"use strict";
/**
 * Unit tests — pure functions and utilities:
 * JWT helpers, permission service cache, email/SMS dev-mode stubs,
 * bcrypt round-trip, and input validators.
 */

// Set test DB before any prisma imports
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
process.env.SMTP_HOST = "";
process.env.AT_API_KEY = "";

const { generateAccessToken, generateRefreshToken, verifyAccessToken, verifyRefreshToken } = require("../src/utils/jwt");
const { sendInviteEmail, sendPasswordResetEmail } = require("../src/services/emailService");
const { sendSMS } = require("../src/services/smsService");
const { invalidateCache } = require("../src/services/permissionService");
const bcrypt = require("bcryptjs");

// ── JWT utils ─────────────────────────────────────────────────────────────────

describe("JWT utilities", () => {
  const payload = { sub: "user123", email: "test@example.com", activeRole: "Admin" };

  test("generateAccessToken returns a JWT string", () => {
    const token = generateAccessToken(payload);
    expect(typeof token).toBe("string");
    expect(token.split(".").length).toBe(3);
  });

  test("verifyAccessToken decodes a valid access token", () => {
    const token = generateAccessToken(payload);
    const decoded = verifyAccessToken(token);
    expect(decoded.sub).toBe("user123");
    expect(decoded.email).toBe("test@example.com");
    expect(decoded.activeRole).toBe("Admin");
  });

  test("verifyAccessToken throws on tampered token", () => {
    const token = generateAccessToken(payload);
    const tampered = token.slice(0, -5) + "xxxxx";
    expect(() => verifyAccessToken(tampered)).toThrow();
  });

  test("generateRefreshToken returns a JWT string", () => {
    const token = generateRefreshToken({ sub: "user123" });
    expect(typeof token).toBe("string");
    expect(token.split(".").length).toBe(3);
  });

  test("verifyRefreshToken decodes a valid refresh token", () => {
    const token = generateRefreshToken({ sub: "user123" });
    const decoded = verifyRefreshToken(token);
    expect(decoded.sub).toBe("user123");
  });

  test("verifyRefreshToken throws on tampered token", () => {
    const token = generateRefreshToken({ sub: "user123" });
    const tampered = token.slice(0, -3) + "abc";
    expect(() => verifyRefreshToken(tampered)).toThrow();
  });

  test("access token and refresh token are different", () => {
    const access  = generateAccessToken(payload);
    const refresh = generateRefreshToken({ sub: payload.sub });
    expect(access).not.toBe(refresh);
  });
});

// ── bcrypt round-trip ─────────────────────────────────────────────────────────

describe("bcrypt password hashing", () => {
  test("hashes and verifies a password", async () => {
    const plain = "MyPass@123";
    const hash  = await bcrypt.hash(plain, 10);
    const match = await bcrypt.compare(plain, hash);
    expect(match).toBe(true);
  });

  test("rejects incorrect password", async () => {
    const hash  = await bcrypt.hash("CorrectPass@1", 10);
    const match = await bcrypt.compare("WrongPass@1", hash);
    expect(match).toBe(false);
  });

  test("two hashes of the same password are different (salted)", async () => {
    const hash1 = await bcrypt.hash("Same@Pass1", 10);
    const hash2 = await bcrypt.hash("Same@Pass1", 10);
    expect(hash1).not.toBe(hash2);
  });
});

// ── Email service — dev mode ──────────────────────────────────────────────────

describe("emailService — dev mode (no SMTP)", () => {
  test("sendInviteEmail returns { sent: false, dev: true, link } in dev mode", async () => {
    const result = await sendInviteEmail("test@example.com", "Test User", "abc123token", "Admin");
    expect(result.sent).toBe(false);
    expect(result.dev).toBe(true);
    expect(result.link).toMatch(/\/activate\?token=abc123token/);
  });

  test("sendPasswordResetEmail returns { dev: true, otp } in dev mode", async () => {
    const result = await sendPasswordResetEmail("test@example.com", "Test User", "123456");
    expect(result.sent).toBe(false);
    expect(result.dev).toBe(true);
    expect(result.otp).toBe("123456");
  });
});

// ── SMS service — dev mode ────────────────────────────────────────────────────

describe("smsService — dev mode (no AT_API_KEY)", () => {
  test("sendSMS returns { dev: true } in dev mode", async () => {
    const result = await sendSMS("+254700000001", "Test message");
    expect(result.sent).toBe(false);
    expect(result.dev).toBe(true);
  });

  test("sendSMS returns { reason: no_recipients } for empty array", async () => {
    const result = await sendSMS([], "Test message");
    expect(result.reason).toBe("no_recipients");
  });

  test("sendSMS accepts array of phone numbers", async () => {
    const result = await sendSMS(["+254700000001", "+254700000002"], "Bulk message");
    expect(result.dev).toBe(true);
  });
});

// ── Permission cache ──────────────────────────────────────────────────────────

describe("permissionService cache invalidation", () => {
  test("invalidateCache does not throw for unknown userId", () => {
    expect(() => invalidateCache("nonexistentuser")).not.toThrow();
  });

  test("invalidateCache accepts any string", () => {
    expect(() => invalidateCache("user_abc_123")).not.toThrow();
  });
});

// ── Input validation patterns ─────────────────────────────────────────────────

describe("Input validation edge cases (via API contract)", () => {
  // These are tested at the validator level — just verify the regex patterns
  const passwordRegex = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

  test("strong password matches regex", () => {
    expect(passwordRegex.test("Secure@1")).toBe(true);
    expect(passwordRegex.test("Admin@1234")).toBe(true);
  });

  test("weak passwords do not match regex", () => {
    expect(passwordRegex.test("password")).toBe(false);   // no uppercase, no digit
    expect(passwordRegex.test("PASSWORD1")).toBe(false);   // no lowercase
    expect(passwordRegex.test("Pass1")).toBe(false);       // too short
    expect(passwordRegex.test("")).toBe(false);
  });

  const otpRegex = /^\d{6}$/;

  test("6-digit OTP matches regex", () => {
    expect(otpRegex.test("123456")).toBe(true);
    expect(otpRegex.test("000000")).toBe(true);
  });

  test("invalid OTPs do not match", () => {
    expect(otpRegex.test("12345")).toBe(false);   // too short
    expect(otpRegex.test("1234567")).toBe(false); // too long
    expect(otpRegex.test("abc123")).toBe(false);  // letters
  });

  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

  test("HH:mm time format regex", () => {
    expect(timeRegex.test("06:00")).toBe(true);
    expect(timeRegex.test("23:59")).toBe(true);
    expect(timeRegex.test("00:00")).toBe(true);
  });

  test("invalid time strings do not match", () => {
    expect(timeRegex.test("6:00")).toBe(false);    // missing leading zero
    expect(timeRegex.test("24:00")).toBe(false);   // out of range
    expect(timeRegex.test("06:60")).toBe(false);   // invalid minutes
    expect(timeRegex.test("6am")).toBe(false);
  });
});
