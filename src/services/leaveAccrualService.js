"use strict";
const prisma = require("../config/prisma");

/** Whole calendar months between two dates (from <= to). */
function monthsElapsed(from, to) {
  let months = (to.getFullYear() - from.getFullYear()) * 12 + (to.getMonth() - from.getMonth());
  if (to.getDate() < from.getDate()) months -= 1;
  return Math.max(0, months);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Ensures a LeaveBalance row exists for (employee, leaveType, year), creating
 * one on demand if missing — covers both a brand-new calendar year and a
 * leave type added after the employee was already onboarded. "annual" types
 * are front-loaded with the full daysAllowed immediately (existing onboarding
 * behavior); "monthly" types start pro-rated for whole months already elapsed
 * since the later of the employee's hire date or the start of `year`, rather
 * than front-loading the full annual amount on day one.
 */
async function ensureBalance(employee, leaveType, year) {
  let balance = await prisma.leaveBalance.findUnique({
    where: { employeeId_leaveTypeId_year: { employeeId: employee.id, leaveTypeId: leaveType.id, year } },
  });
  if (balance) return balance;

  const now = new Date();
  const yearStart = new Date(year, 0, 1);
  const hireDate = employee.startDate ? new Date(employee.startDate) : yearStart;
  const accrualStart = hireDate > yearStart ? hireDate : yearStart;

  let initialTotal = leaveType.daysAllowed;
  if (leaveType.accrualType === "monthly") {
    const months = monthsElapsed(accrualStart, now);
    const monthlyRate = leaveType.daysAllowed / 12;
    initialTotal = Math.min(leaveType.daysAllowed, round2(monthlyRate * months));
  }

  return prisma.leaveBalance.create({
    data: {
      employeeId: employee.id,
      leaveTypeId: leaveType.id,
      year,
      total: initialTotal,
      lastAccrualDate: leaveType.accrualType === "monthly" ? now : null,
    },
  });
}

/**
 * Tops up a "monthly" accrual-type balance for whole months elapsed since its
 * last accrual watermark. No-op for "annual" types (front-loaded once) and
 * once a balance has already reached the type's full daysAllowed for the year.
 * Called lazily wherever a balance is read or used, so correctness doesn't
 * depend on a cron job having fired — the system self-heals on next access
 * regardless of how long it was offline.
 */
async function runAccrual(balance, leaveType) {
  if (leaveType.accrualType !== "monthly") return balance;
  if (balance.total >= leaveType.daysAllowed) return balance;

  const since = balance.lastAccrualDate || new Date(balance.year, 0, 1);
  const months = monthsElapsed(since, new Date());
  if (months <= 0) return balance;

  const monthlyRate = leaveType.daysAllowed / 12;
  const newTotal = Math.min(leaveType.daysAllowed, round2(balance.total + monthlyRate * months));
  if (newTotal === balance.total) return balance;

  return prisma.leaveBalance.update({
    where: { id: balance.id },
    data: { total: newTotal, lastAccrualDate: new Date() },
  });
}

/** Single entry point: fetch-or-create, then bring accrual up to date. */
async function getAccruedBalance(employee, leaveType, year) {
  const balance = await ensureBalance(employee, leaveType, year);
  return runAccrual(balance, leaveType);
}

module.exports = { ensureBalance, runAccrual, getAccruedBalance, monthsElapsed };
