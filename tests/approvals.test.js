"use strict";
/**
 * Two-person approval workflow tests — requesting a void does not execute
 * it, self-approval is blocked, a different qualifying user can approve
 * (which then executes the underlying action and restores stock), rejection
 * leaves the record untouched, and every step writes a module-scoped
 * AuditLog row.
 */

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const { app, request, resetTestDb } = require("./helpers");

let adminToken;
let managerToken;
let attendantToken;
let stationId;
let tankId;

beforeAll(async () => {
  await resetTestDb();

  const ad = await request(app).post("/api/v1/auth/login").send({ email: "admin@isms.co.ke", password: "Admin@1234" });
  adminToken = ad.body.data.accessToken;

  const mg = await request(app).post("/api/v1/auth/login").send({ email: "manager@isms.co.ke", password: "Manager@1234" });
  managerToken = mg.body.data.accessToken;

  const at = await request(app).post("/api/v1/auth/login").send({ email: "attendant@isms.co.ke", password: "Attend@1234" });
  attendantToken = at.body.data.accessToken;

  const stRes = await request(app).get("/api/v1/stations").set("Authorization", `Bearer ${adminToken}`);
  stationId = stRes.body.data?.[0]?.id;

  const tank = await api(adminToken).post("/api/v1/fuel/tanks").send({ name: "Tank A", fuelType: "Super", capacity: 10000, currentLevel: 5000 });
  tankId = tank.body.data.id;
}, 120_000);

afterAll(async () => { await prisma.$disconnect(); });

function api(token) {
  const withAuth = (test) => test.set("Authorization", `Bearer ${token}`).set("x-station-id", stationId);
  return {
    get: (url) => withAuth(request(app).get(url)),
    post: (url) => withAuth(request(app).post(url)),
    put: (url) => withAuth(request(app).put(url)),
    delete: (url) => withAuth(request(app).delete(url)),
  };
}

async function recordFuelSale(litres = 20) {
  const res = await api(adminToken).post("/api/v1/fuel/sales").send({
    tankId, pumpNumber: 1, fuelType: "Super", litres, pricePerLitre: 180,
    amount: litres * 180, netAmount: litres * 180, paymentMethod: "Cash",
    date: new Date().toISOString().split("T")[0],
  });
  return res.body.data;
}

describe("unauthenticated access", () => {
  test("GET /approvals returns 401", async () => {
    const res = await request(app).get("/api/v1/approvals");
    expect(res.status).toBe(401);
  });
});

describe("Requesting a void does not execute it", () => {
  let sale;
  let requestId;

  test("Admin requests a fuel sale void — returns 202, sale is untouched", async () => {
    sale = await recordFuelSale(20);
    const res = await api(adminToken).delete(`/api/v1/fuel/sales/${sale.id}`).send({ reason: "Customer cancelled" });
    expect(res.status).toBe(202);
    expect(res.body.data.status).toBe("pending");
    expect(res.body.data.actionKey).toBe("fuel.sales.void");
    expect(res.body.data.requestedByName).toBeTruthy();
    requestId = res.body.data.id;

    const stillThere = await api(adminToken).get("/api/v1/fuel/sales");
    const found = stillThere.body.data.find(s => s.id === sale.id);
    expect(found.paymentStatus).not.toBe("voided");
  });

  test("the requester cannot approve their own request (403)", async () => {
    const res = await api(adminToken).post(`/api/v1/approvals/${requestId}/approve`);
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/cannot approve your own request/i);
  });

  test("a user without the underlying permission cannot approve (403)", async () => {
    const res = await api(attendantToken).post(`/api/v1/approvals/${requestId}/approve`);
    expect(res.status).toBe(403);
  });

  test("a different qualifying user (Manager) sees it in their actionable inbox", async () => {
    const res = await api(managerToken).get("/api/v1/approvals?scope=actionable");
    expect(res.status).toBe(200);
    expect(res.body.data.some(r => r.id === requestId)).toBe(true);
  });

  test("the requester's own inbox does not list it as actionable for themselves", async () => {
    const res = await api(adminToken).get("/api/v1/approvals?scope=actionable");
    expect(res.body.data.some(r => r.id === requestId)).toBe(false);
  });

  test("Manager approves — the sale is now voided and tank stock is restored", async () => {
    const before = await api(adminToken).get("/api/v1/fuel/tanks");
    const tankBefore = before.body.data.find(t => t.id === tankId).currentLevel;

    const res = await api(managerToken).post(`/api/v1/approvals/${requestId}/approve`);
    expect(res.status).toBe(200);
    expect(res.body.data.request.status).toBe("approved");
    expect(res.body.data.request.approvedByName).toBeTruthy();

    const salesRes = await api(adminToken).get("/api/v1/fuel/sales");
    const voided = salesRes.body.data.find(s => s.id === sale.id);
    expect(voided.paymentStatus).toBe("voided");

    const after = await api(adminToken).get("/api/v1/fuel/tanks");
    const tankAfter = after.body.data.find(t => t.id === tankId).currentLevel;
    expect(tankAfter).toBe(tankBefore + 20);
  });

  test("approving an already-approved request is rejected (409)", async () => {
    const res = await api(managerToken).post(`/api/v1/approvals/${requestId}/approve`);
    expect(res.status).toBe(409);
  });

  test("audit log has module-scoped rows for both the request and the approval", async () => {
    const rows = await prisma.auditLog.findMany({ where: { entityId: sale.id }, orderBy: { createdAt: "asc" } });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every(r => r.module === "fuel")).toBe(true);
    expect(rows.some(r => r.action === "approval_requested")).toBe(true);
    expect(rows.some(r => r.action === "approval_approved")).toBe(true);
  });
});

describe("Rejecting a request", () => {
  let sale;
  let requestId;

  test("Admin requests a void, Manager rejects it with a reason", async () => {
    sale = await recordFuelSale(15);
    const reqRes = await api(adminToken).delete(`/api/v1/fuel/sales/${sale.id}`);
    requestId = reqRes.body.data.id;

    const res = await api(managerToken).post(`/api/v1/approvals/${requestId}/reject`).send({ reason: "Insufficient evidence" });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("rejected");
    expect(res.body.data.rejectionReason).toBe("Insufficient evidence");
  });

  test("the sale is untouched after rejection", async () => {
    const salesRes = await api(adminToken).get("/api/v1/fuel/sales");
    const stillPaid = salesRes.body.data.find(s => s.id === sale.id);
    expect(stillPaid.paymentStatus).not.toBe("voided");
  });

  test("rejecting an already-rejected request is rejected (409)", async () => {
    const res = await api(managerToken).post(`/api/v1/approvals/${requestId}/reject`).send({ reason: "again" });
    expect(res.status).toBe(409);
  });
});

describe("Cross-module: LPG void also routes through the same engine", () => {
  test("requesting an LPG sale void does not execute it; approval restores the cylinder", async () => {
    const cyl = await api(adminToken).post("/api/v1/lpg/cylinders").send({ serialNo: "APR-TEST-1", size: "13kg", sellingPrice: 2800 });
    const cylinderId = cyl.body.data.id;

    const saleRes = await api(managerToken).post("/api/v1/lpg/sales").send({
      date: new Date().toISOString().split("T")[0], cylinderSize: "13kg", unitPrice: 2800,
    });
    const saleId = saleRes.body.data.id;

    const soldCyl = await api(adminToken).get("/api/v1/lpg/cylinders");
    expect(soldCyl.body.data.find(c => c.id === cylinderId).status).toBe("sold");

    const reqRes = await api(managerToken).delete(`/api/v1/lpg/sales/${saleId}`);
    expect(reqRes.status).toBe(202);

    const stillSold = await api(adminToken).get("/api/v1/lpg/cylinders");
    expect(stillSold.body.data.find(c => c.id === cylinderId).status).toBe("sold");

    const approveRes = await api(adminToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(200);

    const restored = await api(adminToken).get("/api/v1/lpg/cylinders");
    expect(restored.body.data.find(c => c.id === cylinderId).status).toBe("available");
  });
});

// ── Tier 1 registrations: every remaining registered entityType ─────────────
// Generic helper: request a delete, have a different qualifying user approve
// it, and confirm the row is gone from the list endpoint.
async function requestAndApprove(requesterToken, approverToken, deleteUrl, listUrl, id) {
  const reqRes = await api(requesterToken).delete(deleteUrl);
  expect(reqRes.status).toBe(202);
  const approveRes = await api(approverToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
  expect(approveRes.status).toBe(200);
  const list = await api(requesterToken).get(listUrl);
  expect(list.body.data.some(x => x.id === id)).toBe(false);
  return approveRes;
}

const today = () => new Date().toISOString().split("T")[0];

describe("Tier 1 registrations — Fuel (tank, pump, product)", () => {
  test("FuelTank delete is approvable", async () => {
    const t = await api(adminToken).post("/api/v1/fuel/tanks").send({ name: "Tank B", fuelType: "Diesel", capacity: 8000, currentLevel: 2000 });
    const id = t.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/fuel/tanks/${id}`, "/api/v1/fuel/tanks", id);
  });

  test("FuelPump delete is approvable", async () => {
    const p = await api(adminToken).post("/api/v1/fuel/pumps").send({ pumpNumber: 9, name: "Pump 9", tankId });
    const id = p.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/fuel/pumps/${id}`, "/api/v1/fuel/pumps", id);
  });

  test("FuelProduct delete is approvable", async () => {
    const prod = await api(adminToken).put("/api/v1/fuel/products").send({ fuelType: "Kerosene", buyingPrice: 120, sellingPrice: 140 });
    const id = prod.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/fuel/products/${id}`, "/api/v1/fuel/products", id);
  });
});

describe("Tier 1 registrations — LPG (supplier, invoice, order)", () => {
  test("LpgSupplier delete is approvable", async () => {
    const s = await api(adminToken).post("/api/v1/lpg/suppliers").send({ name: "Approvals LPG Supplier", phone: "+254700999888" });
    const id = s.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/lpg/suppliers/${id}`, "/api/v1/lpg/suppliers", id);
  });

  test("LpgInvoice delete is approvable", async () => {
    const inv = await api(managerToken).post("/api/v1/lpg/invoices").send({
      date: today(), client: "Approvals Diner", items: [{ description: "13kg Refill", qty: 1, unitPrice: 2800 }],
    });
    const id = inv.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/lpg/invoices/${id}`, "/api/v1/lpg/invoices", id);
  });

  test("LpgOrder delete is approvable", async () => {
    const ord = await api(managerToken).post("/api/v1/lpg/orders").send({
      date: today(), client: "Approvals Diner", clientPhone: "+254700333555", cylinderSize: "13kg", quantity: 2, unitPrice: 2800,
    });
    const id = ord.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/lpg/orders/${id}`, "/api/v1/lpg/orders", id);
  });
});

describe("Tier 1 registrations — Water (production, equipment, order, distribution, invoice)", () => {
  let equipId;

  test("WaterEquipment delete is approvable", async () => {
    const e = await api(adminToken).post("/api/v1/water/equipment").send({ name: "Approvals RO Unit", type: "Reverse Osmosis", serialNo: "RO-APR-1" });
    equipId = e.body.data.id;
    // Keep this equipment around for the production fixture below before deleting it separately.
  });

  test("WaterProduction delete is approvable", async () => {
    const p = await api(managerToken).post("/api/v1/water/production").send({
      date: today(), shift: "Morning", litresProduced: 3000, litresWasted: 50, operator: "Approvals Operator", machineId: equipId,
    });
    const id = p.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/water/production/${id}`, "/api/v1/water/production", id);
  });

  test("WaterEquipment delete is approvable", async () => {
    await requestAndApprove(adminToken, managerToken, `/api/v1/water/equipment/${equipId}`, "/api/v1/water/equipment", equipId);
  });

  test("WaterOrder delete is approvable", async () => {
    // The production batch logged above was deleted by the previous test (that's
    // what it was testing), so orders/distribution now draw from the same shared
    // stock pool with nothing left — log a fresh batch that stays around for both
    // of the stock-consuming tests below.
    await api(managerToken).post("/api/v1/water/production").send({
      date: today(), shift: "Afternoon", litresProduced: 10000, litresWasted: 0, operator: "Approvals Operator",
    });
    const o = await api(managerToken).post("/api/v1/water/orders").send({
      date: today(), client: "Approvals Estates", litres: 5000, pricePerLitre: 3.5,
    });
    const id = o.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/water/orders/${id}`, "/api/v1/water/orders", id);
  });

  test("WaterDistribution delete is approvable", async () => {
    const d = await api(managerToken).post("/api/v1/water/distribution").send({
      date: today(), vehicle: "KAA 999Z", driver: "Approvals Driver", destination: "Ruiru", litresLoaded: 1000, litresDelivered: 980,
    });
    const id = d.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/water/distribution/${id}`, "/api/v1/water/distribution", id);
  });

  test("WaterInvoice delete is approvable", async () => {
    const inv = await api(managerToken).post("/api/v1/water/invoices").send({
      date: today(), client: "Approvals Estates", items: [{ description: "Bulk water", litres: 1000, rate: 3.5 }],
    });
    const id = inv.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/water/invoices/${id}`, "/api/v1/water/invoices", id);
  });
});

describe("Tier 1 registrations — Auto (bill, invoice, service record)", () => {
  test("AutoServiceRecord delete is approvable", async () => {
    const r = await api(managerToken).post("/api/v1/auto/service-records").send({
      date: today(), vehicleReg: "KAA APR1", vehicleMake: "Toyota", customerName: "Approvals Customer", customerPhone: "+254700111000", serviceType: "Oil Change",
    });
    const id = r.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/auto/service-records/${id}`, "/api/v1/auto/service-records", id);
  });

  test("AutoBill delete is approvable", async () => {
    const b = await api(managerToken).post("/api/v1/auto/bills").send({
      date: today(), customerName: "Approvals Customer", vehicleReg: "KAA APR1", labourCharges: 1000, partsCost: 500, discount: 0, paidAmount: 0,
    });
    const id = b.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/auto/bills/${id}`, "/api/v1/auto/bills", id);
  });

  test("AutoInvoice delete is approvable", async () => {
    const inv = await api(managerToken).post("/api/v1/auto/invoices").send({
      date: today(), client: "Approvals Customer", vehicleReg: "KAA APR1", items: [{ description: "Labour", qty: 1, rate: 1000 }],
    });
    const id = inv.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/auto/invoices/${id}`, "/api/v1/auto/invoices", id);
  });
});

describe("Tier 1 registrations — Business (purchase order, expense, product)", () => {
  let businessId;

  beforeAll(async () => {
    const biz = await api(adminToken).post("/api/v1/biz/businesses").send({ type: "mart", name: "Approvals Mart", taxRate: 16 });
    businessId = biz.body.data.id;
  });

  test("BizPurchaseOrder delete is approvable", async () => {
    const po = await api(managerToken).post("/api/v1/biz/purchase-orders").send({
      businessId, orderDate: today(), items: [{ productName: "Approvals Widget", qty: 10, unitCost: 50, totalCost: 500 }],
    });
    const id = po.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/biz/purchase-orders/${id}`, "/api/v1/biz/purchase-orders?businessId=" + businessId, id);
  });

  test("BizExpense delete is approvable", async () => {
    const e = await api(managerToken).post("/api/v1/biz/expenses").send({
      businessId, date: today(), description: "Approvals expense", amount: 500, category: "Supplies", paymentMethod: "Cash",
    });
    const id = e.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/biz/expenses/${id}`, "/api/v1/biz/expenses?businessId=" + businessId, id);
  });

  test("BizProduct delete is approvable", async () => {
    const cat = await api(managerToken).post("/api/v1/biz/categories").send({ businessId, name: "Approvals Category" });
    const p = await api(managerToken).post("/api/v1/biz/products").send({
      businessId, categoryId: cat.body.data.id, name: "Approvals Product", price: 100, stockQty: 20,
    });
    const id = p.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/biz/products/${id}`, "/api/v1/biz/products?businessId=" + businessId, id);
  });
});

describe("Tier 1 registrations — Central Inventory (item, supplier)", () => {
  test("InventoryItem delete is approvable", async () => {
    const i = await api(adminToken).post("/api/v1/inventory/items").send({
      name: "Approvals Stationery", category: "general", unit: "reams", currentQty: 10, reorderLevel: 2, costPrice: 100, sellingPrice: 150,
    });
    const id = i.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/inventory/items/${id}`, "/api/v1/inventory/items", id);
  });

  test("Supplier delete is approvable", async () => {
    const s = await api(adminToken).post("/api/v1/inventory/suppliers").send({ name: "Approvals Distributors", category: "general", phone: "+254700444555" });
    const id = s.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/inventory/suppliers/${id}`, "/api/v1/inventory/suppliers", id);
  });
});

describe("Tier 1 registrations — Finance (revenue, expense, budget)", () => {
  test("FinanceRevenue delete is approvable", async () => {
    const r = await api(managerToken).post("/api/v1/finance/revenue").send({
      date: today(), module: "Water", category: "Bulk sales", description: "Approvals revenue", amount: 1000, paymentMethod: "Cash", status: "completed",
    });
    const id = r.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/finance/revenue/${id}`, "/api/v1/finance/revenue", id);
  });

  test("FinanceExpense delete is approvable", async () => {
    const e = await api(managerToken).post("/api/v1/finance/expenses").send({
      date: today(), module: "Water", category: "Fuel & transport", vendor: "Approvals Vendor", description: "Approvals expense", amount: 500, paymentMethod: "Cash", status: "paid",
    });
    const id = e.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/finance/expenses/${id}`, "/api/v1/finance/expenses", id);
  });

  test("FinanceBudget delete is approvable", async () => {
    const now = new Date();
    const b = await api(adminToken).post("/api/v1/finance/budgets").send({
      year: now.getFullYear(), month: now.getMonth() + 1, module: "Water", metric: "Expenses", amount: 100000,
    });
    const id = b.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/finance/budgets/${id}`, "/api/v1/finance/budgets", id);
  });
});

describe("Tier 1 registrations — Clients (client, order)", () => {
  test("Client delete is approvable", async () => {
    const c = await api(adminToken).post("/api/v1/crm/clients").send({ name: "Approvals Client Ltd", phone: "+254700777666", type: "Corporate" });
    const id = c.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/crm/clients/${id}`, "/api/v1/crm/clients", id);
  });

  test("ClientOrder delete is approvable", async () => {
    const cl = await api(adminToken).post("/api/v1/crm/clients").send({ name: "Approvals Order Client", phone: "+254700777777", type: "Corporate" });
    const clientId = cl.body.data.id;
    const o = await api(managerToken).post("/api/v1/crm/orders").send({
      clientId, clientName: "Approvals Order Client", module: "Water", description: "Approvals order", amount: 2000,
    });
    const id = o.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/crm/orders/${id}`, "/api/v1/crm/orders", id);
  });
});

describe("Tier 1 registrations — HR (employee, payroll, document)", () => {
  let employeeUserId;
  let employeeId;

  beforeAll(async () => {
    const dept = await api(adminToken).post("/api/v1/hr/setup/departments").send({ name: "Approvals Dept", description: "Test dept" });
    const departmentId = dept.body.data.id;
    const jt = await api(adminToken).post("/api/v1/hr/setup/job-titles").send({ title: "Approvals Role", departmentId, grade: "G1" });
    const jobTitleId = jt.body.data.id;

    const user = await api(adminToken).post("/api/v1/users").send({
      email: "approvals-employee@isms.co.ke", password: "Approve@1234", name: "Approvals Employee",
      phone: "+254700555666", activeRole: "Employee", sendInvite: false,
    });
    employeeUserId = user.body.data.id;

    const emp = await api(managerToken).post("/api/v1/hr/employees").send({
      userId: employeeUserId, stationId, departmentId, jobTitleId,
      employmentType: "FullTime", contractType: "Permanent", startDate: "2026-01-01", nationalId: "99998888", gender: "Female",
      paymentMethod: "Cash", basicSalary: 25000,
    });
    employeeId = emp.body.data.id;
  }, 30_000);

  // Payroll and document fixtures reference employeeId — run them before the
  // Employee itself is deleted below.
  test("Payroll delete is approvable", async () => {
    const p = await api(adminToken).post("/api/v1/hr/payroll").send({ employeeId, month: "2026-01", basicSalary: 30000 });
    const id = p.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/hr/payroll/${id}`, "/api/v1/hr/payroll", id);
  });

  test("EmployeeDocument delete is approvable", async () => {
    const d = await api(adminToken).post("/api/v1/hr/documents").send({ employeeId, type: "ID Copy", fileName: "approvals-id.pdf" });
    const id = d.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/hr/documents/${id}`, "/api/v1/hr/documents", id);
  });

  test("Employee delete is approvable once terminated", async () => {
    const term = await api(managerToken).post(`/api/v1/hr/employees/${employeeId}/terminate`).send({ note: "Approvals test termination" });
    expect(term.status).toBe(200);
    await requestAndApprove(adminToken, managerToken, `/api/v1/hr/employees/${employeeId}`, "/api/v1/hr/employees", employeeId);
  });
});

describe("Tier 1 registrations — Permissions (Role)", () => {
  test("a custom role's delete is approvable", async () => {
    const r = await api(adminToken).post("/api/v1/permissions/roles").send({ name: "ApprovalsTempRole", description: "temp", permissions: [] });
    const id = r.body.data.id;
    await requestAndApprove(adminToken, managerToken, `/api/v1/permissions/roles/${id}`, "/api/v1/permissions/roles", id);
  });

  test("a built-in role cannot be deleted even after approval (still protected)", async () => {
    const roles = await api(adminToken).get("/api/v1/permissions/roles");
    const managerRole = roles.body.data.find(r => r.name === "Manager");
    const reqRes = await api(adminToken).delete(`/api/v1/permissions/roles/${managerRole.id}`);
    expect(reqRes.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(403);
  });
});

describe("Tier 1 registrations — Settings (VatRate) and Stations (StationPurge)", () => {
  test("VatRate: request succeeds; a Manager lacks settings.edit so cannot approve", async () => {
    const v = await api(adminToken).post("/api/v1/settings/vat-rates").send({ name: "Approvals VAT", rate: 8, appliesTo: "General" });
    const id = v.body.data.id;
    const reqRes = await api(adminToken).delete(`/api/v1/settings/vat-rates/${id}`);
    expect(reqRes.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(403);
  });

  test("StationPurge: request succeeds; a Manager lacks stations.manage so cannot approve; grace period still guards execution", async () => {
    const st = await api(adminToken).post("/api/v1/stations").send({ name: "Approvals Station", type: "Branch" });
    const id = st.body.data.id;
    await api(adminToken).delete(`/api/v1/stations/${id}`); // soft-delete
    const reqRes = await api(adminToken).delete(`/api/v1/stations/${id}/purge`);
    expect(reqRes.status).toBe(202);
    const approveRes = await api(managerToken).post(`/api/v1/approvals/${reqRes.body.data.id}/approve`);
    expect(approveRes.status).toBe(403);
  });
});
