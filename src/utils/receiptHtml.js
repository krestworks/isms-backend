"use strict";
const { escHtml } = require("./invoiceHtml");

const fmt = (n) => Math.round(Number(n) || 0).toLocaleString();

/**
 * Renders a POS sale as a narrow, thermal-receipt-style HTML document — the
 * server-side equivalent of POSTab's client-side print template, so the
 * downloaded/printed PDF matches what the till already produces.
 */
function buildReceiptHtml({ sale, business, branding = {}, branch }) {
  const items = Array.isArray(sale.items) ? sale.items : JSON.parse(sale.items || "[]");
  const itemRows = items.map(item => `<tr>
        <td style="border-right:1px dashed #999;padding-right:4px;vertical-align:top">${escHtml(item.name)}</td>
        <td style="text-align:center;padding:0 4px;white-space:nowrap;vertical-align:top;width:30px">${item.qty}</td>
        <td style="text-align:right;padding-left:4px;white-space:nowrap;font-weight:700;vertical-align:top">${fmt(item.totalPrice)}</td>
      </tr>`).join("");

  const taxLine = sale.taxAmount > 0
    ? `<div class="row" style="color:#666"><span>VAT (${sale.taxRate}%, incl.):</span><span>Ksh ${fmt(sale.taxAmount)}</span></div>`
    : "";
  const discountLine = sale.discount > 0
    ? `<div class="row"><span>Discount:</span><span>-Ksh ${fmt(sale.discount)}</span></div>`
    : "";
  const logoHtml = branding.logo
    ? `<img src="${branding.logo}" style="height:36px;width:36px;object-fit:contain;border-radius:4px;margin-right:8px">`
    : "";

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Receipt ${escHtml(sale.saleRef)}</title><style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Courier New',monospace;font-size:12px;padding:16px;color:#111}
  .row{display:flex;justify-content:space-between;margin:2px 0}
  table{width:100%;border-collapse:collapse} td,th{padding:2px 0;vertical-align:top}
  th{font-weight:normal;font-size:10px;color:#666;border-bottom:1px solid #ddd}
  .dashed{border-top:1px dashed #555;margin:6px 0}
</style></head><body>
  <div style="display:flex;align-items:center;justify-content:space-between;padding-bottom:6px;border-bottom:1px dashed #555;margin-bottom:6px">
    <div style="display:flex;align-items:center">
      ${logoHtml}
      <div>
        <div style="font-size:14px;font-weight:700">${escHtml(branding.name || business.name)}</div>
        ${branding.tagline ? `<div style="font-size:10px;color:#666">${escHtml(branding.tagline)}</div>` : ""}
        ${branding.address ? `<div style="font-size:10px;color:#666">${escHtml(branding.address)}</div>` : ""}
        ${business.kraPin ? `<div style="font-size:10px;color:#666">KRA PIN: ${escHtml(business.kraPin)}</div>` : ""}
      </div>
    </div>
    ${branch ? `<div style="font-size:10px;color:#555;text-align:right">${escHtml(branch)}</div>` : ""}
  </div>
  ${business.receiptHeader ? `<div style="text-align:center;font-size:10px;color:#666;margin-bottom:4px">${escHtml(business.receiptHeader)}</div>` : ""}
  <div class="row"><span>Receipt:</span><span>${escHtml(sale.saleRef)}</span></div>
  <div class="row"><span>Date:</span><span>${escHtml(sale.date)}</span></div>
  ${sale.cashier ? `<div class="row"><span>Cashier:</span><span>${escHtml(sale.cashier)}</span></div>` : ""}
  ${sale.customerPhone ? `<div class="row"><span>M-Pesa:</span><span>${escHtml(sale.customerPhone)}</span></div>` : ""}
  ${sale.notes ? `<div class="row"><span>Note:</span><span>${escHtml(sale.notes)}</span></div>` : ""}
  <div class="dashed" style="margin-top:8px"></div>
  <table>
    <thead><tr>
      <th style="text-align:left;border-right:1px dashed #aaa;padding-right:4px">Item</th>
      <th style="text-align:center;padding:0 4px;width:30px">Qty</th>
      <th style="text-align:right;padding-left:4px">Amount</th>
    </tr></thead>
    <tbody>${itemRows}</tbody>
  </table>
  <div class="dashed" style="margin-top:8px"></div>
  <div style="margin-top:4px">
    <div class="row"><span>Subtotal:</span><span>Ksh ${fmt(sale.subtotal)}</span></div>
    ${discountLine}
    ${taxLine}
    <div class="row" style="font-weight:700;font-size:13px;border-top:1px dashed #555;margin-top:4px;padding-top:4px"><span>TOTAL:</span><span>Ksh ${fmt(sale.totalAmount)}</span></div>
    <div class="row"><span>Paid (${escHtml(sale.paymentMethod)}):</span><span>Ksh ${fmt(sale.amountPaid)}</span></div>
    ${sale.change > 0 ? `<div class="row"><span>Change:</span><span>Ksh ${fmt(sale.change)}</span></div>` : ""}
  </div>
  <div class="dashed" style="margin-top:8px"></div>
  ${business.receiptFooter ? `<p style="text-align:center;margin:4px 0">${escHtml(business.receiptFooter)}</p>` : ""}
  <p style="text-align:center;color:#666">Thank you for your business!</p>
  <p style="text-align:center;color:#999;font-size:10px;margin-top:4px">Generated: ${escHtml(new Date().toLocaleString("en-KE"))}</p>
</body></html>`;
}

module.exports = { buildReceiptHtml };
