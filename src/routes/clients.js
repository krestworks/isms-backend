"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requestAction } = require("../controllers/approvalsController");
const c = require("../controllers/clientsController");

const router = Router();
router.use(authenticate);

// Clients
router.get("/clients",        requirePermission("clients.view"),   c.listClients);
router.post("/clients",       requirePermission("clients.create"), c.createClient);
router.put("/clients/:id",    requirePermission("clients.edit"),   c.updateClient);
router.delete("/clients/:id", requirePermission("clients.edit"),   requestAction("Client"));

// Coupons
router.get("/coupons",        requirePermission("clients.coupons.view"),  c.listCoupons);
router.post("/coupons",       requirePermission("clients.coupons.issue"), c.createCoupon);
router.put("/coupons/:id",    requirePermission("clients.coupons.issue"), c.updateCoupon);
router.delete("/coupons/:id", requirePermission("clients.coupons.issue"), c.deleteCoupon);

// Client Orders
router.get("/orders",         requirePermission("clients.orders.view"),   c.listOrders);
router.post("/orders",        requirePermission("clients.orders.manage"),c.createOrder);
router.put("/orders/:id",     requirePermission("clients.orders.manage"),c.updateOrder);
router.delete("/orders/:id",  requirePermission("clients.orders.manage"),requestAction("ClientOrder"));

module.exports = router;
