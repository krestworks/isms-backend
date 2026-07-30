"use strict";
const { escHtml } = require("./invoiceHtml");

const fmt = (n) => Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2 });

/**
 * Renders a single-transaction sale receipt (fuel pump sale, LPG cylinder
 * sale, water retail sale, carwash sale, auto bill) as an HTML body fragment
 * for wrapPrintHtml — generic across modules since these are all a flat list
 * of "what was sold" rows plus a payment summary, unlike the multi-line
 * invoices in invoiceHtml.js.
 */
function buildSaleReceiptHtml({
  receiptNo, date, details = [], amountRows = [], paymentMethod, paymentStatus, footerNote,
}) {
  const dateStr = date ? new Date(date).toLocaleString("en-KE") : "—";

  const detailRows = details.filter(d => d.value !== undefined && d.value !== null && d.value !== "").map(d => `
    <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left;width:160px">${escHtml(d.label)}</th>
        <td style="border:1px solid #ddd;padding:5px 8px">${escHtml(d.value)}</td></tr>`).join("");

  const amountRowsHtml = amountRows.map(a => `
    <tr><td style="border:1px solid #ddd;padding:5px 8px;text-align:right;${a.emphasis ? "font-weight:700" : ""}">${escHtml(a.label)}</td>
        <td style="border:1px solid #ddd;padding:5px 8px;text-align:right;${a.emphasis ? "font-weight:700" : ""}">${a.negative ? "- " : ""}KES ${fmt(a.value)}</td></tr>`).join("");

  return `
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left;width:160px">Receipt No.</th><td style="border:1px solid #ddd;padding:5px 8px">${escHtml(receiptNo)}</td></tr>
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Date</th><td style="border:1px solid #ddd;padding:5px 8px">${dateStr}</td></tr>
  ${detailRows}
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  ${amountRowsHtml}
  <tr><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">Payment Method</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">${escHtml(paymentMethod || "—")}</td></tr>
  ${paymentStatus ? `<tr><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">Payment Status</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">${escHtml(paymentStatus)}</td></tr>` : ""}
</table>
${footerNote ? `<p style="text-align:center;color:#6b7280;font-size:11px;margin-top:16px">${escHtml(footerNote)}</p>` : ""}
<p style="text-align:center;color:#9ca3af;font-size:10px;margin-top:6px">Powered by ISMS Station Flow · Generated: ${escHtml(new Date().toLocaleString("en-KE"))}</p>`;
}

module.exports = { buildSaleReceiptHtml };
