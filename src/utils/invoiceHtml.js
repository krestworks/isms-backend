"use strict";

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const fmt = (n) => Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2 });

/**
 * Renders an invoice as an HTML fragment (tables only, no <html>/<body> —
 * the caller wraps it in an email shell or print document). Generic across
 * LpgInvoice/WaterInvoice/AutoInvoice, whose `items` shapes differ
 * (qty/unitPrice vs litres/rate vs qty/rate) — quantity and unit price are
 * read with fallbacks so one builder covers all three.
 */
function buildInvoiceHtml({
  invoiceNo, date, dueDate, client, clientPhone, clientAddress, vehicleReg, serviceRef,
  items, subtotal, vatAmount, discount, totalAmount,
}) {
  const rows = (items || []).map(i => {
    const qty = i.qty ?? i.litres ?? 1;
    const unitPrice = i.unitPrice ?? i.rate ?? 0;
    const lineTotal = (qty * unitPrice) - (i.discount || 0);
    return `<tr>
      <td style="border:1px solid #ddd;padding:6px 8px">${escHtml(i.description || i.desc || "—")}</td>
      <td style="border:1px solid #ddd;padding:6px 8px;text-align:right">${qty}</td>
      <td style="border:1px solid #ddd;padding:6px 8px;text-align:right">KES ${fmt(unitPrice)}</td>
      <td style="border:1px solid #ddd;padding:6px 8px;text-align:right">KES ${fmt(lineTotal)}</td>
    </tr>`;
  }).join("");

  const dateStr = date ? new Date(date).toLocaleDateString("en-GB") : "—";
  const dueDateStr = dueDate ? new Date(dueDate).toLocaleDateString("en-GB") : null;
  const billToExtra = [clientPhone, clientAddress, vehicleReg && `Vehicle: ${vehicleReg}`, serviceRef && `Ref: ${serviceRef}`]
    .filter(Boolean).map(escHtml).join(" · ");

  return `
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Invoice No.</th><td style="border:1px solid #ddd;padding:5px 8px">${escHtml(invoiceNo)}</td><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Date</th><td style="border:1px solid #ddd;padding:5px 8px">${dateStr}</td></tr>
  <tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Bill To</th><td style="border:1px solid #ddd;padding:5px 8px" colspan="3">${escHtml(client)}${billToExtra ? ` · ${billToExtra}` : ""}</td></tr>
  ${dueDateStr ? `<tr><th style="background:#f0f0f0;border:1px solid #ddd;padding:5px 8px;text-align:left">Due Date</th><td style="border:1px solid #ddd;padding:5px 8px" colspan="3">${dueDateStr}</td></tr>` : ""}
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr>
    <th style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:left">Description</th>
    <th style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:right">Qty</th>
    <th style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:right">Unit Price</th>
    <th style="background:#2563eb;color:#fff;font-weight:700;padding:6px 8px;border:1px solid #1d4ed8;text-align:right">Total</th>
  </tr>
  ${rows}
</table>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px">
  <tr><td colspan="3" style="border:1px solid #ddd;padding:5px 8px;text-align:right">Subtotal</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(subtotal)}</td></tr>
  ${discount ? `<tr><td colspan="3" style="border:1px solid #ddd;padding:5px 8px;text-align:right">Discount</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">- KES ${fmt(discount)}</td></tr>` : ""}
  <tr><td colspan="3" style="border:1px solid #ddd;padding:5px 8px;text-align:right">VAT</td><td style="border:1px solid #ddd;padding:5px 8px;text-align:right">KES ${fmt(vatAmount)}</td></tr>
  <tr><td colspan="3" style="background:#1e3a5f;color:#fff;font-weight:700;padding:8px;text-align:right">TOTAL</td><td style="background:#1e3a5f;color:#fff;font-weight:700;padding:8px;text-align:right">KES ${fmt(totalAmount)}</td></tr>
</table>`;
}

module.exports = { buildInvoiceHtml, escHtml };
