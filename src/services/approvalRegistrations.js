"use strict";
/**
 * Central registry of every Tier-1 (two-person-approval) action.
 * Required once from routes/index.js so registration runs at server start.
 *
 * To add a new sensitive action later: extract its mutation into a bare
 * `xCore(entityId)` in the owning controller (see existing examples), then
 * add one `register(...)` call here. The registry key is the entity type
 * (must be unique) — NOT the permission code, since several actions often
 * share one permission code (e.g. fuel's tank/pump/product deletes are all
 * gated by "fuel.tanks.edit").
 */
const approvalService = require("./approvalService");
const fuelController = require("../controllers/fuelController");
const lpgController = require("../controllers/lpgController");
const waterController = require("../controllers/waterController");
const carwashController = require("../controllers/carwashController");
const bizController = require("../controllers/bizController");
const autoController = require("../controllers/autoController");
const inventoryController = require("../controllers/inventoryController");
const financeController = require("../controllers/financeController");
const hrEmployeesController = require("../controllers/hrEmployeesController");
const hrPayrollController = require("../controllers/hrPayrollController");
const hrDocumentsController = require("../controllers/hrDocumentsController");
const clientsController = require("../controllers/clientsController");
const settingsController = require("../controllers/settingsController");
const stationsController = require("../controllers/stationsController");
const permissionsController = require("../controllers/permissionsController");

// ── Sales (void) ────────────────────────────────────────────────────────────
approvalService.register("FuelSale", {
  module: "fuel", actionKey: "fuel.sales.void", label: "Void fuel sale", execute: fuelController.voidSaleCore,
});
approvalService.register("LpgSale", {
  module: "lpg", actionKey: "lpg.sales.void", label: "Void LPG sale", execute: lpgController.voidSaleCore,
});
approvalService.register("WaterSale", {
  module: "water", actionKey: "water.sales.record", label: "Void water sale", execute: waterController.voidSaleCore,
});
approvalService.register("CarwashSale", {
  module: "carwash", actionKey: "carwash.sales.void", label: "Void carwash sale", execute: carwashController.voidSaleCore,
});
approvalService.register("BizSale", {
  module: "business", actionKey: "business.pos.void", label: "Void business sale", execute: bizController.voidSaleCore,
});

// ── Fuel ──────────────────────────────────────────────────────────────────
approvalService.register("FuelTank", {
  module: "fuel", actionKey: "fuel.tanks.edit", label: "Delete fuel tank", execute: fuelController.deleteTankCore,
});
approvalService.register("FuelPump", {
  module: "fuel", actionKey: "fuel.tanks.edit", label: "Delete fuel pump", execute: fuelController.deletePumpCore,
});
approvalService.register("FuelProduct", {
  module: "fuel", actionKey: "fuel.tanks.edit", label: "Delete fuel product", execute: fuelController.deleteProductCore,
});

// ── LPG ───────────────────────────────────────────────────────────────────
approvalService.register("LpgCylinder", {
  module: "lpg", actionKey: "lpg.cylinders.manage", label: "Delete LPG cylinder", execute: lpgController.deleteCylinderCore,
});
approvalService.register("LpgSupplier", {
  module: "lpg", actionKey: "lpg.suppliers.manage", label: "Delete LPG supplier", execute: lpgController.deleteSupplierCore,
});
approvalService.register("LpgInvoice", {
  module: "lpg", actionKey: "lpg.invoices.issue", label: "Delete LPG invoice", execute: lpgController.deleteInvoiceCore,
});
approvalService.register("LpgOrder", {
  module: "lpg", actionKey: "lpg.orders.create", label: "Delete LPG order", execute: lpgController.deleteOrderCore,
});

// ── Water ─────────────────────────────────────────────────────────────────
approvalService.register("WaterProduction", {
  module: "water", actionKey: "water.production.log", label: "Delete water production batch", execute: waterController.deleteProductionCore,
});
approvalService.register("WaterEquipment", {
  module: "water", actionKey: "water.equipment.manage", label: "Delete water equipment", execute: waterController.deleteEquipmentCore,
});
approvalService.register("WaterOrder", {
  module: "water", actionKey: "water.orders.create", label: "Delete water order", execute: waterController.deleteOrderCore,
});
approvalService.register("WaterDistribution", {
  module: "water", actionKey: "water.distributions.deliver", label: "Delete water distribution run", execute: waterController.deleteDistributionCore,
});
approvalService.register("WaterInvoice", {
  module: "water", actionKey: "water.invoices.issue", label: "Delete water invoice", execute: waterController.deleteInvoiceCore,
});

// ── Auto ──────────────────────────────────────────────────────────────────
approvalService.register("AutoBill", {
  module: "auto", actionKey: "auto.billing.manage", label: "Delete auto bill", execute: autoController.deleteBillCore,
});
approvalService.register("AutoInvoice", {
  module: "auto", actionKey: "auto.invoices.issue", label: "Delete auto invoice", execute: autoController.deleteInvoiceCore,
});
approvalService.register("AutoServiceRecord", {
  module: "auto", actionKey: "auto.jobs.update", label: "Delete auto service record", execute: autoController.deleteServiceRecordCore,
});

// ── Business ──────────────────────────────────────────────────────────────
approvalService.register("BizPurchaseOrder", {
  module: "business", actionKey: "business.orders.create", label: "Delete purchase order", execute: bizController.deletePurchaseOrderCore,
});
approvalService.register("BizExpense", {
  module: "business", actionKey: "business.expenses.record", label: "Delete business expense", execute: bizController.deleteExpenseCore,
});
approvalService.register("BizProduct", {
  module: "business", actionKey: "business.products.manage", label: "Delete business product", execute: bizController.deleteProductCore,
});

// ── Central Inventory ─────────────────────────────────────────────────────
approvalService.register("InventoryItem", {
  module: "inventory", actionKey: "inventory.items.manage", label: "Delete inventory item", execute: inventoryController.deleteItemCore,
});
approvalService.register("Supplier", {
  module: "inventory", actionKey: "inventory.suppliers.manage", label: "Delete inventory supplier", execute: inventoryController.deleteSupplierCore,
});

// ── Finance ───────────────────────────────────────────────────────────────
approvalService.register("FinanceRevenue", {
  module: "finance", actionKey: "finance.revenue.record", label: "Delete revenue entry", execute: financeController.deleteRevenueCore,
});
approvalService.register("FinanceExpense", {
  module: "finance", actionKey: "finance.expenses.approve", label: "Delete finance expense", execute: financeController.deleteExpenseCore,
});
approvalService.register("FinanceBudget", {
  module: "finance", actionKey: "finance.budgets.manage", label: "Delete budget", execute: financeController.deleteBudgetCore,
});

// ── HR ────────────────────────────────────────────────────────────────────
approvalService.register("Employee", {
  module: "hr", actionKey: "hr.staff.terminate", label: "Delete employee", execute: hrEmployeesController.deleteEmployeeCore,
});
approvalService.register("Payroll", {
  module: "hr", actionKey: "hr.payroll.process", label: "Delete payroll run", execute: hrPayrollController.deletePayrollCore,
});
approvalService.register("EmployeeDocument", {
  module: "hr", actionKey: "hr.staff.edit", label: "Delete employee document", execute: hrDocumentsController.deleteDocumentCore,
});

// ── Clients ───────────────────────────────────────────────────────────────
approvalService.register("Client", {
  module: "clients", actionKey: "clients.edit", label: "Delete client", execute: clientsController.deleteClientCore,
});
approvalService.register("ClientOrder", {
  module: "clients", actionKey: "clients.orders.manage", label: "Delete client order", execute: clientsController.deleteOrderCore,
});

// ── Settings / Stations / Permissions ─────────────────────────────────────
approvalService.register("VatRate", {
  module: "settings", actionKey: "settings.edit", label: "Delete VAT rate", execute: settingsController.deleteVatRateCore,
});
approvalService.register("StationPurge", {
  module: "stations", actionKey: "stations.manage", label: "Permanently purge station", execute: stationsController.purgeStationCore,
});
approvalService.register("Role", {
  module: "permissions", actionKey: "settings.permissions.manage", label: "Delete role", execute: permissionsController.deleteRoleCore,
});
