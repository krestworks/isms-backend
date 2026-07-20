"use strict";

/** Masks a phone number for display on receipts/invoices — keeps the first 4
 *  and last 3 characters, replaces the middle with a fixed "***" regardless
 *  of length (matches the KRA-style till receipt convention, e.g. 0745***377). */
function maskPhone(phone) {
  if (!phone) return phone;
  const s = String(phone).trim();
  if (s.length <= 7) return s;
  return `${s.slice(0, 4)}***${s.slice(-3)}`;
}

/** Truncates a display name to at most its first two words (e.g. a cashier's
 *  full "Francis Wagacha Mwangi" prints as "Francis Wagacha"). */
function twoNames(name) {
  if (!name) return name;
  const parts = String(name).trim().split(/\s+/);
  return parts.slice(0, 2).join(" ");
}

module.exports = { maskPhone, twoNames };
