"use strict";
const prisma = require("../config/prisma");
const { hasPermission } = require("../services/permissionService");
const { canAccessStation } = require("../middleware/station");
const inventorySync = require("../services/inventorySyncService");

const ok  = (res, data, status = 200, meta) =>
  res.status(status).json(meta ? { success: true, data, meta } : { success: true, data });
const err = (res, msg, status = 400) =>
  res.status(status).json({ success: false, message: msg });

// ── Station resolver with account scope ───────────────────────────────────────

async function resolveStation(req) {
  const isAdmin = await hasPermission(req.user.sub, "global", "stations.view");
  if (isAdmin) {
    const h = req.headers["x-station-id"];
    if (!h || h === "global") return null;
    if (req.user.accountId) {
      const st = await prisma.station.findFirst({ where: { id: h, accountId: req.user.accountId }, select: { id: true } });
      return st?.id ?? null;
    }
    return h;
  }
  const u = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true } });
  return u?.homeLocation ?? null;
}

async function getAccountStationIds(accountId) {
  if (!accountId) return null;
  const stations = await prisma.station.findMany({ where: { accountId, deletedAt: null }, select: { id: true } });
  return stations.map(s => s.id);
}

const poNo  = () => `PO-${Date.now().toString(36).toUpperCase()}`;
const grnNo = () => `GRN-${Date.now().toString(36).toUpperCase()}`;

// ── Suppliers ─────────────────────────────────────────────────────────────────

exports.listSuppliers = async (req, res) => {
  try {
    const stationId  = await resolveStation(req);
    const accountId  = req.user.accountId ?? null;
    const { category, status } = req.query;

    const where = {};
    if (status)   where.status   = status;
    if (category) where.category = category;
    if (accountId) where.accountId = accountId;
    if (stationId) where.stationId = stationId;
    else if (accountId) {
      const ids = await getAccountStationIds(accountId);
      if (ids) where.stationId = { in: ids };
    }

    const data = await prisma.supplier.findMany({ where, orderBy: { name: "asc" } });
    ok(res, data);
  } catch (e) { err(res, e.message, 500); }
};

exports.createSupplier = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return err(res, "Station context required", 400);
    const { name, contactName, phone, email, address, category, taxPin, bankDetails, paymentTerms, notes } = req.body;
    if (!name) return err(res, "Supplier name required");
    const data = await prisma.supplier.create({
      data: { stationId, accountId: req.user.accountId ?? null, name, contactName, phone, email, address, category, taxPin, bankDetails, paymentTerms, notes },
    });
    ok(res, data, 201);
  } catch (e) { err(res, e.message, 500); }
};

exports.updateSupplier = async (req, res) => {
  try {
    const existing = await prisma.supplier.findUnique({ where: { id: req.params.id } });
    if (!existing) return err(res, "Supplier not found", 404);
    if (!await canAccessStation(req, existing.stationId)) return err(res, "Access denied", 403);
    const { name, contactName, phone, email, address, category, taxPin, bankDetails, paymentTerms, status, notes } = req.body;
    const data = await prisma.supplier.update({
      where: { id: req.params.id },
      data: { name, contactName, phone, email, address, category, taxPin, bankDetails, paymentTerms, status, notes },
    });
    ok(res, data);
  } catch (e) { err(res, e.message, 500); }
};

async function deleteSupplierCore(id) {
  await prisma.supplier.delete({ where: { id } });
  return { id };
}
exports.deleteSupplierCore = deleteSupplierCore;

// ── Inventory Items ───────────────────────────────────────────────────────────

exports.listItems = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    const accountId = req.user.accountId ?? null;
    const { category, status, lowStock, page = "1", limit = "50" } = req.query;
    const pageNum  = Math.max(1, +page || 1);
    const limitNum = Math.min(200, Math.max(1, +limit || 50));

    const where = {};
    if (status)   where.status   = status;
    if (category) where.category = category;
    if (accountId) where.accountId = accountId;

    if (stationId) {
      where.stationId = stationId;
    } else if (accountId) {
      const ids = await getAccountStationIds(accountId);
      if (ids) where.stationId = { in: ids };
    }

    if (lowStock === "true") {
      where.currentQty = { lte: prisma.inventoryItem.fields.reorderLevel };
    }

    const [items, total] = await prisma.$transaction([
      prisma.inventoryItem.findMany({
        where,
        orderBy: { name: "asc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.inventoryItem.count({ where }),
    ]);

    ok(res, items, 200, { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) });
  } catch (e) { err(res, e.message, 500); }
};

exports.getItem = async (req, res) => {
  try {
    const item = await prisma.inventoryItem.findUnique({ where: { id: req.params.id } });
    if (!item) return err(res, "Item not found", 404);
    if (!await canAccessStation(req, item.stationId)) return err(res, "Access denied", 403);
    ok(res, item);
  } catch (e) { err(res, e.message, 500); }
};

exports.createItem = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return err(res, "Station context required", 400);
    const { category = "general", name, sku, barcode, unit = "units", description,
      currentQty = 0, reorderLevel = 0, reorderQty = 0,
      costPrice = 0, sellingPrice = 0, supplierId, location, expiryDate, imageUrl } = req.body;
    if (!name) return err(res, "Item name required");

    const data = await prisma.inventoryItem.create({
      data: {
        stationId, accountId: req.user.accountId ?? null,
        category, name, sku, barcode, unit, description,
        currentQty: +currentQty, reorderLevel: +reorderLevel, reorderQty: +reorderQty,
        costPrice: +costPrice, sellingPrice: +sellingPrice,
        supplierId: supplierId || null, location, imageUrl,
        expiryDate: expiryDate ? new Date(expiryDate) : null,
      },
    });
    ok(res, data, 201);
  } catch (e) {
    if (e.code === "P2002") return err(res, "An item with this name already exists at this station", 409);
    err(res, e.message, 500);
  }
};

exports.updateItem = async (req, res) => {
  try {
    const existingItem = await prisma.inventoryItem.findUnique({ where: { id: req.params.id } });
    if (!existingItem) return err(res, "Item not found", 404);
    if (!await canAccessStation(req, existingItem.stationId)) return err(res, "Access denied", 403);
    const { category, name, sku, barcode, unit, description,
      currentQty, reorderLevel, reorderQty, costPrice, sellingPrice,
      supplierId, location, expiryDate, status, imageUrl } = req.body;

    const data = await prisma.inventoryItem.update({
      where: { id: req.params.id },
      data: {
        category, name, sku, barcode, unit, description, status, location, imageUrl,
        currentQty:   currentQty   !== undefined ? +currentQty   : undefined,
        reorderLevel: reorderLevel !== undefined ? +reorderLevel : undefined,
        reorderQty:   reorderQty   !== undefined ? +reorderQty   : undefined,
        costPrice:    costPrice    !== undefined ? +costPrice    : undefined,
        sellingPrice: sellingPrice !== undefined ? +sellingPrice : undefined,
        supplierId:   supplierId !== undefined ? (supplierId || null) : undefined,
        expiryDate:   expiryDate !== undefined ? (expiryDate ? new Date(expiryDate) : null) : undefined,
      },
    });
    await inventorySync.pushToSource(data);
    ok(res, data);
  } catch (e) { err(res, e.message, 500); }
};

async function deleteItemCore(id) {
  await prisma.inventoryItem.delete({ where: { id } });
  return { id };
}
exports.deleteItemCore = deleteItemCore;

// Adjust stock (manual adjustment or issue)
exports.adjustStock = async (req, res) => {
  try {
    const { type = "adjustment", qty, notes, reference } = req.body;
    const item = await prisma.inventoryItem.findUnique({ where: { id: req.params.id } });
    if (!item) return err(res, "Item not found", 404);
    if (!await canAccessStation(req, item.stationId)) return err(res, "Access denied", 403);

    const delta   = type === "issue" || type === "transfer_out" ? -Math.abs(+qty) : +Math.abs(+qty);
    const newQty  = Math.max(0, item.currentQty + delta);

    const [updated] = await prisma.$transaction([
      prisma.inventoryItem.update({ where: { id: item.id }, data: { currentQty: newQty } }),
      prisma.stockMovement.create({
        data: {
          stationId: item.stationId, accountId: item.accountId ?? null,
          itemId: item.id, itemName: item.name,
          movementType: type, qty: +qty,
          balanceBefore: item.currentQty, balanceAfter: newQty,
          reference: reference || null, notes: notes || null,
          createdBy: req.user.sub,
        },
      }),
    ]);
    await inventorySync.pushToSource(updated);
    ok(res, updated);
  } catch (e) { err(res, e.message, 500); }
};

// ── Stock Movements ───────────────────────────────────────────────────────────

exports.listMovements = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    const accountId = req.user.accountId ?? null;
    const { itemId, type, from, to, page = "1", limit = "50" } = req.query;
    const pageNum  = Math.max(1, +page || 1);
    const limitNum = Math.min(200, Math.max(1, +limit || 50));

    const where = {};
    if (itemId) where.itemId = itemId;
    if (type)   where.movementType = type;
    if (accountId) where.accountId = accountId;
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to)   where.createdAt.lte = new Date(to + "T23:59:59.999Z");
    }
    if (stationId) {
      where.stationId = stationId;
    } else if (accountId) {
      const ids = await getAccountStationIds(accountId);
      if (ids) where.stationId = { in: ids };
    }

    const [movements, total] = await prisma.$transaction([
      prisma.stockMovement.findMany({ where, orderBy: { createdAt: "desc" }, skip: (pageNum - 1) * limitNum, take: limitNum }),
      prisma.stockMovement.count({ where }),
    ]);

    ok(res, movements, 200, { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) });
  } catch (e) { err(res, e.message, 500); }
};

// ── Purchase Orders ───────────────────────────────────────────────────────────

exports.listPOs = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    const accountId = req.user.accountId ?? null;
    const { status, paymentStatus, from, to, page = "1", limit = "25" } = req.query;
    const pageNum  = Math.max(1, +page || 1);
    const limitNum = Math.min(100, Math.max(1, +limit || 25));

    const where = {};
    if (status)        where.status        = status;
    if (paymentStatus) where.paymentStatus = paymentStatus;
    if (accountId)     where.accountId     = accountId;
    if (from || to) {
      where.orderDate = {};
      if (from) where.orderDate.gte = new Date(from);
      if (to)   where.orderDate.lte = new Date(to + "T23:59:59.999Z");
    }
    if (stationId) {
      where.stationId = stationId;
    } else if (accountId) {
      const ids = await getAccountStationIds(accountId);
      if (ids) where.stationId = { in: ids };
    }

    const [orders, total] = await prisma.$transaction([
      prisma.purchaseOrder.findMany({
        where,
        include: { supplier: { select: { id: true, name: true } }, items: true },
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.purchaseOrder.count({ where }),
    ]);

    ok(res, orders, 200, { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) });
  } catch (e) { err(res, e.message, 500); }
};

exports.getPO = async (req, res) => {
  try {
    const po = await prisma.purchaseOrder.findUnique({
      where: { id: req.params.id },
      include: { supplier: true, items: true, receipts: { include: { items: true } } },
    });
    if (!po) return err(res, "Purchase order not found", 404);
    if (!await canAccessStation(req, po.stationId)) return err(res, "Access denied", 403);
    ok(res, po);
  } catch (e) { err(res, e.message, 500); }
};

exports.createPO = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return err(res, "Station context required", 400);

    const { supplierId, supplierName, expectedDate, notes, items = [] } = req.body;
    if (!items.length) return err(res, "At least one item is required");

    const subtotal    = items.reduce((s, i) => s + (+i.orderedQty * +i.unitCost), 0);
    const taxAmount   = 0;
    const totalAmount = subtotal + taxAmount;

    const po = await prisma.purchaseOrder.create({
      data: {
        stationId, accountId: req.user.accountId ?? null,
        poNumber: poNo(),
        supplierId: supplierId || null,
        supplierName: supplierName || null,
        expectedDate: expectedDate ? new Date(expectedDate) : null,
        notes: notes || null,
        subtotal, taxAmount, totalAmount,
        createdBy: req.user.sub,
        items: {
          create: items.map(i => ({
            itemId:      i.itemId || null,
            itemName:    i.itemName,
            category:    i.category || "general",
            unit:        i.unit || "units",
            orderedQty:  +i.orderedQty,
            unitCost:    +i.unitCost,
            totalCost:   +i.orderedQty * +i.unitCost,
          })),
        },
      },
      include: { items: true, supplier: { select: { id: true, name: true } } },
    });

    ok(res, po, 201);
  } catch (e) { err(res, e.message, 500); }
};

exports.updatePO = async (req, res) => {
  try {
    const existingPO = await prisma.purchaseOrder.findUnique({ where: { id: req.params.id } });
    if (!existingPO) return err(res, "Purchase order not found", 404);
    if (!await canAccessStation(req, existingPO.stationId)) return err(res, "Access denied", 403);
    const { status, paymentStatus, paidAmount, supplierName, expectedDate, notes } = req.body;
    const data = await prisma.purchaseOrder.update({
      where: { id: req.params.id },
      data: {
        status, paymentStatus, supplierName, notes,
        paidAmount:   paidAmount   !== undefined ? +paidAmount   : undefined,
        expectedDate: expectedDate !== undefined ? (expectedDate ? new Date(expectedDate) : null) : undefined,
      },
      include: { items: true, supplier: { select: { id: true, name: true } } },
    });
    ok(res, data);
  } catch (e) { err(res, e.message, 500); }
};

// ── Goods Receipts ────────────────────────────────────────────────────────────

exports.listGRNs = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    const accountId = req.user.accountId ?? null;
    const { status, from, to, page = "1", limit = "25" } = req.query;
    const pageNum  = Math.max(1, +page || 1);
    const limitNum = Math.min(100, Math.max(1, +limit || 25));

    const where = {};
    if (status)    where.status    = status;
    if (accountId) where.accountId = accountId;
    if (from || to) {
      where.receiptDate = {};
      if (from) where.receiptDate.gte = new Date(from);
      if (to)   where.receiptDate.lte = new Date(to + "T23:59:59.999Z");
    }
    if (stationId) {
      where.stationId = stationId;
    } else if (accountId) {
      const ids = await getAccountStationIds(accountId);
      if (ids) where.stationId = { in: ids };
    }

    const [grns, total] = await prisma.$transaction([
      prisma.goodsReceipt.findMany({
        where,
        include: { items: true, po: { select: { id: true, poNumber: true } } },
        orderBy: { createdAt: "desc" },
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
      }),
      prisma.goodsReceipt.count({ where }),
    ]);

    ok(res, grns, 200, { page: pageNum, limit: limitNum, total, pages: Math.ceil(total / limitNum) });
  } catch (e) { err(res, e.message, 500); }
};

exports.createGRN = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return err(res, "Station context required", 400);

    const { poId, supplierName, receiptDate, notes, receivedBy, items = [] } = req.body;
    if (!items.length) return err(res, "At least one item is required");

    const totalAmount = items.reduce((s, i) => s + (+i.receivedQty * +i.unitCost), 0);

    const grn = await prisma.goodsReceipt.create({
      data: {
        stationId, accountId: req.user.accountId ?? null,
        grnNumber: grnNo(),
        poId: poId || null,
        supplierName: supplierName || null,
        receiptDate: receiptDate ? new Date(receiptDate) : new Date(),
        notes: notes || null,
        receivedBy: receivedBy || null,
        totalAmount,
        subtotal: totalAmount,
        items: {
          create: items.map(i => ({
            itemId:      i.itemId || null,
            itemName:    i.itemName,
            category:    i.category || "general",
            unit:        i.unit || "units",
            expectedQty: +(i.expectedQty || 0),
            receivedQty: +i.receivedQty,
            unitCost:    +(i.unitCost || 0),
            totalCost:   +i.receivedQty * +(i.unitCost || 0),
            notes:       i.notes || null,
          })),
        },
      },
      include: { items: true, po: { select: { id: true, poNumber: true } } },
    });

    ok(res, grn, 201);
  } catch (e) { err(res, e.message, 500); }
};

// Post GRN — update inventory stock levels and record movements
exports.postGRN = async (req, res) => {
  try {
    const grn = await prisma.goodsReceipt.findUnique({
      where: { id: req.params.id },
      include: { items: true },
    });
    if (!grn) return err(res, "GRN not found", 404);
    if (!await canAccessStation(req, grn.stationId)) return err(res, "Access denied", 403);
    if (grn.status === "posted") return err(res, "GRN already posted", 409);

    const touchedItemIds = [];
    await prisma.$transaction(async (tx) => {
      // Update or create inventory items and log movements
      for (const item of grn.items) {
        if (item.itemId) {
          const inv = await tx.inventoryItem.findUnique({ where: { id: item.itemId } });
          if (inv) {
            const newQty = inv.currentQty + item.receivedQty;
            await tx.inventoryItem.update({ where: { id: inv.id }, data: { currentQty: newQty } });
            touchedItemIds.push(inv.id);
            await tx.stockMovement.create({
              data: {
                stationId: grn.stationId, accountId: grn.accountId ?? null,
                itemId: inv.id, itemName: inv.name,
                movementType: "receipt", qty: item.receivedQty,
                balanceBefore: inv.currentQty, balanceAfter: newQty,
                reference: grn.grnNumber, notes: `GRN posted`,
                createdBy: req.user.sub,
              },
            });
          }
        }
      }

      // Mark GRN as posted
      await tx.goodsReceipt.update({
        where: { id: grn.id },
        data: { status: "posted", postedAt: new Date(), verifiedBy: req.user.sub },
      });

      // Update linked PO received quantities
      if (grn.poId) {
        const po = await tx.purchaseOrder.findUnique({
          where: { id: grn.poId },
          include: { items: true },
        });
        if (po) {
          const poItems = po.items;
          for (const grnItem of grn.items) {
            const poItem = poItems.find(p =>
              p.itemId === grnItem.itemId ||
              p.itemName.toLowerCase() === grnItem.itemName.toLowerCase()
            );
            if (poItem) {
              await tx.purchaseOrderItem.update({
                where: { id: poItem.id },
                data: { receivedQty: poItem.receivedQty + grnItem.receivedQty },
              });
            }
          }
          // Update PO status
          const allReceived = poItems.every(p => p.receivedQty >= p.orderedQty);
          await tx.purchaseOrder.update({
            where: { id: po.id },
            data: { status: allReceived ? "received" : "partial", receivedDate: new Date() },
          });
        }
      }
    });

    for (const itemId of touchedItemIds) {
      const inv = await prisma.inventoryItem.findUnique({ where: { id: itemId } });
      if (inv) await inventorySync.pushToSource(inv);
    }

    const updated = await prisma.goodsReceipt.findUnique({
      where: { id: grn.id },
      include: { items: true, po: { select: { id: true, poNumber: true } } },
    });
    ok(res, updated);
  } catch (e) { err(res, e.message, 500); }
};

// ── Dashboard summary ─────────────────────────────────────────────────────────

exports.getDashboard = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    const accountId = req.user.accountId ?? null;

    const stationFilter = {};
    if (accountId) stationFilter.accountId = accountId;
    if (stationId) {
      stationFilter.stationId = stationId;
    } else if (accountId) {
      const ids = await getAccountStationIds(accountId);
      if (ids) stationFilter.stationId = { in: ids };
    }

    const [totalItems, lowStockItems, pendingPOs, pendingGRNs, recentMovements] = await prisma.$transaction([
      prisma.inventoryItem.count({ where: { ...stationFilter, status: "active" } }),
      prisma.inventoryItem.findMany({
        where: { ...stationFilter, status: "active" },
        select: { id: true, name: true, category: true, currentQty: true, reorderLevel: true, unit: true },
      }),
      prisma.purchaseOrder.count({ where: { ...stationFilter, status: { in: ["draft", "sent"] } } }),
      prisma.goodsReceipt.count({ where: { ...stationFilter, status: { in: ["pending", "verified"] } } }),
      prisma.stockMovement.findMany({
        where: stationFilter,
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
    ]);

    const lowStock = lowStockItems.filter(i => i.currentQty <= i.reorderLevel);
    const outOfStock = lowStockItems.filter(i => i.currentQty <= 0);

    ok(res, {
      totalItems, lowStockCount: lowStock.length, outOfStockCount: outOfStock.length,
      pendingPOs, pendingGRNs,
      lowStockItems: lowStock,
      recentMovements,
    });
  } catch (e) { err(res, e.message, 500); }
};
