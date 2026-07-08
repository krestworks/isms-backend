"use strict";
require("dotenv").config();

const config = {
  port: parseInt(process.env.PORT || "5000", 10),
  nodeEnv: process.env.NODE_ENV || "development",
  frontendUrl: process.env.FRONTEND_URL || "http://localhost:8080",

  jwt: {
    accessSecret:  process.env.JWT_ACCESS_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    accessExpiresIn:  process.env.JWT_ACCESS_EXPIRES_IN  || "15m",
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
  },

  bcryptRounds: parseInt(process.env.BCRYPT_ROUNDS || "12", 10),

  smtp: {
    host:   process.env.SMTP_HOST   || "",
    port:   parseInt(process.env.SMTP_PORT || "587", 10),
    secure: process.env.SMTP_SECURE === "true",
    user:   process.env.SMTP_USER   || "",
    pass:   process.env.SMTP_PASS   || "",
    from:   process.env.SMTP_FROM   || "ISMS Platform <noreply@isms.co.ke>",
  },

  at: {
    apiKey:   process.env.AT_API_KEY   || "",
    username: process.env.AT_USERNAME  || "sandbox",
    senderId: process.env.AT_SENDER_ID || "",
  },

  get isProd() { return this.nodeEnv === "production"; },
  get isDev()  { return this.nodeEnv !== "production"; },
  // Controls whether OTP codes are echoed back in API responses (dev_otp/dev_email)
  // for manual testing. Defaults to isDev, but ENABLE_OTP_DEV=false forces it off
  // even in development (e.g. once real email delivery is confirmed working) and
  // ENABLE_OTP_DEV=true forces it on. Never enable in production.
  get otpDevDisplay() {
    if (process.env.ENABLE_OTP_DEV === "false") return false;
    if (process.env.ENABLE_OTP_DEV === "true")  return this.isDev; // still never in prod
    return this.isDev;
  },
};

const WEAK_SECRETS = [
  "isms_access_secret",
  "isms_refresh_secret",
  "change_in_production",
  "secret",
  "changeme",
  "password",
];

function validateConfig() {
  // Hard requirements — crash if missing
  const required = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "DATABASE_URL"];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) {
    throw new Error(`Missing required env vars: ${missing.join(", ")}`);
  }

  // In production, warn loudly if secrets look like development defaults
  if (config.isProd) {
    const secrets = [process.env.JWT_ACCESS_SECRET, process.env.JWT_REFRESH_SECRET];
    const weak = secrets.some(s => WEAK_SECRETS.some(w => s && s.toLowerCase().includes(w)));
    if (weak) {
      console.error("[SECURITY] WARNING: JWT secrets appear to be development defaults. Rotate them immediately!");
    }

    if (!process.env.CORS_ORIGINS) {
      console.warn("[SECURITY] CORS_ORIGINS not set — defaulting to FRONTEND_URL only");
    }

    if (config.bcryptRounds < 12) {
      console.warn(`[SECURITY] BCRYPT_ROUNDS=${config.bcryptRounds} is below recommended minimum of 12`);
    }
  }
}

module.exports = { config, validateConfig };
