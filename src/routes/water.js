const express = require("express");
const router = express.Router();
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requireModuleEnabled } = require("../middleware/moduleGate");
const { requestAction } = require("../controllers/approvalsController");
const ctrl = require("../controllers/waterController");

router.use(authenticate);
router.use(requireModuleEnabled("water"));

// Summary
router.get("/summary", requirePermission("water.production.view"), ctrl.getSummary);

// Production
router.get("/production",       requirePermission("water.production.view"),    ctrl.listProduction);
router.post("/production",      requirePermission("water.production.log"),      ctrl.createProduction);
router.put("/production/:id",   requirePermission("water.production.log"),      ctrl.updateProduction);
router.delete("/production/:id", requirePermission("water.production.log"),     requestAction("WaterProduction"));

// Equipment
router.get("/equipment",        requirePermission("water.equipment.view"),      ctrl.listEquipment);
router.post("/equipment",       requirePermission("water.equipment.manage"),    ctrl.createEquipment);
router.put("/equipment/:id",    requirePermission("water.equipment.manage"),    ctrl.updateEquipment);
router.delete("/equipment/:id", requirePermission("water.equipment.manage"),    requestAction("WaterEquipment"));

// Sales
router.get("/sales",            requirePermission("water.production.view"),     ctrl.listSales);
router.post("/sales",           requirePermission("water.sales.record"),        ctrl.createSale);
router.put("/sales/:id",        requirePermission("water.sales.record"),        ctrl.updateSale);
router.delete("/sales/:id",     requirePermission("water.sales.record"),        requestAction("WaterSale"));
router.get("/sales/:id/receipt.pdf", requirePermission("water.production.view"), ctrl.downloadSaleReceiptPdf);

// Orders
router.get("/orders",           requirePermission("water.production.view"),     ctrl.listOrders);
router.post("/orders",          requirePermission("water.orders.create"),       ctrl.createOrder);
router.put("/orders/:id",       requirePermission("water.orders.create"),       ctrl.updateOrder);
router.delete("/orders/:id",    requirePermission("water.orders.create"),       requestAction("WaterOrder"));

// Distribution
router.get("/distribution",       requirePermission("water.production.view"),       ctrl.listDistribution);
router.post("/distribution",      requirePermission("water.distributions.deliver"), ctrl.createDistribution);
router.put("/distribution/:id",   requirePermission("water.distributions.deliver"), ctrl.updateDistribution);
router.delete("/distribution/:id", requirePermission("water.distributions.deliver"), requestAction("WaterDistribution"));

// Invoices
router.get("/invoices",         requirePermission("water.production.view"),     ctrl.listInvoices);
router.post("/invoices",        requirePermission("water.invoices.issue"),      ctrl.createInvoice);
router.put("/invoices/:id",     requirePermission("water.invoices.issue"),      ctrl.updateInvoice);
router.delete("/invoices/:id",  requirePermission("water.invoices.issue"),      requestAction("WaterInvoice"));
router.post("/invoices/:id/email", requirePermission("water.invoices.issue"),   ctrl.emailInvoice);
router.get("/invoices/:id/pdf", requirePermission("water.production.view"),     ctrl.downloadInvoicePdf);

// Price packages
router.get("/price-packages",       requirePermission("water.production.view"), ctrl.listPricePackages);
router.post("/price-packages",      requirePermission("water.pricing.manage"),  ctrl.createPricePackage);
router.put("/price-packages/:id",   requirePermission("water.pricing.manage"),  ctrl.updatePricePackage);
router.delete("/price-packages/:id",requirePermission("water.pricing.manage"),  ctrl.deletePricePackage);

module.exports = router;
