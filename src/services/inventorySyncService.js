"use strict";
/**
 * Keeps the central InventoryItem registry (inventoryController.js) in sync
 * with module-owned stock records: BizProduct, AutoPart, FuelTank.
 *
 *   - Module mutates its own row (create/update/adjust) -> syncFromSource()
 *     upserts the linked InventoryItem so the central view reflects it.
 *   - Central inventory is mutated directly (adjust/GRN post) -> pushToSource()
 *     writes the new quantity back down to the owning module's row.
 *
 * Mirrors notificationService.notify()'s convention: sync failures are
 * logged, never thrown, so a hiccup here can never block the primary action
 * (recording a sale, creating a product, etc).
 */
const prisma = require("../config/prisma");

async function syncFromSource({ sourceModule, sourceId, stationId, accountId, name, category, unit, currentQty, reorderLevel, costPrice, sellingPrice, status }) {
  try {
    // Callers that don't already have accountId in scope (e.g. bizController,
    // which scopes by businessId/stationId only) can omit it — resolved here
    // via the station. Important: leaving it null would hide the item from
    // any non-SuperAdmin listing (inventoryController filters `where.accountId`
    // whenever the requesting user has one).
    if (accountId === undefined) {
      const station = await prisma.station.findUnique({ where: { id: stationId }, select: { accountId: true } });
      accountId = station?.accountId ?? null;
    }

    const existing = await prisma.inventoryItem.findUnique({
      where: { sourceModule_sourceId: { sourceModule, sourceId } },
    });

    const data = {
      stationId, accountId: accountId ?? null, name,
      category: category || "general", unit: unit || "units",
      currentQty: currentQty ?? 0, reorderLevel: reorderLevel ?? 0,
      costPrice: costPrice ?? 0, sellingPrice: sellingPrice ?? 0,
      status: status || "active",
    };

    const item = await prisma.inventoryItem.upsert({
      where: { sourceModule_sourceId: { sourceModule, sourceId } },
      create: { ...data, sourceModule, sourceId },
      update: data,
    });

    if (existing && existing.currentQty !== item.currentQty) {
      await prisma.stockMovement.create({
        data: {
          stationId, accountId: accountId ?? null, itemId: item.id, itemName: item.name,
          movementType: "adjustment", qty: item.currentQty - existing.currentQty,
          balanceBefore: existing.currentQty, balanceAfter: item.currentQty,
          reference: `${sourceModule}:${sourceId}`, notes: `Synced from ${sourceModule} module`,
        },
      });
    }
    return item;
  } catch (e) {
    console.warn(`[inventorySync] syncFromSource failed for ${sourceModule}:${sourceId} — ${e.message}`);
    return null;
  }
}

async function deleteSource(sourceModule, sourceId) {
  try {
    await prisma.inventoryItem.deleteMany({ where: { sourceModule, sourceId } });
  } catch (e) {
    console.warn(`[inventorySync] deleteSource failed for ${sourceModule}:${sourceId} — ${e.message}`);
  }
}

async function pushToSource(item) {
  if (!item?.sourceModule || !item?.sourceId) return;
  try {
    if (item.sourceModule === "business") {
      const product = await prisma.bizProduct.findUnique({ where: { id: item.sourceId } });
      if (!product) return;
      const before = product.stockQty;
      if (before === item.currentQty) return;
      await prisma.$transaction([
        prisma.bizProduct.update({ where: { id: item.sourceId }, data: { stockQty: item.currentQty } }),
        prisma.bizStockMovement.create({
          data: {
            businessId: product.businessId, productId: product.id, productName: product.name,
            type: "adjustment", qty: item.currentQty - before, before, after: item.currentQty,
            reference: "central-inventory", notes: "Adjusted via Central Inventory",
            date: new Date().toISOString().split("T")[0],
          },
        }),
      ]);
    } else if (item.sourceModule === "auto") {
      await prisma.autoPart.update({ where: { id: item.sourceId }, data: { stockQty: item.currentQty } });
    } else if (item.sourceModule === "fuel") {
      await prisma.fuelTank.update({ where: { id: item.sourceId }, data: { currentLevel: item.currentQty } });
    }
  } catch (e) {
    console.warn(`[inventorySync] pushToSource failed for ${item.sourceModule}:${item.sourceId} — ${e.message}`);
  }
}

module.exports = { syncFromSource, deleteSource, pushToSource };
