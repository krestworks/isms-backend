"use strict";
/**
 * Auto-posts module sales/expenses into the Finance module so
 * FinanceRevenue/FinanceExpense — and everything downstream that reads them
 * (P&L, variance, the Reports custom builder) — reflect real activity
 * instead of only manually-entered rows.
 *
 * Same non-throwing convention as notificationService.notify() and
 * inventorySyncService: a posting failure is logged, never thrown, so it
 * can't block the sale/expense it's describing.
 */
const prisma = require("../config/prisma");

const today = () => new Date().toISOString().split("T")[0];

async function postRevenue({ stationId, module, category, description, amount, paymentMethod, reference }) {
  try {
    return await prisma.financeRevenue.create({
      data: {
        stationId, date: today(), module, category: category || "Sales",
        description: description || `${module} sale`, amount, paymentMethod: paymentMethod || "Cash",
        reference, status: "completed",
      },
    });
  } catch (e) {
    console.warn(`[financeSync] postRevenue failed for ${module}:${reference} — ${e.message}`);
    return null;
  }
}

/**
 * Marks the FinanceRevenue row(s) originally posted for this sale as
 * "reversed" (a sale void reverses the sale, not the historical fact that a
 * revenue entry was once posted — kept for audit, excluded from P&L/variance
 * which already filter status: "completed").
 */
async function reverseRevenue({ module, reference }) {
  try {
    await prisma.financeRevenue.updateMany({
      where: { module, reference, status: "completed" },
      data: { status: "reversed" },
    });
  } catch (e) {
    console.warn(`[financeSync] reverseRevenue failed for ${module}:${reference} — ${e.message}`);
  }
}

async function postExpense({ stationId, module, category, vendor, description, amount, paymentMethod }) {
  try {
    return await prisma.financeExpense.create({
      data: {
        stationId, date: today(), module: module || "General", category: category || "Miscellaneous",
        vendor, description, amount, paymentMethod: paymentMethod || "Cash", status: "paid",
      },
    });
  } catch (e) {
    console.warn(`[financeSync] postExpense failed for ${module} — ${e.message}`);
    return null;
  }
}

module.exports = { postRevenue, reverseRevenue, postExpense };
