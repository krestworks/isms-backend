"use strict";
const { escHtml } = require("./invoiceHtml");
const { maskPhone, twoNames } = require("./docFormat");
const { paymentDetailsHtml } = require("./paymentDetails");

const fmt = (n) => Math.round(Number(n) || 0).toLocaleString();
const fmt2 = (n) => (Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const CATEGORY_CODE = { standard: "B", exempt: "A", zero_rated: "C" };

/**
 * Renders a POS sale as a narrow, thermal-receipt-style HTML document — the
 * server-side equivalent of POSTab's client-side print template, so the
 * downloaded/printed PDF matches what the till already produces.
 */
function buildReceiptHtml({ sale, business, branding = {}, branch, paymentDetails, qrDataUrl }) {
  const items = Array.isArray(sale.items) ? sale.items : JSON.parse(sale.items || "[]");

  // Tax analysis — bucketed by each line's taxCategory (stored on the sale item
  // at checkout time, so relabeling a product later never rewrites history).
  let vatableInclusive = 0, exempted = 0, zeroRated = 0;
  items.forEach(item => {
    const cat = item.taxCategory || "standard";
    if (cat === "exempt") exempted += item.totalPrice || 0;
    else if (cat === "zero_rated") zeroRated += item.totalPrice || 0;
    else vatableInclusive += item.totalPrice || 0;
  });
  const vatAmount = sale.taxAmount || 0;
  const vatableExclusive = Math.max(0, vatableInclusive - vatAmount);

  const itemRows = items.map(item => `<tr>
        <td style="border-right:1px dashed #999;padding-right:4px;vertical-align:top">${escHtml(item.name)}</td>
        <td style="text-align:center;padding:0 4px;white-space:nowrap;vertical-align:top;width:24px">${item.qty}</td>
        <td style="text-align:right;padding:0 4px;white-space:nowrap;vertical-align:top">${fmt(item.unitPrice)}</td>
        <td style="text-align:right;padding-left:4px;white-space:nowrap;font-weight:700;vertical-align:top">${fmt(item.totalPrice)} <span style="font-weight:400;color:#888">${CATEGORY_CODE[item.taxCategory] || "B"}</span></td>
      </tr>`).join("");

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
  ${sale.tillNumber ? `<div class="row"><span>Till:</span><span>${escHtml(sale.tillNumber)}</span></div>` : ""}
  ${sale.cashier ? `<div class="row"><span>Cashier:</span><span>${escHtml(twoNames(sale.cashier))}</span></div>` : ""}
  ${sale.customerPhone ? `<div class="row"><span>M-Pesa:</span><span>${escHtml(maskPhone(sale.customerPhone))}</span></div>` : ""}
  ${sale.notes ? `<div class="row"><span>Note:</span><span>${escHtml(sale.notes)}</span></div>` : ""}
  <div class="dashed" style="margin-top:8px"></div>
  <table>
    <thead><tr>
      <th style="text-align:left;border-right:1px dashed #aaa;padding-right:4px">Item</th>
      <th style="text-align:center;padding:0 4px;width:24px">Qty</th>
      <th style="text-align:right;padding:0 4px">Price</th>
      <th style="text-align:right;padding-left:4px">Total</th>
    </tr></thead>
    <tbody>${itemRows}</tbody>
  </table>
  <div class="dashed" style="margin-top:8px"></div>
  <div style="margin-top:4px">
    <div class="row"><span>Subtotal:</span><span>Ksh ${fmt(sale.subtotal)}</span></div>
    ${discountLine}
    <div class="row" style="font-weight:700;font-size:13px;border-top:1px dashed #555;margin-top:4px;padding-top:4px"><span>TOTAL:</span><span>Ksh ${fmt(sale.totalAmount)}</span></div>
    <div class="row"><span>Paid (${escHtml(sale.paymentMethod)}):</span><span>Ksh ${fmt(sale.amountPaid)}</span></div>
    ${sale.change > 0 ? `<div class="row"><span>Change:</span><span>Ksh ${fmt(sale.change)}</span></div>` : ""}
  </div>
  <div class="dashed" style="margin-top:8px"></div>
  <div style="font-size:10px">
    <div style="font-weight:700;margin-bottom:2px">TAX ANALYSIS</div>
    <div class="row"><span>VATABLE EXCLUSIVE</span><span>${fmt2(vatableExclusive)}</span></div>
    <div class="row"><span>VAT (${sale.taxRate || 0}%)</span><span>${fmt2(vatAmount)}</span></div>
    <div class="row"><span>VATABLE INCLUSIVE</span><span>${fmt2(vatableInclusive)}</span></div>
    <div class="row"><span>EXEMPTED</span><span>${fmt2(exempted)}</span></div>
    <div class="row"><span>ZERO RATED</span><span>${fmt2(zeroRated)}</span></div>
  </div>
  ${paymentDetailsHtml(paymentDetails)}
  <div class="dashed" style="margin-top:8px"></div>
  ${business.receiptFooter ? `<p style="text-align:center;margin:4px 0">${escHtml(business.receiptFooter)}</p>` : ""}
  <p style="text-align:center;color:#666;font-size:10px">Prices are VAT inclusive where applicable.</p>
  <p style="text-align:center;color:#666;font-size:10px">Goods once sold are not refundable.</p>
  <p style="text-align:center;color:#666;margin-top:4px">Thank you for shopping with us!</p>
  ${qrDataUrl ? `<div style="text-align:center;margin-top:10px"><img src="${qrDataUrl}" style="width:90px;height:90px"></div>` : ""}
  <p style="text-align:center;color:#999;font-size:9px;margin-top:6px">Powered by ISMS Station Flow · Generated: ${escHtml(new Date().toLocaleString("en-KE"))}</p>
</body></html>`;
}

module.exports = { buildReceiptHtml };
