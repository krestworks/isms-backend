"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requireModuleEnabled } = require("../middleware/moduleGate");
const { requestAction } = require("../controllers/approvalsController");
const c = require("../controllers/carwashController");

const router = Router();
router.use(authenticate);
router.use(requireModuleEnabled("carwash"));

router.get("/sales",       requirePermission("carwash.sales.view"),   c.listSales);
router.post("/sales",      requirePermission("carwash.sales.record"), c.createSale);
router.put("/sales/:id",   requirePermission("carwash.sales.record"), c.updateSale);
router.delete("/sales/:id",requirePermission("carwash.sales.void"),   requestAction("CarwashSale"));
router.get("/sales/:id/receipt.pdf", requirePermission("carwash.sales.view"), c.downloadSaleReceiptPdf);

router.get("/bookings",       requirePermission("carwash.bookings.view"),   c.listBookings);
router.post("/bookings",      requirePermission("carwash.bookings.create"), c.createBooking);
router.put("/bookings/:id",   requirePermission("carwash.bookings.create"), c.updateBooking);
router.delete("/bookings/:id",requirePermission("carwash.bookings.cancel"), c.deleteBooking);

router.get("/staff",       requirePermission("carwash.staff.view"),   c.listStaff);
router.post("/staff",      requirePermission("carwash.staff.manage"), c.createStaff);
router.put("/staff/:id",   requirePermission("carwash.staff.manage"), c.updateStaff);
router.delete("/staff/:id",requirePermission("carwash.staff.manage"), c.deleteStaff);

router.get("/queue",       requirePermission("carwash.queue.view"),   c.listQueue);
router.post("/queue",      requirePermission("carwash.queue.manage"), c.createQueue);
router.put("/queue/:id",   requirePermission("carwash.queue.manage"), c.updateQueue);
router.delete("/queue/:id",requirePermission("carwash.queue.manage"), c.deleteQueue);

router.get("/packages",       requirePermission("carwash.packages.view"),   c.listPackages);
router.post("/packages",      requirePermission("carwash.packages.manage"), c.createPackage);
router.put("/packages/:id",   requirePermission("carwash.packages.manage"), c.updatePackage);
router.delete("/packages/:id",requirePermission("carwash.packages.manage"), c.deletePackage);

module.exports = router;
