const prisma = require("../config/prisma");
const permissionService = require("../services/permissionService");
const { canAccessStation } = require("../middleware/station");
const financeSync = require("../services/financeSyncService");
const inventorySync = require("../services/inventorySyncService");
const { sendInvoiceEmail } = require("../services/emailService");
const { buildInvoiceHtml } = require("../utils/invoiceHtml");
const { getBrandingForStation, wrapPrintHtml } = require("../utils/printDoc");
const { htmlToPdfBuffer } = require("../services/pdfService");
const { qrDataUrl } = require("../utils/qrCode");
const { getModulePaymentDetails, invoiceFooterHtml } = require("../utils/paymentDetails");
const { buildSaleReceiptHtml } = require("../utils/saleReceiptHtml");

// ── Helpers ───────────────────────────────────────────────────────────────────

async function resolveStation(req) {
  const hasSV = await permissionService.hasPermission(req.user.sub, "global", "stations.view");
  if (hasSV) {
    const h = req.headers["x-station-id"];
    if (!h || h === "global") return null;
    if (req.user.accountId) {
      const st = await prisma.station.findFirst({ where: { id: h, accountId: req.user.accountId }, select: { id: true } });
      return st?.id ?? null;
    }
    return h;
  }
  const user = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { homeLocation: true } });
  return user?.homeLocation ?? null;
}

const toISO = (d) => d ? new Date(d + "T00:00:00.000Z") : null;
const receiptNo = () => `L-${Date.now().toString(36).toUpperCase()}`;
const orderNo = () => `LO-${Date.now().toString(36).toUpperCase()}`;
const invoiceNo = () => `LINV-${Date.now().toString(36).toUpperCase()}`;
const batchNo = () => `B-${Date.now().toString(36).toUpperCase()}`;

// Central inventory sees LPG stock as one computed row per (station, size) —
// "available cylinder count for 13kg at Main Branch" — not one row per
// serialized cylinder, since a single physical cylinder isn't a "quantity".
// One-way sync only (LPG -> central): pushing an edited quantity back down
// from central inventory would mean guessing which specific cylinders to
// create/retire, which isn't safe to do automatically, so
// inventorySyncService.pushToSource() has no "lpg" case and silently no-ops
// for these items — the next real cylinder mutation here will correct any
// drift on its own.
async function syncCylinderSizeToInventory(stationId, size) {
  if (!stationId || !size) return;
  const cylinders = await prisma.lpgCylinder.findMany({ where: { stationId, size } });
  const available = cylinders.filter(c => c.status === "available");
  const priced = available.length ? available : cylinders;
  const avg = (key) => priced.length ? priced.reduce((s, c) => s + (c[key] || 0), 0) / priced.length : 0;

  await inventorySync.syncFromSource({
    sourceModule: "lpg",
    sourceId: `${stationId}:${size}`,
    stationId,
    name: `LPG Cylinder ${size}`,
    category: "LPG",
    unit: "cylinders",
    currentQty: available.length,
    reorderLevel: 5,
    costPrice: avg("buyingPrice"),
    sellingPrice: avg("sellingPrice"),
    status: "active",
  });
}

// ── Cylinders ─────────────────────────────────────────────────────────────────

exports.listCylinders = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { condition, status, size } = req.query;
    const where = { stationId, ...(condition && { condition }), ...(status && { status }), ...(size && { size }) };
    const data = await prisma.lpgCylinder.findMany({ where, orderBy: { createdAt: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createCylinder = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { serialNo, size, weight = 0, condition = "full", status = "available",
      buyingPrice = 0, markedPrice = 0, sellingPrice = 0, supplier, lastRefillDate, location } = req.body;
    if (!serialNo) return res.status(400).json({ success: false, message: "Serial number required" });
    const exists = await prisma.lpgCylinder.findFirst({ where: { serialNo, stationId } });
    if (exists) return res.status(409).json({ success: false, message: "Serial number already exists" });
    const data = await prisma.lpgCylinder.create({
      data: { stationId, serialNo, size, weight: +weight, condition, status,
        buyingPrice: +buyingPrice, markedPrice: +markedPrice, sellingPrice: +sellingPrice,
        supplier, lastRefillDate: toISO(lastRefillDate), location }
    });
    await syncCylinderSizeToInventory(stationId, size);
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateCylinder = async (req, res) => {
  try {
    const { id } = req.params;
    const { serialNo, size, weight, condition, status, buyingPrice, markedPrice, sellingPrice, supplier, lastRefillDate, location } = req.body;
    const existing = await prisma.lpgCylinder.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ success: false, message: "Cylinder not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const data = await prisma.lpgCylinder.update({
      where: { id },
      data: { serialNo, size, ...(weight != null && { weight: +weight }), condition, status,
        ...(buyingPrice != null && { buyingPrice: +buyingPrice }),
        ...(markedPrice != null && { markedPrice: +markedPrice }),
        ...(sellingPrice != null && { sellingPrice: +sellingPrice }),
        supplier, ...(lastRefillDate !== undefined && { lastRefillDate: toISO(lastRefillDate) }), location }
    });
    await syncCylinderSizeToInventory(data.stationId, data.size);
    if (existing && existing.size !== data.size) await syncCylinderSizeToInventory(existing.stationId, existing.size);
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteCylinderCore(id) {
  const cylinder = await prisma.lpgCylinder.findUnique({ where: { id } });
  await prisma.lpgCylinder.delete({ where: { id } });
  if (cylinder) await syncCylinderSizeToInventory(cylinder.stationId, cylinder.size);
  return { id };
}
exports.deleteCylinderCore = deleteCylinderCore;

// ── Sales ─────────────────────────────────────────────────────────────────────

exports.listSales = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, cylinderSize, paymentStatus, exchangeType } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(cylinderSize && { cylinderSize }),
      ...(paymentStatus && { paymentStatus }),
      ...(exchangeType && { exchangeType }),
    };
    const data = await prisma.lpgSale.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createSale = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, customer, cylinderSize, quantity = 1, unitPrice, discount = 0,
      paymentMethod = "Cash", paymentStatus = "paid", attendant, exchangeType = "Exchange" } = req.body;
    if (!date || !cylinderSize || unitPrice == null) return res.status(400).json({ success: false, message: "date, cylinderSize, unitPrice required" });
    const qty = +quantity;

    // Validate available cylinder stock before recording sale
    const availableCount = await prisma.lpgCylinder.count({
      where: { stationId, size: cylinderSize, status: "available" },
    });
    if (availableCount < qty) {
      return res.status(422).json({
        success: false,
        message: `Insufficient stock: only ${availableCount} × ${cylinderSize} cylinder(s) available`,
      });
    }

    const price = +unitPrice; const disc = +discount;
    const totalAmount = qty * price - disc;

    // Record sale and mark cylinders as sold in one transaction
    const [data] = await prisma.$transaction(async (tx) => {
      const sale = await tx.lpgSale.create({
        data: { stationId, date: toISO(date), receiptNo: receiptNo(), customer, cylinderSize, quantity: qty,
          unitPrice: price, discount: disc, totalAmount, paymentMethod, paymentStatus, attendant, exchangeType }
      });
      // Deduct stock: mark the first `qty` available cylinders of this size as sold
      const toMark = await tx.lpgCylinder.findMany({
        where: { stationId, size: cylinderSize, status: "available" },
        select: { id: true },
        take: qty,
        orderBy: { createdAt: "asc" },
      });
      await tx.lpgCylinder.updateMany({
        where: { id: { in: toMark.map(c => c.id) } },
        data: { status: "sold" },
      });
      return [sale];
    });

    await syncCylinderSizeToInventory(stationId, cylinderSize);

    if (paymentStatus === "paid") {
      await financeSync.postRevenue({
        stationId, module: "LPG", category: "LPG Sales",
        description: `${cylinderSize} cylinder sale — ${data.receiptNo}`, amount: totalAmount,
        paymentMethod, reference: data.receiptNo,
      });
    }

    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// Core void logic — extracted so it can run as the `execute` step of an
// approved ApprovalRequest (see approvalRegistrations.js).
async function voidSaleCore(saleId) {
  const sale = await prisma.lpgSale.findUnique({ where: { id: saleId } });
  if (!sale) throw Object.assign(new Error("Sale not found"), { status: 404 });
  if (sale.paymentStatus === "voided") throw Object.assign(new Error("Sale is already voided"), { status: 409 });

  await prisma.$transaction(async (tx) => {
    await tx.lpgSale.update({ where: { id: saleId }, data: { paymentStatus: "voided" } });
    // Return cylinders to available stock
    const toRestore = await tx.lpgCylinder.findMany({
      where: { stationId: sale.stationId, size: sale.cylinderSize, status: "sold" },
      select: { id: true },
      take: sale.quantity,
      orderBy: { updatedAt: "desc" },
    });
    await tx.lpgCylinder.updateMany({
      where: { id: { in: toRestore.map(c => c.id) } },
      data: { status: "available" },
    });
  });
  await syncCylinderSizeToInventory(sale.stationId, sale.cylinderSize);
  await financeSync.reverseRevenue({ module: "LPG", reference: sale.receiptNo });
  return prisma.lpgSale.findUnique({ where: { id: saleId } });
}
exports.voidSaleCore = voidSaleCore;

exports.downloadSaleReceiptPdf = async (req, res) => {
  try {
    const sale = await prisma.lpgSale.findUnique({ where: { id: req.params.id } });
    if (!sale) return res.status(404).json({ success: false, message: "Sale not found" });
    if (!await canAccessStation(req, sale.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const branding = await getBrandingForStation(sale.stationId);
    const bodyHtml = buildSaleReceiptHtml({
      receiptNo: sale.receiptNo,
      date: sale.date,
      details: [
        { label: "Cylinder Size", value: sale.cylinderSize },
        { label: "Quantity", value: sale.quantity },
        { label: "Unit Price", value: `KES ${sale.unitPrice.toLocaleString()}` },
        { label: "Exchange Type", value: sale.exchangeType },
        { label: "Attendant", value: sale.attendant },
        { label: "Customer", value: sale.customer },
      ],
      amountRows: [
        ...(sale.discount > 0 ? [{ label: "Discount", value: sale.discount, negative: true }] : []),
        { label: "TOTAL", value: sale.totalAmount, emphasis: true },
      ],
      paymentMethod: sale.paymentMethod,
      paymentStatus: sale.paymentStatus,
    });
    const html = wrapPrintHtml({
      docTitle: "SALE RECEIPT", docRef: sale.receiptNo,
      docDate: new Date(sale.date).toLocaleDateString("en-GB"),
      branding, bodyHtml,
    });
    const pdf = await htmlToPdfBuffer(html);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="receipt-${sale.receiptNo}.pdf"`);
    res.send(pdf);
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Refills ───────────────────────────────────────────────────────────────────

exports.listRefills = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, cylinderSize, status } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(cylinderSize && { cylinderSize }),
      ...(status && { status }),
    };
    const data = await prisma.lpgRefill.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createRefill = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, cylinderSize, quantity, costPerUnit, supplier, receivedBy, status = "pending", notes } = req.body;
    if (!date || !cylinderSize || !supplier) return res.status(400).json({ success: false, message: "date, cylinderSize, supplier required" });
    const qty = +quantity || 0; const cpu = +costPerUnit || 0;
    const data = await prisma.lpgRefill.create({
      data: { stationId, date: toISO(date), batchNo: batchNo(), cylinderSize, quantity: qty,
        costPerUnit: cpu, totalCost: qty * cpu, supplier, receivedBy, status, notes }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateRefill = async (req, res) => {
  try {
    const existing = await prisma.lpgRefill.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Refill not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, cylinderSize, quantity, costPerUnit, supplier, receivedBy, status, notes } = req.body;
    const qty = quantity != null ? +quantity : undefined; const cpu = costPerUnit != null ? +costPerUnit : undefined;
    const data = await prisma.lpgRefill.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), cylinderSize, ...(qty != null && { quantity: qty }),
        ...(cpu != null && { costPerUnit: cpu, totalCost: (qty || 0) * cpu }), supplier, receivedBy, status, notes }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Suppliers ─────────────────────────────────────────────────────────────────

exports.listSuppliers = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status } = req.query;
    const data = await prisma.lpgSupplier.findMany({
      where: { stationId, ...(status && { status }) },
      orderBy: { name: "asc" }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createSupplier = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { name, contactPerson, phone, email, address, cylinderTypes, paymentTerms = "Net 30", rating = 0, status = "active" } = req.body;
    if (!name) return res.status(400).json({ success: false, message: "Name required" });
    const exists = await prisma.lpgSupplier.findFirst({ where: { name, stationId } });
    if (exists) return res.status(409).json({ success: false, message: "Supplier already exists" });
    const data = await prisma.lpgSupplier.create({
      data: { stationId, name, contactPerson, phone, email, address, cylinderTypes, paymentTerms, rating: +rating, status }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateSupplier = async (req, res) => {
  try {
    const existing = await prisma.lpgSupplier.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Supplier not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { name, contactPerson, phone, email, address, cylinderTypes, paymentTerms, rating, status, totalOrders, lastOrderDate } = req.body;
    const data = await prisma.lpgSupplier.update({
      where: { id: req.params.id },
      data: { name, contactPerson, phone, email, address, cylinderTypes, paymentTerms,
        ...(rating != null && { rating: +rating }), status,
        ...(totalOrders != null && { totalOrders: +totalOrders }),
        ...(lastOrderDate !== undefined && { lastOrderDate: toISO(lastOrderDate) }) }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteSupplierCore(id) {
  await prisma.lpgSupplier.delete({ where: { id } });
  return { id };
}
exports.deleteSupplierCore = deleteSupplierCore;

// ── Orders ────────────────────────────────────────────────────────────────────

exports.listOrders = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, orderStatus, paymentStatus, cylinderSize } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(orderStatus && { orderStatus }),
      ...(paymentStatus && { paymentStatus }),
      ...(cylinderSize && { cylinderSize }),
    };
    const data = await prisma.lpgOrder.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createOrder = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, client, clientPhone, cylinderSize, quantity = 1, unitPrice, paymentMethod = "Cash",
      paymentStatus = "pending", orderStatus = "pending", processedBy, deliveredBy, deliveryAddress, deliveryDate, notes } = req.body;
    if (!date || !client || unitPrice == null) return res.status(400).json({ success: false, message: "date, client, unitPrice required" });
    const qty = +quantity; const price = +unitPrice;
    const data = await prisma.lpgOrder.create({
      data: { stationId, orderNo: orderNo(), date: toISO(date), client, clientPhone, cylinderSize, quantity: qty,
        unitPrice: price, totalAmount: qty * price, orderStatus, paymentStatus, paymentMethod,
        processedBy, deliveredBy, deliveryAddress, ...(deliveryDate && { deliveryDate: toISO(deliveryDate) }), notes }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// An order becomes a sale at the moment it's marked "delivered" — that's when
// cylinders actually leave the station, so it's the point stock availability
// is enforced (mirroring createSale's own check) and revenue is recognized.
exports.updateOrder = async (req, res) => {
  try {
    const existing = await prisma.lpgOrder.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Order not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, client, clientPhone, cylinderSize, quantity, unitPrice, orderStatus, paymentStatus, paymentMethod,
      processedBy, deliveredBy, deliveryAddress, deliveryDate, notes } = req.body;
    const qty = quantity != null ? +quantity : undefined; const price = unitPrice != null ? +unitPrice : undefined;

    const becomingDelivered = orderStatus === "delivered" && existing.orderStatus !== "delivered" && !existing.saleId;
    if (becomingDelivered) {
      const finalSize = cylinderSize ?? existing.cylinderSize;
      const finalQty = qty ?? existing.quantity;
      const availableCount = await prisma.lpgCylinder.count({ where: { stationId: existing.stationId, size: finalSize, status: "available" } });
      if (availableCount < finalQty) {
        return res.status(422).json({
          success: false,
          message: `Cannot mark as delivered: only ${availableCount} × ${finalSize} cylinder(s) available, ${finalQty} ordered.`,
        });
      }
    }

    const data = await prisma.$transaction(async (tx) => {
      const updated = await tx.lpgOrder.update({
        where: { id: req.params.id },
        data: { ...(date && { date: toISO(date) }), client, clientPhone, cylinderSize,
          ...(qty != null && { quantity: qty }), ...(price != null && { unitPrice: price }),
          ...(qty != null && price != null && { totalAmount: qty * price }),
          orderStatus, paymentStatus, paymentMethod, processedBy, deliveredBy, deliveryAddress,
          ...(deliveryDate !== undefined && { deliveryDate: deliveryDate ? toISO(deliveryDate) : null }), notes }
      });
      if (!becomingDelivered) return updated;

      const sale = await tx.lpgSale.create({
        data: {
          stationId: updated.stationId, date: updated.date, receiptNo: receiptNo(),
          customer: updated.client, cylinderSize: updated.cylinderSize, quantity: updated.quantity,
          unitPrice: updated.unitPrice, discount: 0, totalAmount: updated.totalAmount,
          paymentMethod: updated.paymentMethod, paymentStatus: updated.paymentStatus,
          attendant: updated.deliveredBy || updated.processedBy || null, exchangeType: "Exchange",
        },
      });
      const toMark = await tx.lpgCylinder.findMany({
        where: { stationId: updated.stationId, size: updated.cylinderSize, status: "available" },
        select: { id: true }, take: updated.quantity, orderBy: { createdAt: "asc" },
      });
      await tx.lpgCylinder.updateMany({ where: { id: { in: toMark.map(c => c.id) } }, data: { status: "sold" } });

      return tx.lpgOrder.update({ where: { id: updated.id }, data: { saleId: sale.id } });
    });

    if (becomingDelivered) {
      await syncCylinderSizeToInventory(data.stationId, data.cylinderSize);
      if (data.paymentStatus === "paid") {
        const sale = await prisma.lpgSale.findUnique({ where: { id: data.saleId } });
        await financeSync.postRevenue({
          stationId: data.stationId, module: "LPG", category: "LPG Sales",
          description: `LPG order delivered — ${data.orderNo}`, amount: sale.totalAmount,
          paymentMethod: sale.paymentMethod, reference: sale.receiptNo,
        });
      }
    }

    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteOrderCore(id) {
  await prisma.lpgOrder.delete({ where: { id } });
  return { id };
}
exports.deleteOrderCore = deleteOrderCore;

// ── Invoices ──────────────────────────────────────────────────────────────────

exports.listInvoices = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { paymentStatus, type, from, to } = req.query;
    const data = await prisma.lpgInvoice.findMany({
      where: {
        stationId, ...(paymentStatus && { paymentStatus }), ...(type && { type }),
        ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      },
      orderBy: { date: "desc" }
    });
    res.json({ success: true, data: data.map(i => ({ ...i, items: JSON.parse(i.items || "[]") })) });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createInvoice = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, dueDate, client, clientPhone, clientAddress, items = [], vatRate = 16,
      discount = 0, paymentStatus = "pending", paymentMethod = "Invoice", paidDate, type = "invoice" } = req.body;
    if (!date || !client) return res.status(400).json({ success: false, message: "date and client required" });
    const subtotal = items.reduce((s, i) => s + (i.qty * i.unitPrice - (i.discount || 0)), 0);
    const vatAmount = Math.round(subtotal * vatRate / 100);
    const totalAmount = subtotal + vatAmount - +discount;
    const data = await prisma.lpgInvoice.create({
      data: { stationId, invoiceNo: invoiceNo(), date: toISO(date), ...(dueDate && { dueDate: toISO(dueDate) }),
        client, clientPhone, clientAddress, items: JSON.stringify(items), subtotal, vatRate: +vatRate, vatAmount,
        discount: +discount, totalAmount, paymentStatus, paymentMethod, ...(paidDate && { paidDate: toISO(paidDate) }), type }
    });
    res.status(201).json({ success: true, data: { ...data, items } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateInvoice = async (req, res) => {
  try {
    const existing = await prisma.lpgInvoice.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Invoice not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, dueDate, client, clientPhone, clientAddress, items, vatRate, discount, paymentStatus, paymentMethod, paidDate, type } = req.body;
    const updData = {
      ...(date && { date: toISO(date) }),
      ...(dueDate !== undefined && { dueDate: dueDate ? toISO(dueDate) : null }),
      client, clientPhone, clientAddress, type, paymentStatus, paymentMethod,
      ...(paidDate !== undefined && { paidDate: paidDate ? toISO(paidDate) : null }),
    };
    if (items) {
      const sub = items.reduce((s, i) => s + (i.qty * i.unitPrice - (i.discount || 0)), 0);
      const vr = vatRate != null ? +vatRate : 16;
      const va = Math.round(sub * vr / 100);
      const disc = discount != null ? +discount : 0;
      Object.assign(updData, { items: JSON.stringify(items), subtotal: sub, vatRate: vr, vatAmount: va, discount: disc, totalAmount: sub + va - disc });
    }
    const data = await prisma.lpgInvoice.update({ where: { id: req.params.id }, data: updData });
    res.json({ success: true, data: { ...data, items: JSON.parse(data.items || "[]") } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteInvoiceCore(id) {
  await prisma.lpgInvoice.delete({ where: { id } });
  return { id };
}
exports.deleteInvoiceCore = deleteInvoiceCore;

exports.emailInvoice = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { email, name } = req.body;
    if (!email) return res.status(422).json({ success: false, message: "Recipient email is required" });

    const inv = await prisma.lpgInvoice.findFirst({ where: { id: req.params.id, stationId } });
    if (!inv) return res.status(404).json({ success: false, message: "Invoice not found" });

    const invoiceHtml = buildInvoiceHtml({ ...inv, items: JSON.parse(inv.items || "[]") });
    const result = await sendInvoiceEmail({ to: email, name: name || inv.client, invoiceNo: inv.invoiceNo, invoiceHtml });
    if (!result.sent) return res.status(500).json({ success: false, message: result.reason || "Failed to send email" });
    res.json({ success: true, message: `Invoice emailed to ${email}` });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.downloadInvoicePdf = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const inv = await prisma.lpgInvoice.findFirst({ where: { id: req.params.id, stationId } });
    if (!inv) return res.status(404).json({ success: false, message: "Invoice not found" });

    const bodyHtml = buildInvoiceHtml({ ...inv, items: JSON.parse(inv.items || "[]") });
    const branding = await getBrandingForStation(stationId);
    const [paymentDetails, qr] = await Promise.all([
      getModulePaymentDetails(stationId, "lpg"),
      qrDataUrl(`${branding.name || "ISMS"}\nInvoice: ${inv.invoiceNo}\nDate: ${inv.date}\nTotal: KES ${inv.totalAmount}`),
    ]);
    const html = wrapPrintHtml({
      docTitle: inv.type === "receipt" ? "RECEIPT" : "TAX INVOICE", docRef: inv.invoiceNo,
      docDate: new Date(inv.date).toLocaleDateString("en-GB"),
      branding, bodyHtml,
      footerHtml: invoiceFooterHtml({ paymentDetails, qrDataUrl: qr }),
    });
    const pdf = await htmlToPdfBuffer(html);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${inv.invoiceNo}.pdf"`);
    res.send(pdf);
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Summary ───────────────────────────────────────────────────────────────────

exports.getSummary = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
    const todayEnd   = new Date(); todayEnd.setUTCHours(23, 59, 59, 999);
    const [sales, cylinders] = await Promise.all([
      prisma.lpgSale.findMany({ where: { stationId, date: { gte: todayStart, lte: todayEnd }, paymentStatus: { not: "voided" } } }),
      prisma.lpgCylinder.findMany({ where: { stationId } }),
    ]);
    const todayRevenue = sales.reduce((s, r) => s + r.totalAmount, 0);
    const todayTransactions = sales.length;
    const fullCylinders = cylinders.filter(c => c.condition === "full").length;
    const emptyCylinders = cylinders.filter(c => c.condition === "empty").length;
    const damagedCylinders = cylinders.filter(c => c.condition === "damaged").length;
    res.json({ success: true, data: { todayRevenue, todayTransactions, fullCylinders, emptyCylinders, damagedCylinders, totalCylinders: cylinders.length } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};
