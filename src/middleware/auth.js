"use strict";
const { verifyAccessToken } = require("../utils/jwt");

function authenticate(req, res, next) {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ success: false, message: "Authentication required" });
  }

  const token = authHeader.slice(7);
  try {
    const decoded = verifyAccessToken(token);
    // Single-purpose tokens (e.g. the login-OTP challenge, generateOtpChallengeToken)
    // are signed with this same secret so they can be verified without a second
    // key, but they must never be usable as a real Bearer token — otherwise a
    // client holding the pre-OTP challenge could call any API route directly,
    // skipping the OTP step entirely. Normal access tokens never carry `purpose`.
    if (decoded.purpose) {
      return res.status(401).json({ success: false, message: "Invalid token" });
    }
    req.user = decoded;
    next();
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({ success: false, message: "Token expired", code: "TOKEN_EXPIRED" });
    }
    return res.status(401).json({ success: false, message: "Invalid token" });
  }
}

module.exports = { authenticate };
