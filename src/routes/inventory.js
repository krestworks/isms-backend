"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const { requirePermission } = require("../middleware/authorize");
const { requestAction } = require("../controllers/approvalsController");
const c = require("../controllers/inventoryController");

const router = Router();
router.use(authenticate);

// Dashboard
router.get("/dashboard", requirePermission("inventory.view"), c.getDashboard);

// Suppliers
router.get("/suppliers",       requirePermission("inventory.view"),              c.listSuppliers);
router.post("/suppliers",      requirePermission("inventory.suppliers.manage"),  c.createSupplier);
router.put("/suppliers/:id",   requirePermission("inventory.suppliers.manage"),  c.updateSupplier);
router.delete("/suppliers/:id", requirePermission("inventory.suppliers.manage"), requestAction("Supplier"));

// Items
router.get("/items",            requirePermission("inventory.view"),         c.listItems);
router.get("/items/:id",        requirePermission("inventory.view"),         c.getItem);
router.post("/items",           requirePermission("inventory.items.manage"), c.createItem);
router.put("/items/:id",        requirePermission("inventory.items.manage"), c.updateItem);
router.delete("/items/:id",     requirePermission("inventory.items.manage"), requestAction("InventoryItem"));
router.post("/items/:id/adjust", requirePermission("inventory.adjust"),      c.adjustStock);

// Stock movements
router.get("/movements", requirePermission("inventory.view"), c.listMovements);

// Purchase Orders
router.get("/po",          requirePermission("inventory.view"),       c.listPOs);
router.get("/po/:id",      requirePermission("inventory.view"),       c.getPO);
router.post("/po",         requirePermission("inventory.po.manage"), c.createPO);
router.put("/po/:id",      requirePermission("inventory.po.manage"), c.updatePO);

// Goods Receipts
router.get("/grn",          requirePermission("inventory.view"),    c.listGRNs);
router.post("/grn",         requirePermission("inventory.receive"), c.createGRN);
router.post("/grn/:id/post", requirePermission("inventory.receive"), c.postGRN);

module.exports = router;
