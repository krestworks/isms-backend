"use strict";
const { Router } = require("express");
const { authenticate } = require("../middleware/auth");
const c = require("../controllers/inventoryController");

const router = Router();
router.use(authenticate);

// Dashboard
router.get("/dashboard", c.getDashboard);

// Suppliers
router.get("/suppliers",       c.listSuppliers);
router.post("/suppliers",      c.createSupplier);
router.put("/suppliers/:id",   c.updateSupplier);
router.delete("/suppliers/:id", c.deleteSupplier);

// Items
router.get("/items",            c.listItems);
router.get("/items/:id",        c.getItem);
router.post("/items",           c.createItem);
router.put("/items/:id",        c.updateItem);
router.delete("/items/:id",     c.deleteItem);
router.post("/items/:id/adjust", c.adjustStock);

// Stock movements
router.get("/movements", c.listMovements);

// Purchase Orders
router.get("/po",          c.listPOs);
router.get("/po/:id",      c.getPO);
router.post("/po",         c.createPO);
router.put("/po/:id",      c.updatePO);

// Goods Receipts
router.get("/grn",          c.listGRNs);
router.post("/grn",         c.createGRN);
router.post("/grn/:id/post", c.postGRN);

module.exports = router;
