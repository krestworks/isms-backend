"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requireModuleEnabled } = require("../middleware/moduleGate");
const { requestAction } = require("../controllers/approvalsController");
const c = require("../controllers/autoController");

const router = Router();
router.use(authenticate);
router.use(requireModuleEnabled("auto"));

router.get("/service-records",       requirePermission("auto.jobs.view"),   c.listServiceRecords);
router.post("/service-records",      requirePermission("auto.jobs.create"), c.createServiceRecord);
router.put("/service-records/:id",   requirePermission("auto.jobs.update"), c.updateServiceRecord);
router.delete("/service-records/:id",requirePermission("auto.jobs.update"), requestAction("AutoServiceRecord"));

router.get("/bills",       requirePermission("auto.billing.view"),   c.listBills);
router.post("/bills",      requirePermission("auto.billing.manage"), c.createBill);
router.put("/bills/:id",   requirePermission("auto.billing.manage"), c.updateBill);
router.delete("/bills/:id",requirePermission("auto.billing.manage"), requestAction("AutoBill"));
router.get("/bills/:id/receipt.pdf", requirePermission("auto.billing.view"), c.downloadBillReceiptPdf);

router.get("/invoices",       requirePermission("auto.billing.view"),   c.listInvoices);
router.post("/invoices",      requirePermission("auto.invoices.issue"), c.createInvoice);
router.put("/invoices/:id",   requirePermission("auto.invoices.issue"), c.updateInvoice);
router.delete("/invoices/:id",requirePermission("auto.invoices.issue"), requestAction("AutoInvoice"));
router.post("/invoices/:id/email", requirePermission("auto.invoices.issue"), c.emailInvoice);
router.get("/invoices/:id/pdf", requirePermission("auto.billing.view"),   c.downloadInvoicePdf);

router.get("/parts",       requirePermission("auto.parts.view"),      c.listParts);
router.post("/parts",      requirePermission("auto.inventory.manage"),c.createPart);
router.put("/parts/:id",   requirePermission("auto.inventory.manage"),c.updatePart);
router.delete("/parts/:id",requirePermission("auto.inventory.manage"),c.deletePart);

router.get("/pricing",       requirePermission("auto.pricing.view"),   c.listPricing);
router.post("/pricing",      requirePermission("auto.pricing.manage"), c.createPricing);
router.put("/pricing/:id",   requirePermission("auto.pricing.manage"), c.updatePricing);
router.delete("/pricing/:id",requirePermission("auto.pricing.manage"), c.deletePricing);

router.get("/technicians",       requirePermission("auto.technicians.view"),   c.listTechnicians);
router.post("/technicians",      requirePermission("auto.technicians.manage"), c.createTechnician);
router.put("/technicians/:id",   requirePermission("auto.technicians.manage"), c.updateTechnician);
router.delete("/technicians/:id",requirePermission("auto.technicians.manage"), c.deleteTechnician);

module.exports = router;
