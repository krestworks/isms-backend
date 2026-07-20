"use strict";
const prisma = require("../config/prisma");
const { escHtml } = require("./invoiceHtml");

/** Looks up the branding + branch name to print on a document generated for a given station. */
async function getBrandingForStation(stationId) {
  if (!stationId) return { name: "ISMS" };
  const station = await prisma.station.findUnique({
    where: { id: stationId },
    select: { name: true, accountId: true },
  });
  if (!station) return { name: "ISMS" };
  const account = station.accountId
    ? await prisma.account.findUnique({
        where: { id: station.accountId },
        select: { name: true, logo: true, tagline: true, address: true, contactEmail: true, contactPhone: true, website: true },
      })
    : null;
  return { ...(account || { name: "ISMS" }), stationName: station.name };
}

/**
 * Wraps a document body fragment (tables etc., as produced by invoiceHtml.js
 * or a caller's own markup) in a complete print-ready HTML page with a
 * branded header — the server-side equivalent of the frontend's
 * <BrandedDocHeader>, used for both the emailed HTML and the generated PDF so
 * every document looks the same regardless of channel.
 */
function wrapPrintHtml({ docTitle, docRef, docDate, branding = {}, bodyHtml, footerHtml = "", extraStyles = "" }) {
  const logoHtml = branding.logo
    ? `<img src="${branding.logo}" alt="" style="height:56px;width:56px;object-fit:contain;border-radius:6px">`
    : `<div style="height:56px;width:56px;border-radius:6px;background:#e5e7eb;color:#9ca3af;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700">${escHtml((branding.name || "ISMS").slice(0, 2).toUpperCase())}</div>`;

  const contactLine = [branding.contactEmail, branding.contactPhone].filter(Boolean).map(escHtml).join(" · ");

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escHtml(docRef || docTitle || "Document")}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #111827; margin: 0; padding: 24px; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; }
  ${extraStyles}
</style>
</head><body>
<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #d1d5db;padding-bottom:16px;margin-bottom:20px">
  <div style="display:flex;align-items:center;gap:12px">
    ${logoHtml}
    <div>
      <div style="font-size:17px;font-weight:700;color:#111827">${escHtml(branding.name || "ISMS")}</div>
      ${branding.tagline ? `<div style="font-size:11px;color:#6b7280;margin-top:2px">${escHtml(branding.tagline)}</div>` : ""}
      ${branding.address ? `<div style="font-size:11px;color:#6b7280">${escHtml(branding.address)}</div>` : ""}
      ${contactLine ? `<div style="font-size:11px;color:#6b7280">${contactLine}</div>` : ""}
    </div>
  </div>
  <div style="text-align:right">
    ${docTitle ? `<div style="font-size:20px;font-weight:700;letter-spacing:1px;color:#1f2937">${escHtml(docTitle)}</div>` : ""}
    ${branding.stationName ? `<div style="font-size:13px;font-weight:600;color:#374151;margin-top:4px">${escHtml(branding.stationName)}</div>` : ""}
    ${docDate ? `<div style="font-size:11px;color:#6b7280;margin-top:2px">${escHtml(docDate)}</div>` : ""}
    ${docRef ? `<div style="font-size:11px;color:#9ca3af">Ref: ${escHtml(docRef)}</div>` : ""}
  </div>
</div>
${bodyHtml}
${footerHtml}
</body></html>`;
}

module.exports = { getBrandingForStation, wrapPrintHtml };
