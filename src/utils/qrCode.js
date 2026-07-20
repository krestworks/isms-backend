"use strict";
const QRCode = require("qrcode");

/** Renders a small PNG QR code as a data URL for embedding directly in printed/PDF documents.
 *  Returns null on failure so callers can render the doc without a QR code rather than fail entirely. */
async function qrDataUrl(text, opts = {}) {
  try {
    return await QRCode.toDataURL(text, { width: 120, margin: 1, ...opts });
  } catch {
    return null;
  }
}

module.exports = { qrDataUrl };
