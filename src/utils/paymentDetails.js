"use strict";
const prisma = require("../config/prisma");
const { escHtml } = require("./invoiceHtml");

/** Reads a module's registered payment details (till/paybill/bank) — stored in the
 *  generic per-station config store under "payment-details-<module>" so Fuel, LPG,
 *  Water, Carwash and Auto can each register different collection details. */
async function getModulePaymentDetails(stationId, module) {
  if (!stationId) return null;
  const row = await prisma.stationConfig.findUnique({
    where: { stationId_section: { stationId, section: `payment-details-${module}` } },
  });
  return row ? parsePaymentDetails(row.data) : null;
}

/** Parses the JSON blob stored on BizBusiness.paymentDetails / StationConfig
 *  (section "payment-details-<module>") into a plain object. Never throws. */
function parsePaymentDetails(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try { return JSON.parse(raw); } catch { return null; }
}

/** Renders the till/paybill/bank line(s) shown on receipts and invoices —
 *  a business can register any combination; empty fields are omitted. */
function paymentDetailsHtml(details) {
  const d = parsePaymentDetails(details);
  if (!d || d.method === "none" || !d.method) return "";

  const lines = [];
  if (d.method === "till" && d.tillNumber) {
    lines.push(`Pay via M-Pesa Till No: <b>${escHtml(d.tillNumber)}</b>`);
  }
  if (d.method === "paybill" && d.paybillNumber) {
    lines.push(`Paybill No: <b>${escHtml(d.paybillNumber)}</b>${d.paybillAccount ? `  ·  Account: <b>${escHtml(d.paybillAccount)}</b>` : ""}`);
  }
  if (d.method === "bank" && (d.bankName || d.bankAccountNumber)) {
    const parts = [
      d.bankName && `Bank: <b>${escHtml(d.bankName)}</b>`,
      d.bankAccountNumber && `A/C: <b>${escHtml(d.bankAccountNumber)}</b>`,
      d.bankAccountName && `(${escHtml(d.bankAccountName)})`,
      d.bankBranch && `Branch: ${escHtml(d.bankBranch)}`,
    ].filter(Boolean);
    if (parts.length) lines.push(parts.join("  ·  "));
  }
  if (!lines.length) return "";

  return `<div style="margin-top:6px;padding:6px 0;border-top:1px dashed #999;font-size:11px;text-align:center">
    ${lines.map(l => `<div>${l}</div>`).join("")}
  </div>`;
}

/** Full invoice/receipt footer — payment details block, QR code, and the
 *  standard legal lines — appended after the document body via wrapPrintHtml's
 *  `footerHtml` slot so every generated PDF (invoice or receipt) ends the same way. */
function invoiceFooterHtml({ paymentDetails, qrDataUrl } = {}) {
  const payHtml = paymentDetailsHtml(paymentDetails);
  return `<div style="margin-top:20px;padding-top:14px;border-top:1px solid #d1d5db;font-size:11px;color:#6b7280">
    ${payHtml}
    <p style="text-align:center;margin:8px 0 2px">Prices are VAT inclusive where applicable.</p>
    <p style="text-align:center;margin:2px 0">Goods once sold are not refundable.</p>
    <p style="text-align:center;margin:6px 0;font-weight:600;color:#374151">Thank you for shopping with us!</p>
    ${qrDataUrl ? `<div style="text-align:center;margin-top:10px"><img src="${qrDataUrl}" style="width:80px;height:80px"></div>` : ""}
    <p style="text-align:center;color:#9ca3af;font-size:9px;margin-top:8px">Powered by ISMS Station Flow</p>
  </div>`;
}

module.exports = { parsePaymentDetails, paymentDetailsHtml, getModulePaymentDetails, invoiceFooterHtml };
