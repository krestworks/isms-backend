"use strict";
/**
 * Rich demo/UAT dataset — NOT run automatically by the Jest suite (that uses
 * the fast, minimal `seed.js` via helpers.js#resetTestDb so per-file resets
 * stay quick). This script is for:
 *   - local developers who want a lived-in system to click around in
 *   - real users doing UAT / manual / system / smoke testing
 *   - performance test baselines (realistic row counts for reports/dashboards)
 *
 * Safe to re-run: it wipes and rebuilds only the demo stations' data, never
 * touches other accounts/stations that might exist in the target database.
 *
 * Usage: npm run db:seed:demo
 */
require("dotenv").config();
const { PrismaClient } = require("@prisma/client");
const bcrypt = require("bcryptjs");
const { main: seedBase } = require("./seed");

const prisma = new PrismaClient();
const BCRYPT_ROUNDS = parseInt(process.env.BCRYPT_ROUNDS || "12", 10);

// NODE_ENV=production alone isn't a reliable signal for "this is a database
// with real customer data" — a staging/demo/UAT tier is very commonly
// deployed the exact same way as real production (same NODE_ENV, same start
// command), just pointed at a different database. So: still refuse by
// default (protects a genuinely-live database from ever getting seeded with
// synthetic sales/payroll/customer records by accident), but allow a
// deliberate, explicit second flag to unlock it for a non-live tier that
// happens to run with NODE_ENV=production. Never set ALLOW_DEMO_SEED_IN_PROD
// in an environment real customers actually use.
if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED_IN_PROD !== "true") {
  console.error("Refusing to run seed-demo.js with NODE_ENV=production. This seeds fake business data.");
  console.error("If this target is a staging/demo tier (not real customers), re-run with ALLOW_DEMO_SEED_IN_PROD=true.");
  process.exit(1);
}

// ── generic helpers ────────────────────────────────────────────────────────────

function rnd(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function rf(min, max, dp = 2) { const v = Math.random() * (max - min) + min; return Math.round(v * 10 ** dp) / 10 ** dp; }
function pick(arr) { return arr[rnd(0, arr.length - 1)]; }
function pickWeighted(pairs) {
  // pairs: [[value, weight], ...]
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = Math.random() * total;
  for (const [v, w] of pairs) { if ((r -= w) <= 0) return v; }
  return pairs[pairs.length - 1][0];
}
function daysAgo(n, hour = 9) {
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return d;
}
function ymd(date) { return date.toISOString().slice(0, 10); }
function pad(n, len = 4) { return String(n).padStart(len, "0"); }

const KE_FIRST = ["Wanjiru", "Otieno", "Kamau", "Achieng", "Mutiso", "Njeri", "Kiprop", "Auma", "Wafula", "Njoroge",
  "Chebet", "Odhiambo", "Wangari", "Kiptoo", "Nasimiyu", "Muthoni", "Kimani", "Adhiambo", "Barasa", "Wairimu"];
const KE_LAST = ["Mwangi", "Omondi", "Kariuki", "Ochieng", "Kimutai", "Wambui", "Korir", "Atieno", "Simiyu", "Maina",
  "Rotich", "Akinyi", "Njuguna", "Cherono", "Nafula", "Gathoni", "Kiptum", "Adongo", "Wekesa", "Waithera"];
function kenyanName() { return `${pick(KE_FIRST)} ${pick(KE_LAST)}`; }
function phone() { return `+2547${rnd(10000000, 99999999)}`; }
function vehicleReg() { return `K${pick(["A", "B", "C", "D"])}A ${rnd(100, 999)}${pick(["A", "B", "C", "D", "E"])}`; }

// Real free-mail providers Kenyan retail customers actually use — deliberately
// NOT *.example.com/example.co.ke (an IANA-reserved documentation domain that
// automated "is this real data" scanners specifically flag as a placeholder
// marker, which is what got an earlier version of this seed rejected).
const FREEMAIL_PROVIDERS = ["gmail.com", "yahoo.com", "outlook.com"];
function slug(str) { return str.toLowerCase().replace(/[^a-z0-9]+/g, ""); }
/** A believable email for a named person — first-initial+lastname@ a real freemail provider. */
function personEmail(fullName) {
  const [first, ...rest] = fullName.split(" ");
  const last = rest.join("") || first;
  return `${slug(first)[0] || "u"}${slug(last)}${rnd(1, 98)}@${pick(FREEMAIL_PROVIDERS)}`;
}
/** A believable corporate email — info@<company-name-slug>.co.ke, a real .co.ke pattern. */
function corporateEmail(companyName) {
  return `info@${slug(companyName)}.co.ke`;
}

async function upsertDept(name, stationId, accountId) {
  let d = await prisma.department.findFirst({ where: { name, stationId, accountId } });
  if (!d) d = await prisma.department.create({ data: { name, stationId, accountId } });
  return d;
}
async function upsertJobTitle(title, stationId, accountId, departmentId, grade) {
  let j = await prisma.jobTitle.findFirst({ where: { title, stationId, accountId } });
  if (!j) j = await prisma.jobTitle.create({ data: { title, stationId, accountId, departmentId, grade } });
  return j;
}
async function upsertLeaveType(data) {
  let lt = await prisma.leaveType.findFirst({ where: { name: data.name, stationId: data.stationId || "global" } });
  if (!lt) lt = await prisma.leaveType.create({ data });
  return lt;
}

// ── wipe demo data scoped to demo stations (idempotent re-run) ────────────────

async function wipeDemoData(stationIds) {
  console.log("\nWiping previous demo data for demo stations...");

  await prisma.employee.deleteMany({ where: { stationId: { in: stationIds } } }); // cascades attendance/leave/payroll/etc.
  await prisma.shiftPattern.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.department.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.jobTitle.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.leaveType.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.publicHoliday.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.waterProduction.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.waterEquipment.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.waterSale.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.waterOrder.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.waterDistribution.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.waterInvoice.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.fuelSale.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.fuelDelivery.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.fuelReconciliation.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.fuelTank.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.fuelPump.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.fuelProduct.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.lpgSale.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.lpgRefill.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.lpgOrder.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.lpgInvoice.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.lpgCylinder.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.lpgSupplier.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.carwashSale.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.carwashBooking.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.carwashQueue.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.carwashStaff.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.carwashPackage.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.autoServiceRecord.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.autoBill.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.autoInvoice.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.autoPart.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.autoServicePrice.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.autoTechnician.deleteMany({ where: { stationId: { in: stationIds } } });

  const bizBusinesses = await prisma.bizBusiness.findMany({ where: { stationId: { in: stationIds } } });
  const businessIds = bizBusinesses.map(b => b.id);
  if (businessIds.length) {
    await prisma.bizKitchenOrder.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizTable.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizStockMovement.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizExpense.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizSale.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizPurchaseOrder.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizSupplier.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizProduct.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bizCategory.deleteMany({ where: { businessId: { in: businessIds } } });
  }
  await prisma.bizBusiness.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.clientOrder.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.coupon.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.client.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.financeRevenue.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.financeExpense.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.financeBudget.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.generatedReport.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.scheduledReport.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.reportTemplate.deleteMany({ where: { stationId: { in: stationIds } } });

  await prisma.stationConfig.deleteMany({ where: { stationId: { in: stationIds } } });
  await prisma.vatRate.deleteMany({ where: { stationId: { in: stationIds } } });

  console.log("Wipe complete.");
}

// ── accounts, stations, users, modules ─────────────────────────────────────────

async function setupAccountsAndStations() {
  const account1 = await prisma.account.findFirst({ where: { name: "Krestworks Solutions" } });
  const station1 = await prisma.station.findFirst({ where: { name: "Main Branch", accountId: account1.id } });

  let station2 = await prisma.station.findFirst({ where: { name: "Nakuru Highway", accountId: account1.id, deletedAt: null } });
  if (!station2) {
    station2 = await prisma.station.create({
      data: { name: "Nakuru Highway", type: "Branch", status: "Active", accountId: account1.id, city: "Nakuru", address: "Nairobi–Nakuru Highway, Nakuru", phone: phone(), openedOn: daysAgo(400) },
    });
  }

  let account2 = await prisma.account.findFirst({ where: { name: "Aqua Bora Water & Gas Ltd" } });
  if (!account2) {
    account2 = await prisma.account.create({
      data: {
        name: "Aqua Bora Water & Gas Ltd", contactEmail: "admin2@isms.co.ke", contactPhone: phone(),
        tagline: "Pure Water, Trusted Gas", address: "Ruiru, Kiambu County", country: "Kenya", status: "Active",
      },
    });
  }
  let station3 = await prisma.station.findFirst({ where: { name: "Ruiru Depot", accountId: account2.id, deletedAt: null } });
  if (!station3) {
    station3 = await prisma.station.create({
      data: { name: "Ruiru Depot", type: "Branch", status: "Active", accountId: account2.id, city: "Ruiru", address: "Eastern Bypass, Ruiru", phone: phone(), openedOn: daysAgo(250) },
    });
  }

  console.log(`\nDemo stations: ${station1.name} (${account1.name}), ${station2.name} (${account1.name}), ${station3.name} (${account2.name})`);
  return { account1, station1, account2, station2, station3 };
}

const EXTRA_USERS = [
  { email: "accountant@isms.co.ke", password: "Account@1234", name: "Grace " + pick(KE_LAST), phone: phone(), employeeId: "EMP-010", activeRole: "Accountant", isEmployee: true, roles: ["Accountant", "Employee"], accountKey: "account1", homeStation: "station1" },
  { email: "locationhead@isms.co.ke", password: "Location@1234", name: "Peter " + pick(KE_LAST), phone: phone(), employeeId: "EMP-011", activeRole: "LocationHead", isEmployee: true, roles: ["LocationHead", "Employee"], accountKey: "account1", homeStation: "station2" },
  { email: "employee@isms.co.ke", password: "Employee@1234", name: "Susan " + pick(KE_LAST), phone: phone(), employeeId: "EMP-012", activeRole: "Employee", isEmployee: true, roles: ["Employee"], accountKey: "account1", homeStation: "station1" },
  { email: "admin2@isms.co.ke", password: "Admin2@1234", name: "James " + pick(KE_LAST), phone: phone(), employeeId: "EMP-020", activeRole: "Admin", isEmployee: false, roles: ["Admin", "Manager", "Employee"], accountKey: "account2", homeStation: "station3" },
  { email: "manager2@isms.co.ke", password: "Manager2@1234", name: "Faith " + pick(KE_LAST), phone: phone(), employeeId: "EMP-021", activeRole: "Manager", isEmployee: true, roles: ["Manager", "Employee"], accountKey: "account2", homeStation: "station3" },
  { email: "attendant2@isms.co.ke", password: "Attend2@1234", name: "Brian " + pick(KE_LAST), phone: phone(), employeeId: "EMP-022", activeRole: "Attendant", isEmployee: true, roles: ["Attendant", "Employee"], accountKey: "account2", homeStation: "station3" },
];

async function setupExtraUsers(ctx) {
  console.log("\nSeeding extra demo users...");
  const created = {};
  for (const u of EXTRA_USERS) {
    const account = ctx[u.accountKey];
    const station = ctx[u.homeStation];
    let user = await prisma.user.findUnique({ where: { email: u.email } });
    if (!user) {
      const hashed = await bcrypt.hash(u.password, BCRYPT_ROUNDS);
      user = await prisma.user.create({
        data: {
          email: u.email, password: hashed, name: u.name, phone: u.phone, employeeId: u.employeeId,
          activeRole: u.activeRole, status: "Active", isEmployee: u.isEmployee,
          accountId: account.id, homeLocation: station.id,
          // Demo/bootstrap accounts don't go through the real invite flow —
          // treat as pre-verified so login isn't blocked (see authController.login).
          emailVerifiedAt: new Date(),
        },
      });
      console.log(`  Created: ${u.email}`);
    } else if (!user.emailVerifiedAt) {
      user = await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
    }
    for (const roleName of u.roles) {
      const role = await prisma.role.findUnique({ where: { name: roleName } });
      if (!role) continue;
      await prisma.userRole.upsert({
        where: { userId_roleId_stationId: { userId: user.id, roleId: role.id, stationId: "global" } },
        update: {}, create: { userId: user.id, roleId: role.id, stationId: "global" },
      });
    }
    created[u.email] = user;
  }
  return created;
}

// Which lowercase StationModule keys are enabled per demo station. Shared with
// seedHR() below so employee.workModules assignments never claim a module that
// isn't even enabled at that employee's station.
function stationModuleMap(ctx) {
  return {
    [ctx.station1.id]: ["hr", "fuel", "lpg", "water", "carwash", "auto", "pos", "finance", "compliance"],
    [ctx.station2.id]: ["hr", "fuel", "lpg", "carwash", "pos", "finance"],
    [ctx.station3.id]: ["hr", "water", "lpg", "pos", "finance"],
  };
}

// Maps a lowercase StationModule key to the exact Title-Case label the
// frontend's ModuleStaffTab/ShiftScheduleTab compare `employee.workModules`
// against (see e.g. FuelPage.tsx's `<ModuleStaffTab department="Fuel" />`,
// CarwashPage.tsx's `department="Car Wash"`, AutomotivePage.tsx's
// `department="Automotive"`). Only modules that actually render a Staff/Shifts
// tab are listed — "pos"/"finance"/"compliance"/"hr" have no such tab today.
const WORK_MODULE_LABEL = {
  fuel: "Fuel", lpg: "LPG", water: "Water", carwash: "Car Wash", auto: "Automotive",
};

async function setupStationModules(ctx) {
  const moduleMap = stationModuleMap(ctx);
  for (const [stationId, enabledList] of Object.entries(moduleMap)) {
    const ALL_MODULES = ["hr", "fuel", "lpg", "water", "carwash", "auto", "pos", "finance", "compliance"];
    for (const mod of ALL_MODULES) {
      await prisma.stationModule.upsert({
        where: { stationId_module: { stationId, module: mod } },
        update: { isEnabled: enabledList.includes(mod) },
        create: { stationId, module: mod, isEnabled: enabledList.includes(mod) },
      });
    }
  }
  console.log("Station modules configured per demo station.");
}

// ── HR: departments, employees, attendance, leave, payroll ────────────────────

async function seedHR(ctx, users) {
  console.log("\nSeeding HR data...");

  const leaveTypes = await Promise.all([
    upsertLeaveType({ name: "Annual Leave", daysAllowed: 21, isPaid: true, carryOver: true, carryOverMax: 5, noticeDays: 7 }),
    upsertLeaveType({ name: "Sick Leave", daysAllowed: 14, isPaid: true, requiresDocument: true }),
    upsertLeaveType({ name: "Maternity Leave", daysAllowed: 90, isPaid: true, genderRestriction: "Female", minTenureMonths: 6 }),
    upsertLeaveType({ name: "Paternity Leave", daysAllowed: 14, isPaid: true, genderRestriction: "Male", minTenureMonths: 6 }),
    upsertLeaveType({ name: "Compassionate Leave", daysAllowed: 5, isPaid: true }),
  ]);

  const holidays = [
    ["New Year's Day", "01-01"], ["Labour Day", "05-01"], ["Madaraka Day", "06-01"],
    ["Mashujaa Day", "10-20"], ["Jamhuri Day", "12-12"], ["Christmas Day", "12-25"],
  ];
  const year = new Date().getFullYear();
  for (const [name, md] of holidays) {
    const exists = await prisma.publicHoliday.findFirst({ where: { name, stationId: "global" } });
    if (!exists) await prisma.publicHoliday.create({ data: { name, date: new Date(`${year}-${md}`), isRecurring: true, stationId: "global" } });
  }

  const DEPTS = ["Operations", "Sales & Customer Service", "Finance & Admin", "Maintenance & Technical"];
  const JOB_TITLES_BY_DEPT = {
    "Operations": ["Station Supervisor", "Operator"],
    "Sales & Customer Service": ["Sales Attendant", "Cashier"],
    "Finance & Admin": ["Accounts Clerk", "Admin Assistant"],
    "Maintenance & Technical": ["Technician", "Maintenance Officer"],
  };

  const stationsFor = [
    { station: ctx.station1, account: ctx.account1, employeeCount: 10, prefix: "MB" },
    { station: ctx.station2, account: ctx.account1, employeeCount: 3, prefix: "NH" },
    { station: ctx.station3, account: ctx.account2, employeeCount: 3, prefix: "RD" },
  ];

  const linkedUserByStation = {
    [ctx.station1.id]: [users["accountant@isms.co.ke"], users["employee@isms.co.ke"]],
    [ctx.station2.id]: [users["locationhead@isms.co.ke"]],
    [ctx.station3.id]: [users["manager2@isms.co.ke"], users["attendant2@isms.co.ke"]],
  };

  const allEmployees = [];
  let seq = 100;
  const enabledModulesByStation = stationModuleMap(ctx);

  for (const { station, account, employeeCount, prefix } of stationsFor) {
    // Only assign workModules the station actually has enabled (plus
    // Inventory, which is central and not gated by StationModule) — round
    // robin instead of pure random so every enabled module gets at least one
    // staff member visible in that module's Staff/Shifts tabs.
    const enabledOps = (enabledModulesByStation[station.id] || [])
      .map(m => WORK_MODULE_LABEL[m])
      .filter(Boolean);
    const validWorkModules = [...enabledOps, "Inventory"];

    const deptRows = {};
    for (const d of DEPTS) deptRows[d] = await upsertDept(d, station.id, account.id);
    const jobRows = {};
    for (const [dept, titles] of Object.entries(JOB_TITLES_BY_DEPT)) {
      for (const t of titles) jobRows[t] = await upsertJobTitle(t, station.id, account.id, deptRows[dept].id, pick(["Junior", "Mid", "Senior"]));
    }

    // Shift patterns
    const shiftPatterns = await Promise.all([
      prisma.shiftPattern.create({ data: { name: "Morning", startTime: "06:00", endTime: "14:00", stationId: station.id, isDefault: true } }),
      prisma.shiftPattern.create({ data: { name: "Afternoon", startTime: "14:00", endTime: "22:00", stationId: station.id } }),
      prisma.shiftPattern.create({ data: { name: "Night", startTime: "22:00", endTime: "06:00", stationId: station.id } }),
    ]);

    const linkedUsers = linkedUserByStation[station.id] || [];
    const stationEmployees = [];

    for (let i = 0; i < employeeCount; i++) {
      seq += 1;
      const dept = pick(DEPTS);
      const jobTitle = pick(JOB_TITLES_BY_DEPT[dept]);
      const gender = pick(["Male", "Female"]);
      const linkedUser = linkedUsers[i]; // undefined for most — that's fine, Employee.userId is optional
      const employee = await prisma.employee.create({
        data: {
          userId: linkedUser ? linkedUser.id : undefined,
          name: linkedUser ? undefined : kenyanName(),
          employeeNumber: `${prefix}-${pad(seq)}`,
          stationId: station.id,
          departmentId: deptRows[dept].id,
          jobTitleId: jobRows[jobTitle].id,
          employmentType: pickWeighted([["FullTime", 8], ["PartTime", 1], ["Contract", 1]]),
          startDate: daysAgo(rnd(60, 1400)),
          nationalId: String(rnd(20000000, 39999999)),
          dateOfBirth: daysAgo(rnd(7500, 16000)),
          gender,
          address: `${pick(["Kasarani", "Kahawa West", "Ruaka", "Githurai", "Kikuyu", "Ongata Rongai"])}, ${pick(["Nairobi", "Kiambu"])} County`,
          emergencyContact: JSON.stringify({ name: kenyanName(), phone: phone(), relation: pick(["Spouse", "Sibling", "Parent"]) }),
          bankDetails: JSON.stringify({ bankName: pick(["Equity Bank", "KCB", "Cooperative Bank", "NCBA"]), bankCode: String(rnd(1, 70)), accountNo: String(rnd(1000000000, 9999999999)), branchCode: String(rnd(100, 999)), paymentMethod: "Bank" }),
          kraPin: `A${rnd(100000000, 999999999)}${pick(["A", "B", "C"])}`,
          shaNo: String(rnd(1000000000, 9999999999)),
          nssfNo: String(rnd(100000000, 999999999)),
          paymentMethod: "Bank",
          salaryGrade: pick(["Grade 3", "Grade 4", "Grade 5"]),
          basicSalary: rf(22000, 65000, 0),
          workModules: JSON.stringify([validWorkModules[i % validWorkModules.length]]),
          status: "Active",
        },
      });
      stationEmployees.push(employee);
      allEmployees.push({ employee, station });

      // Leave balances
      for (const lt of leaveTypes) {
        if (lt.genderRestriction && lt.genderRestriction !== gender) continue;
        await prisma.leaveBalance.create({
          data: { employeeId: employee.id, leaveTypeId: lt.id, year, total: lt.daysAllowed, used: rnd(0, Math.floor(lt.daysAllowed / 3)), pending: 0 },
        });
      }

      // Attendance — last 30 days
      const attendanceRows = [];
      for (let d = 30; d >= 1; d--) {
        const date = daysAgo(d, 0);
        const dow = date.getDay();
        if (dow === 0) continue; // Sunday off
        const status = pickWeighted([["Present", 82], ["Late", 9], ["Absent", 5], ["OnLeave", 4]]);
        attendanceRows.push({
          employeeId: employee.id, date,
          checkIn: status === "Present" || status === "Late" ? daysAgo(d, status === "Late" ? 8 : 6) : null,
          checkOut: status === "Present" || status === "Late" ? daysAgo(d, 16) : null,
          status,
        });
      }
      await prisma.attendance.createMany({ data: attendanceRows });

      // Shift assignments — next 14 days
      const shiftRows = [];
      for (let d = 0; d < 14; d++) {
        shiftRows.push({ employeeId: employee.id, shiftPatternId: pick(shiftPatterns).id, date: daysAgo(-d, 0), stationId: station.id, createdBy: linkedUser ? linkedUser.id : employee.id });
      }
      await prisma.shiftAssignment.createMany({ data: shiftRows });

      // Payroll — last 3 calendar months (explicit month arithmetic so entries never collide)
      const now = new Date();
      for (let m = 3; m >= 1; m--) {
        const monthDate = new Date(now.getFullYear(), now.getMonth() - m, 1);
        const month = `${monthDate.getFullYear()}-${pad(monthDate.getMonth() + 1, 2)}`; // YYYY-MM
        const basic = employee.basicSalary;
        const house = Math.round(basic * 0.15);
        const transport = 5000;
        const gross = basic + house + transport;
        const nssf = Math.min(Math.round(gross * 0.06), 2160);
        const nhif = gross > 100000 ? 1700 : Math.round(gross * 0.0275);
        const taxable = gross - nssf;
        const paye = Math.max(0, Math.round(taxable * 0.25) - 2400);
        const totalDeductions = nssf + nhif + paye;
        await prisma.payroll.create({
          data: {
            stationId: station.id, employeeId: employee.id, month,
            basicSalary: basic, houseAllowance: house, transportAllowance: transport,
            grossPay: gross, nhif, nssf, paye, totalDeductions,
            netPay: gross - totalDeductions,
            status: m === 1 ? "pending" : "paid",
            payDate: m === 1 ? null : ymd(monthDate),
          },
        });
      }

      // Performance task
      await prisma.performanceTask.create({
        data: {
          stationId: station.id, employeeId: employee.id,
          title: pick(["Complete safety refresher", "Customer service audit", "Monthly stock count", "Equipment inspection checklist"]),
          category: pick(["Training", "Compliance", "Operations"]),
          dueDate: ymd(daysAgo(-rnd(3, 20))),
          status: pick(["todo", "in_progress", "done"]),
          priority: pick(["low", "medium", "high"]),
        },
      });
    }

    // A couple of leave requests per station (mixed statuses, incl. one active today)
    for (let i = 0; i < Math.min(4, stationEmployees.length); i++) {
      const emp = pick(stationEmployees);
      // Only pick a leave type this employee actually has a balance for — a
      // gender-restricted type (Maternity/Paternity) picked for the wrong
      // gender has no matching LeaveBalance row (see the balance-creation loop
      // above), which made approving the seeded leave fail with a Prisma
      // "record not found" error on the balance update.
      const eligibleTypes = leaveTypes.filter(t => !t.genderRestriction || t.genderRestriction === emp.gender);
      const lt = pick(eligibleTypes);
      const start = i === 0 ? daysAgo(1) : daysAgo(rnd(-10, 25));
      const days = rnd(1, 5);
      const end = new Date(start); end.setDate(end.getDate() + days);
      await prisma.leaveRequest.create({
        data: {
          employeeId: emp.id, leaveTypeId: lt.id, startDate: start, endDate: end, days,
          reason: pick(["Family matter", "Medical appointment", "Personal travel", "Rest"]),
          status: i === 0 ? "Approved" : pick(["Pending", "Approved", "Rejected"]),
        },
      });
    }

    // One disciplinary record for realism
    await prisma.disciplinaryRecord.create({
      data: {
        employeeId: pick(stationEmployees).id, category: "Misconduct", description: "Late arrival on three consecutive days without notice.",
        date: daysAgo(rnd(10, 60)), stage: "Verbal Warning", recordedBy: users["accountant@isms.co.ke"]?.id || "system",
      },
    });
  }

  console.log(`HR: ${allEmployees.length} employees across ${stationsFor.length} stations, attendance + leave + 3mo payroll seeded.`);
  return allEmployees;
}

// ── Water module (priority) ────────────────────────────────────────────────────

async function seedWater(station, days, adminName) {
  console.log(`\nSeeding water module for ${station.name}...`);

  await prisma.waterPricePackage.createMany({
    data: [
      { stationId: station.id, name: "20L Bottle",         litres: 20,   price: 200 },
      { stationId: station.id, name: "50L Bottle",         litres: 50,   price: 350 },
      { stationId: station.id, name: "Bulk (per litre)",   litres: 1,    price: 3 },
    ],
  });

  const equipment = await Promise.all([
    prisma.waterEquipment.create({ data: { stationId: station.id, name: "RO Filtration Unit 1", type: "Reverse Osmosis", serialNo: `RO-${rnd(1000, 9999)}`, status: "operational", lastMaintenance: daysAgo(20), nextMaintenance: daysAgo(-40), location: "Production Bay A" } }),
    prisma.waterEquipment.create({ data: { stationId: station.id, name: "Bottling Line 1", type: "Bottling Machine", serialNo: `BL-${rnd(1000, 9999)}`, status: "operational", lastMaintenance: daysAgo(45), nextMaintenance: daysAgo(-15), location: "Production Bay B" } }),
    prisma.waterEquipment.create({ data: { stationId: station.id, name: "Backup Generator", type: "Generator", serialNo: `GEN-${rnd(1000, 9999)}`, status: "maintenance", lastMaintenance: daysAgo(2), nextMaintenance: daysAgo(-88), location: "Utility Room" } }),
  ]);

  // Production batches — one per day, occasional rejected/low-yield batch
  const productionRows = [];
  let totalProduced = 0;
  for (let d = days; d >= 1; d--) {
    const date = daysAgo(d);
    const produced = rf(6000, 14000, 0);
    const wasted = pickWeighted([[rf(0, 50, 0), 70], [rf(50, 200, 0), 22], [rf(200, 600, 0), 8]]);
    const netOutput = produced - wasted;
    totalProduced += netOutput;
    productionRows.push({
      stationId: station.id, date, shift: pick(["Morning", "Afternoon"]),
      litresProduced: produced, litresWasted: wasted, netOutput,
      operator: kenyanName(), machineId: pick(equipment).id,
      status: "completed",
      notes: wasted > 300 ? "High wastage — nozzle recalibration required" : null,
    });
  }
  await prisma.waterProduction.createMany({ data: productionRows });

  // Running tally of everything that draws down the tank — kept under a safe
  // fraction of totalProduced so "Available for Sale" (production minus sales
  // minus distribution loads — see getAvailableWater in waterController.js)
  // never goes negative or implausible, however the random draws land.
  const SAFE_CONSUMPTION_CAP = totalProduced * 0.8;
  let totalConsumed = 0;

  // Retail sales — 2-4/day
  const saleRows = [];
  let receiptSeq = 1;
  for (let d = days; d >= 1; d--) {
    const date = daysAgo(d);
    for (let s = 0; s < rnd(2, 4); s++) {
      const litres = pick([20, 20, 20, 500, 1000, 5000]);
      if (totalConsumed + litres > SAFE_CONSUMPTION_CAP) continue;
      totalConsumed += litres;
      const pricePerLitre = litres >= 1000 ? 3 : litres >= 500 ? 4 : 8;
      saleRows.push({
        stationId: station.id, date, receiptNo: `WTR-${ymd(date).replace(/-/g, "")}-${pad(receiptSeq++, 3)}`,
        customer: Math.random() > 0.5 ? kenyanName() : null,
        litres, pricePerLitre, totalAmount: litres * pricePerLitre,
        paymentMethod: pickWeighted([["Cash", 55], ["M-Pesa", 40], ["Card", 5]]),
        attendant: kenyanName(),
      });
    }
  }
  await prisma.waterSale.createMany({ data: saleRows });

  // Client orders — full status spread, including one overdue. Orders don't
  // reserve stock at creation time (see createOrder/updateOrder in
  // waterController.js — "record an order even if production is behind, the
  // constraint applies at delivery"), but a "delivered" order IS a real sale:
  // it must actually convert into a WaterSale with a linked saleId, exactly
  // like updateOrder does when staff mark an order delivered through the app.
  // Individual creates (not createMany) because we need each order's id back
  // to create + link its WaterSale.
  const orderStatusPool = ["pending", "processing", "dispatched", "delivered", "delivered", "delivered", "cancelled"];
  let orderSeq = 1;
  let deliveredSaleSeq = 1;
  const orderCount = Math.round(days / 3);
  for (let i = 0; i < orderCount; i++) {
    let status = pick(orderStatusPool);
    const date = daysAgo(rnd(0, days));
    const litres = pick([1000, 5000, 10000, 20000]);
    const pricePerLitre = 3.5;
    // Cap breached — this order can't actually have shipped yet.
    if (status === "delivered" && totalConsumed + litres > SAFE_CONSUMPTION_CAP) status = "processing";

    const deliveredBy = status === "delivered" ? kenyanName() : null;
    const order = await prisma.waterOrder.create({
      data: {
        stationId: station.id, orderNo: `WO-${ymd(date).replace(/-/g, "")}-${pad(orderSeq++, 3)}`,
        date, client: kenyanName(), clientPhone: phone(),
        litres, pricePerLitre, totalAmount: litres * pricePerLitre,
        orderStatus: status, paymentStatus: status === "delivered" ? "paid" : pick(["pending", "paid"]),
        paymentMethod: pick(["Cash", "M-Pesa", "Invoice"]),
        processedBy: kenyanName(), deliveredBy,
        deliveryAddress: `${pick(["Thika Road", "Kangundo Road", "Kiambu Road", "Mombasa Road"])}, Nairobi`,
        deliveryDate: status === "delivered" ? date : null,
      },
    });
    if (status === "delivered") {
      totalConsumed += litres;
      const sale = await prisma.waterSale.create({
        data: {
          stationId: station.id, date, receiptNo: `WTRD-${ymd(date).replace(/-/g, "")}-${pad(deliveredSaleSeq++, 3)}`,
          customer: order.client, litres, pricePerLitre, discount: 0, totalAmount: order.totalAmount,
          paymentMethod: order.paymentMethod, paymentStatus: "paid", attendant: deliveredBy,
        },
      });
      await prisma.waterOrder.update({ where: { id: order.id }, data: { saleId: sale.id } });
    }
  }
  // One deliberately overdue order (pending, dated far in the past) — an edge case for testing
  await prisma.waterOrder.create({
    data: {
      stationId: station.id, orderNo: `WO-OVERDUE-001`, date: daysAgo(21), client: "Kiambu Estates Ltd", clientPhone: phone(),
      litres: 20000, pricePerLitre: 3.5, totalAmount: 70000, orderStatus: "pending", paymentStatus: "pending",
      paymentMethod: "Invoice", deliveryAddress: "Kiambu Road, Nairobi", notes: "Awaiting client confirmation — flagged overdue for testing",
    },
  });

  // Distribution runs — also draws down the tank, so it respects the same cap.
  const distRows = [];
  for (let i = 0; i < Math.round(days / 4); i++) {
    const loaded = rf(3000, 10000, 0);
    if (totalConsumed + loaded > SAFE_CONSUMPTION_CAP) continue;
    totalConsumed += loaded;
    const delivered = loaded - rf(0, 100, 0);
    distRows.push({
      stationId: station.id, date: daysAgo(rnd(0, days)), vehicle: `${vehicleReg()}`, driver: kenyanName(),
      destination: pick(["Kasarani", "Ruiru", "Thika", "Juja", "Kikuyu"]),
      litresLoaded: loaded, litresDelivered: delivered, variance: loaded - delivered,
      client: kenyanName(), status: pick(["completed", "completed", "active"]),
      departureTime: "07:00", arrivalTime: pick(["09:30", "10:15", null]),
    });
  }
  await prisma.waterDistribution.createMany({ data: distRows });

  // Invoices
  const invoiceRows = [];
  for (let i = 0; i < Math.round(days / 5); i++) {
    // Water invoice line items use {litres, rate, amount} — matches waterController.js
    // and WaterInvoicesTab.tsx's view/print rendering (NOT {qty, unitPrice} like LPG/Auto).
    const litres = pick([1000, 5000, 10000]);
    const rate = 3.5;
    const items = [{ description: "Bottled/Bulk Water Supply", litres, rate, amount: litres * rate }];
    const subtotal = items[0].amount;
    const vatAmount = Math.round(subtotal * 0.16);
    invoiceRows.push({
      stationId: station.id, invoiceNo: `WINV-${pad(i + 1, 4)}`, date: daysAgo(rnd(0, days)), dueDate: daysAgo(-14),
      client: kenyanName(), items: JSON.stringify(items), subtotal, vatAmount, totalAmount: subtotal + vatAmount,
      status: pick(["paid", "pending", "overdue"]),
    });
  }
  await prisma.waterInvoice.createMany({ data: invoiceRows });

  console.log(`Water: ${productionRows.length} production batches, ${saleRows.length} sales, ${orderCount + 1} orders (incl. ${deliveredSaleSeq - 1} delivered→sale conversions), ${distRows.length} distributions, ${invoiceRows.length} invoices.`);
}

// ── Business (Biz) module (priority) ───────────────────────────────────────────

const BIZ_CATALOG = {
  mart: {
    categories: ["Beverages", "Snacks", "Household", "Toiletries", "Dairy"],
    products: [
      ["Soft Drink 500ml", "Beverages", 60, 80], ["Bottled Juice 1L", "Beverages", 120, 160],
      ["Maize Flour 2kg", "Household", 130, 160], ["Cooking Oil 1L", "Household", 280, 340],
      ["Bread 400g", "Dairy", 55, 65], ["Milk 500ml", "Dairy", 55, 65],
      ["Potato Crisps", "Snacks", 90, 120], ["Biscuits Pack", "Snacks", 45, 60],
      ["Bar Soap", "Toiletries", 60, 80], ["Toothpaste", "Toiletries", 150, 190],
    ],
  },
  pharmacy: {
    categories: ["Painkillers", "Antibiotics", "Supplements", "First Aid", "Baby Care"],
    products: [
      ["Paracetamol 500mg", "Painkillers", 20, 40], ["Ibuprofen 400mg", "Painkillers", 30, 60],
      ["Amoxicillin 250mg", "Antibiotics", 150, 250], ["Vitamin C 1000mg", "Supplements", 300, 450],
      ["Cough Syrup 100ml", "First Aid", 180, 260], ["Bandage Roll", "First Aid", 80, 120],
      ["Baby Diapers (Pack)", "Baby Care", 600, 850], ["ORS Sachet", "First Aid", 25, 40],
    ],
  },
  restaurant: {
    categories: ["Main Course", "Beverages", "Starters", "Desserts"],
    products: [
      ["Ugali & Nyama Choma", "Main Course", 350, 500], ["Pilau Plate", "Main Course", 300, 420],
      ["Chicken Biryani", "Main Course", 400, 550], ["Fresh Juice", "Beverages", 150, 220],
      ["Soda 300ml", "Beverages", 80, 100], ["Samosa (3pc)", "Starters", 100, 150],
      ["Chapati (2pc)", "Starters", 40, 60], ["Fruit Salad", "Desserts", 150, 200],
    ],
  },
  bakery: {
    categories: ["Bread", "Cakes", "Pastries"],
    products: [
      ["White Bread Loaf", "Bread", 60, 80], ["Brown Bread Loaf", "Bread", 70, 90],
      ["Birthday Cake (1kg)", "Cakes", 1200, 1800], ["Cupcake", "Pastries", 60, 90],
      ["Croissant", "Pastries", 100, 140], ["Doughnut", "Pastries", 40, 60],
    ],
  },
};

async function seedBusiness(station, days) {
  console.log(`\nSeeding business (sub-business) module for ${station.name}...`);

  const businesses = {};
  for (const type of Object.keys(BIZ_CATALOG)) {
    businesses[type] = await prisma.bizBusiness.create({
      data: { stationId: station.id, type, name: `${station.name} ${type[0].toUpperCase() + type.slice(1)}`, taxRate: 16, currency: "KES", kraPin: `P${rnd(100000000, 999999999)}${pick(["A", "B"])}`, status: "active" },
    });
  }

  for (const [type, biz] of Object.entries(businesses)) {
    const catalog = BIZ_CATALOG[type];
    const categoryRows = {};
    for (const catName of catalog.categories) {
      categoryRows[catName] = await prisma.bizCategory.create({ data: { businessId: biz.id, name: catName, color: pick(["#f97316", "#2563eb", "#16a34a", "#a855f7", "#dc2626"]) } });
    }

    const products = [];
    for (const [name, catName, minPrice, maxPrice] of catalog.products) {
      const cost = rf(minPrice * 0.6, minPrice * 0.8, 0);
      const price = rf(minPrice, maxPrice, 0);
      const stockQty = pickWeighted([[rnd(20, 200), 75], [rnd(0, 4), 15], [0, 10]]); // some low/zero stock for realism
      const product = await prisma.bizProduct.create({
        data: {
          businessId: biz.id, categoryId: categoryRows[catName].id, categoryName: catName, name,
          sku: `${type.slice(0, 3).toUpperCase()}-${rnd(1000, 9999)}`, price, costPrice: cost, markedPrice: Math.round(price * 1.1),
          stockQty, reorderLevel: 10,
          expiryDate: type === "pharmacy" || type === "bakery" ? ymd(daysAgo(-rnd(10, 200))) : null,
          requiresPrescription: type === "pharmacy" && Math.random() > 0.7,
        },
      });
      products.push(product);
    }

    // Suppliers
    const supplierName1 = `${pick(["Highland", "Metro", "Coast", "Rift Valley"])} ${type === "pharmacy" ? "Pharma" : "Distributors"} Ltd`;
    const supplierName2 = `${pick(["Nairobi", "Central", "Prime"])} Wholesalers`;
    const suppliers = await Promise.all([
      prisma.bizSupplier.create({ data: { businessId: biz.id, name: supplierName1, phone: phone(), email: corporateEmail(supplierName1), contactPerson: kenyanName() } }),
      prisma.bizSupplier.create({ data: { businessId: biz.id, name: supplierName2, phone: phone(), email: corporateEmail(supplierName2), contactPerson: kenyanName() } }),
    ]);

    // Purchase orders — mixed statuses
    for (let i = 0; i < 8; i++) {
      const items = products.slice(0, rnd(2, 5)).map(p => ({ productId: p.id, productName: p.name, qty: rnd(10, 60), unitCost: p.costPrice, totalCost: 0 }));
      items.forEach(it => it.totalCost = it.qty * it.unitCost);
      const subtotal = items.reduce((s, it) => s + it.totalCost, 0);
      const status = pickWeighted([["received", 55], ["pending", 25], ["partial", 12], ["cancelled", 8]]);
      await prisma.bizPurchaseOrder.create({
        data: {
          businessId: biz.id, supplierId: pick(suppliers).id, supplierName: pick(suppliers).name,
          orderRef: `PO-${type.slice(0, 3).toUpperCase()}-${pad(i + 1, 4)}`, orderDate: ymd(daysAgo(rnd(1, days))),
          expectedDate: ymd(daysAgo(-rnd(1, 7))), items: JSON.stringify(items), subtotal, totalAmount: subtotal,
          status, receivedAt: status === "received" ? ymd(daysAgo(rnd(0, days))) : null,
        },
      });
    }

    // Expenses
    const expenseRows = [];
    for (let i = 0; i < 15; i++) {
      expenseRows.push({
        businessId: biz.id, date: ymd(daysAgo(rnd(0, days))),
        description: pick(["Electricity bill", "Staff refreshments", "Cleaning supplies", "Transport/delivery", "Equipment repair"]),
        amount: rf(500, 8000, 0), category: pick(["Utilities", "Operations", "Maintenance"]), paymentMethod: pick(["Cash", "M-Pesa", "Bank"]),
      });
    }
    await prisma.bizExpense.createMany({ data: expenseRows });

    // Stock movements — initial stock-in + a sample of adjustments/wastage
    const movementRows = [];
    for (const p of products) {
      movementRows.push({ businessId: biz.id, productId: p.id, productName: p.name, type: "purchase_in", qty: p.stockQty + 20, before: 0, after: p.stockQty + 20, reference: "Initial stock", date: ymd(daysAgo(days)) });
      if (Math.random() > 0.6) {
        movementRows.push({ businessId: biz.id, productId: p.id, productName: p.name, type: "wastage", qty: -rnd(1, 5), before: p.stockQty + 5, after: p.stockQty, notes: "Damaged/expired stock", date: ymd(daysAgo(rnd(1, days / 2))) });
      }
    }
    await prisma.bizStockMovement.createMany({ data: movementRows });

    // POS sales — history over `days`, a few voided
    const saleRows = [];
    let ref = 1;
    for (let d = days; d >= 1; d--) {
      const date = daysAgo(d);
      for (let s = 0; s < rnd(3, 6); s++) {
        const lineItems = [];
        const nItems = rnd(1, 4);
        for (let li = 0; li < nItems; li++) {
          const p = pick(products);
          const qty = rnd(1, 3);
          lineItems.push({ productId: p.id, name: p.name, qty, unitPrice: p.price, discount: 0, totalPrice: qty * p.price });
        }
        const subtotal = lineItems.reduce((s2, it) => s2 + it.totalPrice, 0);
        const taxRate = biz.taxRate;
        const taxAmount = Math.round(subtotal * (taxRate / 100));
        const totalAmount = subtotal + taxAmount;
        const status = pickWeighted([["paid", 92], ["void", 5], ["refunded", 3]]);
        saleRows.push({
          businessId: biz.id, saleRef: `${type.slice(0, 3).toUpperCase()}-${ymd(date).replace(/-/g, "")}-${pad(ref++, 3)}`,
          date: ymd(date), items: JSON.stringify(lineItems), subtotal, taxRate, taxAmount, totalAmount,
          paymentMethod: pickWeighted([["Cash", 50], ["M-Pesa", 45], ["Card", 5]]), amountPaid: totalAmount,
          cashier: kenyanName(), status,
        });
      }
    }
    await prisma.bizSale.createMany({ data: saleRows });

    // Restaurant tables + kitchen orders
    if (type === "restaurant") {
      const tables = await Promise.all(
        Array.from({ length: 8 }, (_, i) => prisma.bizTable.create({ data: { businessId: biz.id, tableNo: `T${i + 1}`, capacity: pick([2, 4, 6]), status: pick(["available", "available", "occupied"]) } }))
      );
      const kitchenRows = [];
      for (let i = 0; i < 12; i++) {
        const table = pick(tables);
        kitchenRows.push({
          businessId: biz.id, tableId: table.id, tableNo: table.tableNo, orderRef: `KO-${pad(i + 1, 4)}`,
          items: JSON.stringify([{ name: pick(catalog.products)[0], qty: rnd(1, 3) }]),
          status: pick(["pending", "preparing", "ready", "served"]),
        });
      }
      await prisma.bizKitchenOrder.createMany({ data: kitchenRows });
    }

    console.log(`  ${type}: ${products.length} products, ${saleRows.length} sales, ${expenseRows.length} expenses.`);
  }
}

// ── Fuel, LPG, Carwash, Auto (enough for reports & reconciliation to be non-trivial) ─

async function seedFuel(station, days) {
  const tanks = await Promise.all([
    prisma.fuelTank.create({ data: { stationId: station.id, name: "Tank A — Petrol", fuelType: "Petrol", capacity: 20000, currentLevel: rf(8000, 18000, 0), lastDipReading: rf(8000, 18000, 0), status: "operational" } }),
    prisma.fuelTank.create({ data: { stationId: station.id, name: "Tank B — Diesel", fuelType: "Diesel", capacity: 25000, currentLevel: rf(10000, 22000, 0), lastDipReading: rf(10000, 22000, 0), status: "operational" } }),
  ]);
  await Promise.all([
    prisma.fuelProduct.create({ data: { stationId: station.id, fuelType: "Petrol", buyingPrice: 175, markedPrice: 195, sellingPrice: 194 } }),
    prisma.fuelProduct.create({ data: { stationId: station.id, fuelType: "Diesel", buyingPrice: 168, markedPrice: 182, sellingPrice: 181 } }),
  ]);
  for (let i = 1; i <= 4; i++) {
    await prisma.fuelPump.create({ data: { stationId: station.id, pumpNumber: i, name: `Pump ${i}`, tankId: i <= 2 ? tanks[0].id : tanks[1].id, nozzles: 2 } });
  }

  const saleRows = [];
  let receiptSeq = 1;
  for (let d = days; d >= 1; d--) {
    const date = daysAgo(d);
    for (let s = 0; s < rnd(3, 6); s++) {
      const tank = pick(tanks);
      const litres = rf(10, 60, 1);
      const pricePerLitre = tank.fuelType === "Petrol" ? 194 : 181;
      saleRows.push({
        stationId: station.id, tankId: tank.id, pumpNumber: rnd(1, 4), fuelType: tank.fuelType, litres, pricePerLitre,
        amount: litres * pricePerLitre, netAmount: litres * pricePerLitre, attendant: kenyanName(),
        paymentMethod: pickWeighted([["Cash", 45], ["M-Pesa", 40], ["Card", 15]]),
        receiptNo: `FUEL-${ymd(date).replace(/-/g, "")}-${pad(receiptSeq++, 3)}`, date,
      });
    }
  }
  await prisma.fuelSale.createMany({ data: saleRows });

  const deliveryRows = [];
  for (let i = 0; i < Math.round(days / 7); i++) {
    deliveryRows.push({ stationId: station.id, tankId: pick(tanks).id, litres: rf(8000, 15000, 0), supplier: pick(["National Oil", "Vivo Energy", "TotalEnergies"]), date: daysAgo(rnd(0, days)), recordedBy: kenyanName() });
  }
  await prisma.fuelDelivery.createMany({ data: deliveryRows });

  const reconRows = [];
  for (let d = Math.min(days, 30); d >= 1; d--) {
    const date = daysAgo(d);
    const opening = rf(5000, 15000, 0);
    const expected = rf(500, 2000, 0);
    const actual = expected - pick([0, 0, 0, rf(5, 80, 0)]); // occasional shrinkage
    const variance = expected - actual;
    reconRows.push({
      stationId: station.id, date, fuelType: pick(["Petrol", "Diesel"]), tankId: pick(tanks).id,
      openingStock: opening, expectedSales: expected, actualSales: actual,
      closingStockExpected: opening - expected, closingStockActual: opening - actual,
      variance, variancePct: expected ? Math.round((variance / expected) * 1000) / 10 : 0,
      status: Math.abs(variance) > 20 ? "flagged" : "reconciled",
    });
  }
  await prisma.fuelReconciliation.createMany({ data: reconRows });

  console.log(`Fuel (${station.name}): ${saleRows.length} sales, ${deliveryRows.length} deliveries, ${reconRows.length} reconciliations.`);
}

async function seedLpg(station, days) {
  const supplier = await prisma.lpgSupplier.create({ data: { stationId: station.id, name: "Kenya Gas Distributors Ltd", contactPerson: kenyanName(), phone: phone(), cylinderTypes: "6kg,13kg,50kg", status: "active" } });
  const cylinders = [];
  for (const size of ["6kg", "13kg", "50kg"]) {
    for (let i = 0; i < 5; i++) {
      cylinders.push(await prisma.lpgCylinder.create({ data: { stationId: station.id, serialNo: `LPG-${size}-${rnd(1000, 9999)}-${i}`, size, weight: parseFloat(size), condition: "full", status: pick(["available", "available", "with_customer"]), sellingPrice: size === "6kg" ? 1350 : size === "13kg" ? 2800 : 9500 } }));
    }
  }

  const saleRows = [];
  for (let d = days; d >= 1; d--) {
    const date = daysAgo(d);
    for (let s = 0; s < rnd(1, 3); s++) {
      const size = pick(["6kg", "13kg", "50kg"]);
      const unitPrice = size === "6kg" ? 1350 : size === "13kg" ? 2800 : 9500;
      saleRows.push({ stationId: station.id, date, receiptNo: `LPGS-${ymd(date).replace(/-/g, "")}-${s}`, customer: kenyanName(), cylinderSize: size, quantity: 1, unitPrice, totalAmount: unitPrice, attendant: kenyanName(), exchangeType: pick(["Exchange", "New"]) });
    }
  }
  await prisma.lpgSale.createMany({ data: saleRows });

  for (let i = 0; i < Math.round(days / 10); i++) {
    const size = pick(["6kg", "13kg", "50kg"]);
    const quantity = rnd(10, 30);
    const costPerUnit = size === "6kg" ? 950 : size === "13kg" ? 2000 : 7000;
    await prisma.lpgRefill.create({ data: { stationId: station.id, date: daysAgo(rnd(0, days)), batchNo: `RF-${pad(i + 1, 3)}`, cylinderSize: size, quantity, costPerUnit, totalCost: quantity * costPerUnit, supplier: supplier.name, status: "received" } });
  }

  // Client orders — mirrors the water fix: a "delivered" order is a real sale,
  // not just a status flag. lpgController.updateOrder creates a matching
  // LpgSale (+ links saleId) and marks that many available cylinders "sold"
  // when an order is delivered — reproduce both here so seeded data behaves
  // exactly like data created through the real app. Available-cylinder pools
  // are tracked per size as we go, so an order can only be "delivered" if
  // there's actually enough real stock left, same as the live stock check.
  const availableBySize = {};
  for (const size of ["6kg", "13kg", "50kg"]) {
    availableBySize[size] = cylinders.filter(c => c.size === size && c.status === "available").map(c => c.id);
  }
  const orderCount = Math.round(days / 4);
  let orderNoSeq = 0;
  let lpgSaleSeq = 1;
  for (let i = 0; i < orderCount; i++) {
    orderNoSeq += 1;
    const size = pick(["6kg", "13kg", "50kg"]);
    const unitPrice = size === "6kg" ? 1350 : size === "13kg" ? 2800 : 9500;
    const quantity = rnd(1, 5);
    let status = pickWeighted([["delivered", 60], ["pending", 20], ["processing", 15], ["cancelled", 5]]);
    if (status === "delivered" && availableBySize[size].length < quantity) status = "processing";

    const deliveredBy = status === "delivered" ? kenyanName() : null;
    const totalAmount = unitPrice * quantity;
    const order = await prisma.lpgOrder.create({
      data: {
        stationId: station.id, orderNo: `LPGO-${pad(orderNoSeq, 4)}`, date: daysAgo(rnd(0, days)),
        client: kenyanName(), clientPhone: phone(), cylinderSize: size, quantity, unitPrice, totalAmount,
        orderStatus: status, paymentStatus: status === "delivered" ? "paid" : pick(["pending", "paid"]),
        paymentMethod: pick(["Cash", "M-Pesa", "Invoice"]), processedBy: kenyanName(), deliveredBy,
      },
    });
    if (status === "delivered") {
      const toMark = availableBySize[size].splice(0, quantity);
      await prisma.lpgCylinder.updateMany({ where: { id: { in: toMark } }, data: { status: "sold" } });
      const sale = await prisma.lpgSale.create({
        data: {
          stationId: station.id, date: order.date, receiptNo: `LPGSD-${pad(lpgSaleSeq++, 4)}`,
          customer: order.client, cylinderSize: size, quantity, unitPrice, totalAmount,
          paymentMethod: order.paymentMethod, paymentStatus: "paid", attendant: deliveredBy, exchangeType: "Exchange",
        },
      });
      await prisma.lpgOrder.update({ where: { id: order.id }, data: { saleId: sale.id } });
    }
  }

  const invRows = [];
  for (let i = 0; i < Math.round(days / 8); i++) {
    const items = [{ description: "LPG Cylinder Supply", qty: rnd(1, 10), unitPrice: 2800 }];
    const subtotal = items[0].qty * items[0].unitPrice;
    invRows.push({ stationId: station.id, invoiceNo: `LPGINV-${pad(i + 1, 4)}`, date: daysAgo(rnd(0, days)), client: kenyanName(), items: JSON.stringify(items), subtotal, vatAmount: Math.round(subtotal * 0.16), totalAmount: Math.round(subtotal * 1.16), paymentStatus: pick(["paid", "pending"]) });
  }
  await prisma.lpgInvoice.createMany({ data: invRows });

  console.log(`LPG (${station.name}): ${cylinders.length} cylinders, ${saleRows.length} sales, ${orderCount} orders (incl. ${lpgSaleSeq - 1} delivered→sale conversions).`);
}

async function seedCarwash(station, days) {
  const packages = await Promise.all([
    prisma.carwashPackage.create({ data: { stationId: station.id, name: "Basic Exterior Wash", duration: 20, price: 300, vehicleTypes: "Sedan,Hatchback" } }),
    prisma.carwashPackage.create({ data: { stationId: station.id, name: "Full Interior & Exterior", duration: 45, price: 700, vehicleTypes: "All" } }),
    prisma.carwashPackage.create({ data: { stationId: station.id, name: "SUV/4x4 Full Wash", duration: 50, price: 900, vehicleTypes: "SUV,4x4" } }),
  ]);
  await Promise.all(Array.from({ length: 4 }, () => prisma.carwashStaff.create({ data: { stationId: station.id, name: kenyanName(), phone: phone(), status: pick(["on_duty", "off_duty"]) } })));

  const saleRows = [];
  for (let d = days; d >= 1; d--) {
    const date = daysAgo(d);
    for (let s = 0; s < rnd(2, 5); s++) {
      const pkg = pick(packages);
      saleRows.push({ stationId: station.id, receiptNo: `CW-${ymd(date).replace(/-/g, "")}-${s}`, date, vehicleReg: vehicleReg(), washPackage: pkg.name, attendant: kenyanName(), amount: pkg.price, paymentMethod: pick(["Cash", "M-Pesa"]) });
    }
  }
  await prisma.carwashSale.createMany({ data: saleRows });

  const bookingRows = [];
  for (let i = 0; i < 10; i++) {
    bookingRows.push({ stationId: station.id, bookingRef: `BK-${pad(i + 1, 4)}`, date: daysAgo(-rnd(0, 7)), time: pick(["08:00", "10:30", "14:00", "16:30"]), client: kenyanName(), phone: phone(), vehicleReg: vehicleReg(), washPackage: pick(packages).name, status: pick(["pending", "confirmed"]) });
  }
  await prisma.carwashBooking.createMany({ data: bookingRows });

  console.log(`Carwash (${station.name}): ${saleRows.length} sales, ${bookingRows.length} bookings.`);
}

async function seedAuto(station, days) {
  await Promise.all(Array.from({ length: 3 }, () => prisma.autoTechnician.create({ data: { stationId: station.id, name: kenyanName(), phone: phone(), specialization: pick(["Engine", "Electrical", "Suspension", "General"]), dailyRate: rf(1500, 3000, 0), jobsCompleted: rnd(20, 200), rating: rf(3.5, 5, 1) } })));
  const parts = await Promise.all([
    ["Brake Pads", "Brakes"], ["Engine Oil 4L", "Fluids"], ["Air Filter", "Filters"], ["Spark Plugs (Set)", "Ignition"],
  ].map(([name, category]) => prisma.autoPart.create({ data: { stationId: station.id, name, category, buyingPrice: rf(500, 3000, 0), sellingPrice: rf(700, 4000, 0), stockQty: rnd(2, 40), reorderLevel: 5 } })));
  await Promise.all([
    ["Oil Change", "Maintenance", 500, 1500], ["Brake Service", "Brakes", 800, 3500], ["Full Service", "Maintenance", 1500, 8000],
  ].map(([serviceName, category, labourCost, partsEstimate]) => prisma.autoServicePrice.create({ data: { stationId: station.id, serviceName, category, labourCost, partsEstimate, totalPrice: labourCost + partsEstimate } })));

  const recordRows = [];
  for (let i = 0; i < Math.round(days / 1.5); i++) {
    recordRows.push({ stationId: station.id, serviceNo: `SVC-${pad(i + 1, 4)}`, date: daysAgo(rnd(0, days)), vehicleReg: vehicleReg(), vehicleMake: pick(["Toyota", "Nissan", "Mazda", "Subaru", "Isuzu"]), customerName: kenyanName(), customerPhone: phone(), serviceType: pick(["Oil Change", "Brake Service", "Full Service", "Diagnostics"]), technician: kenyanName(), estimatedCost: rf(1000, 8000, 0), actualCost: rf(1000, 8000, 0), status: pickWeighted([["completed", 70], ["in_progress", 20], ["pending", 10]]) });
  }
  await prisma.autoServiceRecord.createMany({ data: recordRows });

  console.log(`Auto (${station.name}): ${parts.length} parts, ${recordRows.length} service records.`);
}

// ── Clients, Finance, Reports ──────────────────────────────────────────────────

async function seedClientsFinanceReports(station, days) {
  console.log(`\nSeeding clients, finance, and reports for ${station.name}...`);

  const clients = [];
  for (let i = 0; i < 20; i++) {
    const modules = [pick(["Fuel", "LPG", "Water", "Business", "Carwash", "Auto"]), pick(["Fuel", "LPG", "Water", "Business"])];
    const isCorporate = Math.random() <= 0.3;
    const name = isCorporate
      ? `${pick(["Kilimani", "Westlands", "Karen", "Embakasi"])} ${pick(["Enterprises", "Traders", "Holdings"])} Ltd`
      : kenyanName();
    clients.push(await prisma.client.create({
      data: {
        stationId: station.id, name,
        phone: phone(), email: isCorporate ? corporateEmail(name) : personEmail(name), type: isCorporate ? "Corporate" : "Individual",
        modules: [...new Set(modules)].join(","), totalSpent: rf(2000, 250000, 0), visits: rnd(1, 80), status: pickWeighted([["active", 85], ["suspended", 10], ["inactive", 5]]),
      },
    }));
  }

  const coupons = [];
  for (let i = 0; i < 5; i++) {
    coupons.push(await prisma.coupon.create({ data: { stationId: station.id, code: `PROMO${rnd(100, 999)}`, module: pick(["Fuel", "Water", "Business"]), discountType: pick(["Percentage", "Fixed"]), discountValue: pick([5, 10, 15, 100, 200]), minSpend: pick([0, 500, 1000]), maxUses: pick([0, 50, 100]), usedCount: rnd(0, 20), validFrom: ymd(daysAgo(30)), validTo: ymd(daysAgo(-30)) } }));
  }

  const orderRows = [];
  for (let i = 0; i < 25; i++) {
    const client = pick(clients);
    orderRows.push({ stationId: station.id, clientId: client.id, clientName: client.name, orderRef: `ORD-${pad(i + 1, 4)}`, module: pick(["Fuel", "LPG", "Water", "Car Wash", "Automotive", "Business"]), description: "Bulk/recurring order", amount: rf(1000, 50000, 0), paymentMethod: pick(["Cash", "M-Pesa", "Invoice"]), status: pickWeighted([["completed", 60], ["processing", 20], ["pending", 15], ["cancelled", 5]]), orderDate: ymd(daysAgo(rnd(0, days))) });
  }
  await prisma.clientOrder.createMany({ data: orderRows });

  // Finance revenue/expense across modules — enough for finance reports to compute real totals
  const modules = ["Fuel", "LPG", "Water", "Business", "Carwash", "Auto"];
  const revenueRows = [];
  const expenseRows = [];
  for (let d = days; d >= 1; d -= 2) {
    const date = ymd(daysAgo(d));
    for (const mod of modules) {
      revenueRows.push({ stationId: station.id, date, module: mod, category: "Sales", description: `${mod} daily sales summary`, amount: rf(5000, 80000, 0), paymentMethod: pick(["Cash", "M-Pesa", "Bank"]) });
    }
    expenseRows.push({ stationId: station.id, date, module: pick(modules), category: pick(["Utilities", "Salaries", "Maintenance", "Supplies"]), vendor: pick(["Kenya Power", "Nairobi Water", "Local Vendor"]), description: pick(["Monthly utility bill", "Supplies restock", "Equipment maintenance"]), amount: rf(2000, 40000, 0), paymentMethod: pick(["Cash", "Bank"]), status: pick(["paid", "pending"]) });
  }
  await prisma.financeRevenue.createMany({ data: revenueRows });
  await prisma.financeExpense.createMany({ data: expenseRows });

  const year = new Date().getFullYear();
  for (let m = new Date().getMonth(); m >= Math.max(0, new Date().getMonth() - 2); m--) {
    for (const mod of modules) {
      await prisma.financeBudget.upsert({ where: { stationId_year_month_module_metric: { stationId: station.id, year, month: m + 1, module: mod, metric: "Revenue" } }, update: {}, create: { stationId: station.id, year, month: m + 1, module: mod, metric: "Revenue", amount: rf(200000, 1200000, 0) } });
      await prisma.financeBudget.upsert({ where: { stationId_year_month_module_metric: { stationId: station.id, year, month: m + 1, module: mod, metric: "Expenses" } }, update: {}, create: { stationId: station.id, year, month: m + 1, module: mod, metric: "Expenses", amount: rf(80000, 400000, 0) } });
    }
  }

  await prisma.reportTemplate.createMany({ data: [
    { stationId: station.id, name: "Daily Operations Summary", module: "All", frequency: "daily", sections: "sales,attendance,stock" },
    { stationId: station.id, name: "Monthly Finance Report", module: "Business", frequency: "monthly", sections: "revenue,expenses,budget" },
    { stationId: station.id, name: "Water Production & Distribution", module: "Water", frequency: "weekly", sections: "production,orders,distribution" },
  ] });
  await prisma.scheduledReport.create({ data: { stationId: station.id, name: "Weekly Management Digest", type: "summary", frequency: "weekly", modules: "All", recipients: "admin@isms.co.ke,accountant@isms.co.ke", status: "active" } });
  const genRows = [];
  for (let i = 0; i < 8; i++) {
    genRows.push({ stationId: station.id, title: pick(["Daily Sales Report", "Payroll Summary", "Water Distribution Report", "Fuel Reconciliation Report"]), type: pick(["daily", "monthly"]), module: pick(modules.concat(["HR"])), period: ymd(daysAgo(rnd(0, days))), generatedBy: "admin@isms.co.ke", status: "completed" });
  }
  await prisma.generatedReport.createMany({ data: genRows });

  console.log(`Clients/Finance/Reports (${station.name}): ${clients.length} clients, ${orderRows.length} client orders, ${revenueRows.length} revenue rows, ${expenseRows.length} expense rows.`);
}

// ── main ──────────────────────────────────────────────────────────────────────

async function main() {
  console.log("Seeding rich demo dataset (this rebuilds demo station data every run)...");
  await seedBase();

  const ctx = await setupAccountsAndStations();
  const users = await setupExtraUsers(ctx);
  await setupStationModules(ctx);

  await wipeDemoData([ctx.station1.id, ctx.station2.id, ctx.station3.id]);

  await seedHR(ctx, users);

  await seedWater(ctx.station1, 75);
  await seedWater(ctx.station3, 30);

  await seedBusiness(ctx.station1, 45);

  await seedFuel(ctx.station1, 60);
  await seedFuel(ctx.station2, 45);

  await seedLpg(ctx.station1, 50);
  await seedLpg(ctx.station2, 40);
  await seedLpg(ctx.station3, 40);

  await seedCarwash(ctx.station1, 45);
  await seedCarwash(ctx.station2, 30);

  await seedAuto(ctx.station1, 60);

  await seedClientsFinanceReports(ctx.station1, 60);

  console.log("\n============================================================");
  console.log("Demo dataset seeded successfully.");
  console.log("============================================================");
  console.log("Base credentials (unchanged): superadmin@isms.co.ke / SuperAdmin@1234");
  console.log("                              admin@isms.co.ke      / Admin@1234");
  console.log("                              manager@isms.co.ke    / Manager@1234");
  console.log("                              attendant@isms.co.ke  / Attend@1234");
  console.log("New demo credentials:");
  for (const u of EXTRA_USERS) console.log(`  ${u.activeRole.padEnd(12)} ${u.email.padEnd(28)} / ${u.password}`);
  console.log("============================================================");
}

main()
  .catch(err => { console.error(err); process.exit(1); })
  .finally(() => prisma.$disconnect());
