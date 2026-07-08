"use strict";
const nodemailer = require("nodemailer");
const { config }  = require("../config/env");

let _transporter = null;

function getTransporter() {
  if (_transporter) return _transporter;
  if (!config.smtp.host || !config.smtp.user) return null;

  _transporter = nodemailer.createTransport({
    host:   config.smtp.host,
    port:   config.smtp.port,
    secure: config.smtp.secure,   // true = 465/SSL, false = STARTTLS
    auth: {
      user: config.smtp.user,
      pass: config.smtp.pass,
    },
  });
  return _transporter;
}

/**
 * Send an invitation / account-activation email.
 *
 * Dev mode (no SMTP configured): logs the link to the console and returns it
 * in the response as `dev_invite_link` so manual testing works without SMTP.
 *
 * @param {string} to      - recipient email
 * @param {string} name    - recipient display name
 * @param {string} token   - raw 64-char hex invite token
 * @param {string} [role]  - role label for the email body
 */
async function sendInviteEmail(to, name, token, role = "user") {
  const link = `${config.frontendUrl}/activate?token=${token}`;
  const from = config.smtp.from || "ISMS Platform <noreply@isms.co.ke>";

  if (!config.smtp.host) {
    console.log(`[EMAIL DEV] ─────────────────────────────────────`);
    console.log(`[EMAIL DEV]  To:      ${to}`);
    console.log(`[EMAIL DEV]  Subject: You've been invited to ISMS`);
    console.log(`[EMAIL DEV]  Hi ${name} — activate your ${role} account:`);
    console.log(`[EMAIL DEV]  ${link}`);
    console.log(`[EMAIL DEV] ─────────────────────────────────────`);
    return { sent: false, dev: true, link, to };
  }

  const transport = getTransporter();
  if (!transport) {
    console.warn("[EMAIL] SMTP not configured — invite not sent to", to);
    return { sent: false, reason: "smtp_not_configured" };
  }

  const html = buildInviteHtml(name, role, link);
  const text = `Hi ${name},\n\nYou've been invited to ISMS as ${role}.\n\nActivate your account here:\n${link}\n\nThis link expires in 48 hours.\n\nISMS Platform`;

  try {
    const info = await transport.sendMail({
      from,
      to,
      subject: `You've been invited to ISMS — activate your ${role} account`,
      text,
      html,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error("[EMAIL] Failed to send invite to", to, "—", err.message);
    return { sent: false, reason: err.message };
  }
}

/**
 * Send a password-reset OTP email (fallback/supplement to SMS).
 *
 * @param {string} to    - recipient email
 * @param {string} name  - recipient display name
 * @param {string} otp   - 6-digit OTP code
 */
async function sendPasswordResetEmail(to, name, otp) {
  const from = config.smtp.from || "ISMS Platform <noreply@isms.co.ke>";

  if (!config.smtp.host) {
    console.log(`[EMAIL DEV]  OTP for ${to}: ${otp}`);
    return { sent: false, dev: true, otp, to };
  }

  const transport = getTransporter();
  if (!transport) return { sent: false, reason: "smtp_not_configured" };

  const text = `Hi ${name},\n\nYour ISMS password reset code is: ${otp}\n\nIt expires in 10 minutes. Do not share it.\n\nISMS Platform`;
  const html = `<p>Hi <strong>${name}</strong>,</p>
<p>Your ISMS password reset code is:</p>
<h2 style="letter-spacing:6px">${otp}</h2>
<p>It expires in <strong>10 minutes</strong>. Do not share it.</p>
<p>— ISMS Platform</p>`;

  try {
    const info = await transport.sendMail({
      from,
      to,
      subject: "ISMS — Your password reset code",
      text,
      html,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error("[EMAIL] Failed to send OTP to", to, "—", err.message);
    return { sent: false, reason: err.message };
  }
}

/**
 * Send an email-ownership verification link.
 * @param {string} to    - recipient email
 * @param {string} name  - recipient display name
 * @param {string} token - raw verification token
 */
async function sendEmailVerificationEmail(to, name, token) {
  const link = `${config.frontendUrl}/verify-email?token=${token}`;
  const from = config.smtp.from || "ISMS Platform <noreply@isms.co.ke>";

  if (!config.smtp.host) {
    console.log(`[EMAIL DEV] ─────────────────────────────────────`);
    console.log(`[EMAIL DEV]  To:      ${to}`);
    console.log(`[EMAIL DEV]  Subject: Verify your ISMS email address`);
    console.log(`[EMAIL DEV]  Hi ${name} — verify your email:`);
    console.log(`[EMAIL DEV]  ${link}`);
    console.log(`[EMAIL DEV] ─────────────────────────────────────`);
    return { sent: false, dev: true, link, to };
  }

  const transport = getTransporter();
  if (!transport) {
    console.warn("[EMAIL] SMTP not configured — verification email not sent to", to);
    return { sent: false, reason: "smtp_not_configured" };
  }

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:Arial,sans-serif;background:#f4f4f5;margin:0;padding:24px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)">
    <div style="background:#1e3a5f;padding:24px 32px">
      <h1 style="color:#fff;margin:0;font-size:22px">ISMS — Station Flow</h1>
    </div>
    <div style="padding:32px">
      <p style="color:#374151;font-size:16px">Hi <strong>${escHtml(name)}</strong>,</p>
      <p style="color:#374151">Please confirm this is your email address to finish setting up your ISMS account.</p>
      <div style="text-align:center;margin:32px 0">
        <a href="${escHtml(link)}" style="background:#1e3a5f;color:#fff;text-decoration:none;padding:14px 32px;border-radius:6px;font-size:16px;font-weight:bold;display:inline-block">
          Verify Email Address
        </a>
      </div>
      <p style="color:#6b7280;font-size:13px">Or copy this link into your browser:</p>
      <p style="color:#1d4ed8;font-size:13px;word-break:break-all">${escHtml(link)}</p>
      <p style="color:#9ca3af;font-size:12px;border-top:1px solid #e5e7eb;padding-top:16px;margin-top:24px">
        This link expires in <strong>48 hours</strong>. If you did not expect this, ignore this email.
      </p>
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transport.sendMail({
      from,
      to,
      subject: "Verify your ISMS email address",
      text: `Hi ${name},\n\nPlease confirm your email address:\n${link}\n\nThis link expires in 48 hours.\n\nISMS Platform`,
      html,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error("[EMAIL] Failed to send verification email to", to, "—", err.message);
    return { sent: false, reason: err.message };
  }
}

/**
 * Send a login-OTP code by email (login OTP is email-only — no SMS).
 * @param {string} to    - recipient email
 * @param {string} name  - recipient display name
 * @param {string} otp   - 6-digit OTP code
 */
async function sendLoginOtpEmail(to, name, otp) {
  const from = config.smtp.from || "ISMS Platform <noreply@isms.co.ke>";

  if (!config.smtp.host) {
    console.log(`[EMAIL DEV]  Login OTP for ${to}: ${otp}`);
    return { sent: false, dev: true, otp, to };
  }

  const transport = getTransporter();
  if (!transport) return { sent: false, reason: "smtp_not_configured" };

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:Arial,sans-serif;background:#f4f4f5;margin:0;padding:24px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)">
    <div style="background:#1e3a5f;padding:24px 32px">
      <h1 style="color:#fff;margin:0;font-size:22px">ISMS — Station Flow</h1>
    </div>
    <div style="padding:32px">
      <p style="color:#374151;font-size:16px">Hi <strong>${escHtml(name)}</strong>,</p>
      <p style="color:#374151">Your login verification code is:</p>
      <h2 style="letter-spacing:8px;text-align:center;color:#1e3a5f">${escHtml(otp)}</h2>
      <p style="color:#6b7280;font-size:13px">It expires in <strong>10 minutes</strong>. If you did not attempt to log in, ignore this email and consider changing your password.</p>
    </div>
  </div>
</body>
</html>`;

  try {
    const info = await transport.sendMail({
      from,
      to,
      subject: "ISMS — Your login verification code",
      text: `Hi ${name},\n\nYour ISMS login verification code is: ${otp}\n\nIt expires in 10 minutes. Do not share it.\n\nISMS Platform`,
      html,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error("[EMAIL] Failed to send login OTP to", to, "—", err.message);
    return { sent: false, reason: err.message };
  }
}

// ── Email templates ───────────────────────────────────────────────────────────

function buildInviteHtml(name, role, link) {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:Arial,sans-serif;background:#f4f4f5;margin:0;padding:24px">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.08)">
    <div style="background:#1e3a5f;padding:24px 32px">
      <h1 style="color:#fff;margin:0;font-size:22px">ISMS — Station Flow</h1>
    </div>
    <div style="padding:32px">
      <p style="color:#374151;font-size:16px">Hi <strong>${escHtml(name)}</strong>,</p>
      <p style="color:#374151">You have been invited to join <strong>ISMS</strong> as <strong>${escHtml(role)}</strong>.</p>
      <p style="color:#374151">Click the button below to set your password and activate your account:</p>
      <div style="text-align:center;margin:32px 0">
        <a href="${escHtml(link)}" style="background:#1e3a5f;color:#fff;text-decoration:none;padding:14px 32px;border-radius:6px;font-size:16px;font-weight:bold;display:inline-block">
          Activate Account
        </a>
      </div>
      <p style="color:#6b7280;font-size:13px">Or copy this link into your browser:</p>
      <p style="color:#1d4ed8;font-size:13px;word-break:break-all">${escHtml(link)}</p>
      <p style="color:#9ca3af;font-size:12px;border-top:1px solid #e5e7eb;padding-top:16px;margin-top:24px">
        This link expires in <strong>48 hours</strong>. If you did not expect this invitation, ignore this email.
      </p>
    </div>
  </div>
</body>
</html>`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Send a payslip to an employee by email.
 * @param {object} params - { to, name, month, payslipHtml, companyName }
 */
async function sendPayslipEmail({ to, name, month, payslipHtml, companyName = "ISMS" }) {
  const from = config.smtp.from || `${companyName} Payroll <noreply@isms.co.ke>`;

  if (!config.smtp.host) {
    console.log(`[EMAIL DEV] Payslip for ${to} — month: ${month}`);
    return { sent: false, dev: true, to };
  }

  const transport = getTransporter();
  if (!transport) return { sent: false, reason: "smtp_not_configured" };

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
  body { font-family:Arial,sans-serif; background:#f4f4f5; margin:0; padding:24px; }
  .card { max-width:600px; margin:0 auto; background:#fff; border-radius:8px; overflow:hidden; box-shadow:0 2px 8px rgba(0,0,0,.08); }
  .header { background:#1e3a5f; padding:20px 28px; color:#fff; }
  .body { padding:28px; }
  table { width:100%; border-collapse:collapse; margin:12px 0; }
  th,td { padding:7px 10px; border:1px solid #ddd; text-align:left; font-size:13px; }
  th { background:#f0f0f0; font-weight:600; }
  .net { background:#eef2ff; font-weight:700; font-size:15px; }
</style></head>
<body><div class="card">
  <div class="header"><h2 style="margin:0;font-size:18px">${escHtml(companyName)} — Payslip</h2><p style="margin:4px 0 0;opacity:.8">${escHtml(month)}</p></div>
  <div class="body">
    <p>Hi <strong>${escHtml(name)}</strong>,</p>
    <p>Please find your payslip for <strong>${escHtml(month)}</strong> below.</p>
    ${payslipHtml}
    <p style="font-size:12px;color:#9ca3af;margin-top:24px;border-top:1px solid #e5e7eb;padding-top:16px">
      This is an automated email. Do not reply to this message.
    </p>
  </div>
</div></body></html>`;

  try {
    const info = await transport.sendMail({
      from,
      to,
      subject: `Your ${companyName} Payslip — ${month}`,
      html,
      text: `Hi ${name},\n\nYour payslip for ${month} is available. Please log in to the ISMS portal to view it.\n\n${companyName}`,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error("[EMAIL] Failed to send payslip to", to, "—", err.message);
    return { sent: false, reason: err.message };
  }
}

/**
 * Send an invoice to a client by email.
 * @param {object} params - { to, name, invoiceNo, invoiceHtml, companyName }
 */
async function sendInvoiceEmail({ to, name, invoiceNo, invoiceHtml, companyName = "ISMS" }) {
  const from = config.smtp.from || `${companyName} <noreply@isms.co.ke>`;

  if (!config.smtp.host) {
    console.log(`[EMAIL DEV] Invoice ${invoiceNo} for ${to}`);
    return { sent: false, dev: true, to };
  }

  const transport = getTransporter();
  if (!transport) return { sent: false, reason: "smtp_not_configured" };

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
  body { font-family:Arial,sans-serif; background:#f4f4f5; margin:0; padding:24px; }
  .card { max-width:640px; margin:0 auto; background:#fff; border-radius:8px; overflow:hidden; box-shadow:0 2px 8px rgba(0,0,0,.08); }
  .header { background:#1e3a5f; padding:20px 28px; color:#fff; }
  .body { padding:28px; }
</style></head>
<body><div class="card">
  <div class="header"><h2 style="margin:0;font-size:18px">${escHtml(companyName)} — Invoice ${escHtml(invoiceNo)}</h2></div>
  <div class="body">
    <p>Hi <strong>${escHtml(name)}</strong>,</p>
    <p>Please find your invoice <strong>${escHtml(invoiceNo)}</strong> below.</p>
    ${invoiceHtml}
    <p style="font-size:12px;color:#9ca3af;margin-top:24px;border-top:1px solid #e5e7eb;padding-top:16px">
      This is an automated email. Do not reply to this message.
    </p>
  </div>
</div></body></html>`;

  try {
    const info = await transport.sendMail({
      from,
      to,
      subject: `${companyName} — Invoice ${invoiceNo}`,
      html,
      text: `Hi ${name},\n\nYour invoice ${invoiceNo} is available. Please log in to the ISMS portal to view it.\n\n${companyName}`,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    console.error("[EMAIL] Failed to send invoice to", to, "—", err.message);
    return { sent: false, reason: err.message };
  }
}

module.exports = { sendInviteEmail, sendPasswordResetEmail, sendPayslipEmail, sendInvoiceEmail, sendEmailVerificationEmail, sendLoginOtpEmail };
