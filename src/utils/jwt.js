"use strict";
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { config } = require("../config/env");

function generateAccessToken(payload) {
  return jwt.sign(payload, config.jwt.accessSecret, {
    expiresIn: config.jwt.accessExpiresIn,
    issuer: "isms-api",
  });
}

function generateRefreshToken(payload) {
  // jti (JWT ID) ensures every token is unique even when issued within the same second
  return jwt.sign(
    { ...payload, jti: crypto.randomBytes(16).toString("hex") },
    config.jwt.refreshSecret,
    { expiresIn: config.jwt.refreshExpiresIn, issuer: "isms-api" },
  );
}

function verifyAccessToken(token) {
  return jwt.verify(token, config.jwt.accessSecret, { issuer: "isms-api" });
}

function verifyRefreshToken(token) {
  return jwt.verify(token, config.jwt.refreshSecret, { issuer: "isms-api" });
}

function generateResetToken() {
  return crypto.randomBytes(32).toString("hex");
}

function hashResetToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// Short-lived challenge issued after a password check succeeds for a role
// that requires a login OTP — proves "this client already passed step 1"
// without granting API access, since it carries no permissions and isn't
// accepted by the normal authenticate() middleware (different purpose claim).
function generateOtpChallengeToken(userId) {
  return jwt.sign({ sub: userId, purpose: "login_otp" }, config.jwt.accessSecret, {
    expiresIn: "5m",
    issuer: "isms-api",
  });
}

function verifyOtpChallengeToken(token) {
  const payload = jwt.verify(token, config.jwt.accessSecret, { issuer: "isms-api" });
  if (payload.purpose !== "login_otp") throw new Error("Invalid challenge token");
  return payload;
}

module.exports = {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  generateResetToken,
  hashResetToken,
  generateOtpChallengeToken,
  verifyOtpChallengeToken,
};
