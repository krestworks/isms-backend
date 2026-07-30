const prisma = require("../config/prisma");
const permissionService = require("../services/permissionService");
const { canAccessStation } = require("../middleware/station");
const financeSync = require("../services/financeSyncService");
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
const receiptNo = () => `W-${Date.now().toString(36).toUpperCase()}`;
const orderNo = () => `WO-${Date.now().toString(36).toUpperCase()}`;
const invoiceNo = () => `WINV-${Date.now().toString(36).toUpperCase()}`;

// Single shared source of truth for "how much water is actually left in the
// tank" — every draw against produced stock (retail sale, wholesale order,
// fleet loading) subtracts from the same pool, so a sale can't succeed while
// an order or distribution run has already committed the same litres, and
// vice versa. Cancelled orders and voided sales don't count against stock.
// Orders are demand, not a reservation — they no longer consume available
// stock the moment they're placed (see createOrder/updateOrder). Only actual
// stock leaving the station counts: retail sales, delivered orders (which
// convert into a WaterSale at that point, so they're already captured by
// salesAgg), and distribution truck loads.
async function getAvailableWater(stationId) {
  const [prodAgg, salesAgg, distAgg] = await Promise.all([
    prisma.waterProduction.aggregate({ where: { stationId }, _sum: { netOutput: true } }),
    prisma.waterSale.aggregate({ where: { stationId, paymentStatus: { not: "voided" } }, _sum: { litres: true } }),
    prisma.waterDistribution.aggregate({ where: { stationId }, _sum: { litresLoaded: true } }),
  ]);
  const totalProduced = prodAgg._sum.netOutput ?? 0;
  const totalSold      = salesAgg._sum.litres      ?? 0;
  const totalLoaded    = distAgg._sum.litresLoaded ?? 0;
  return totalProduced - totalSold - totalLoaded;
}

// ── Production ────────────────────────────────────────────────────────────────

exports.listProduction = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, shift, status } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(shift && { shift }),
      ...(status && { status }),
    };
    const data = await prisma.waterProduction.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createProduction = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, shift = "Morning", litresProduced, litresWasted = 0, operator, machineId, status = "active", notes } = req.body;
    if (!date || litresProduced == null) return res.status(400).json({ success: false, message: "date and litresProduced required" });
    const lp = +litresProduced; const lw = +litresWasted;
    const data = await prisma.waterProduction.create({
      data: { stationId, date: toISO(date), shift, litresProduced: lp, litresWasted: lw, netOutput: lp - lw, operator, machineId, status, notes }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateProduction = async (req, res) => {
  try {
    const existing = await prisma.waterProduction.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Production record not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, shift, litresProduced, litresWasted, operator, machineId, status, notes } = req.body;
    const lp = litresProduced != null ? +litresProduced : undefined;
    const lw = litresWasted != null ? +litresWasted : undefined;
    const data = await prisma.waterProduction.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), shift,
        ...(lp != null && { litresProduced: lp }), ...(lw != null && { litresWasted: lw }),
        ...(lp != null && lw != null && { netOutput: lp - lw }),
        operator, machineId, status, notes }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteProductionCore(id) {
  await prisma.waterProduction.delete({ where: { id } });
  return { id };
}
exports.deleteProductionCore = deleteProductionCore;

// ── Equipment ─────────────────────────────────────────────────────────────────

exports.listEquipment = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status, type } = req.query;
    const data = await prisma.waterEquipment.findMany({
      where: { stationId, ...(status && { status }), ...(type && { type }) },
      orderBy: { name: "asc" }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createEquipment = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { name, type, serialNo, status = "operational", lastMaintenance, nextMaintenance, location } = req.body;
    if (!name || !type) return res.status(400).json({ success: false, message: "name and type required" });
    const data = await prisma.waterEquipment.create({
      data: { stationId, name, type, serialNo, status,
        ...(lastMaintenance && { lastMaintenance: toISO(lastMaintenance) }),
        ...(nextMaintenance && { nextMaintenance: toISO(nextMaintenance) }), location }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateEquipment = async (req, res) => {
  try {
    const existing = await prisma.waterEquipment.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Equipment not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { name, type, serialNo, status, lastMaintenance, nextMaintenance, location } = req.body;
    const data = await prisma.waterEquipment.update({
      where: { id: req.params.id },
      data: { name, type, serialNo, status,
        ...(lastMaintenance !== undefined && { lastMaintenance: lastMaintenance ? toISO(lastMaintenance) : null }),
        ...(nextMaintenance !== undefined && { nextMaintenance: nextMaintenance ? toISO(nextMaintenance) : null }),
        location }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteEquipmentCore(id) {
  await prisma.waterEquipment.delete({ where: { id } });
  return { id };
}
exports.deleteEquipmentCore = deleteEquipmentCore;

// ── Sales ─────────────────────────────────────────────────────────────────────

exports.listSales = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, paymentStatus, paymentMethod } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(paymentStatus && { paymentStatus }),
      ...(paymentMethod && { paymentMethod }),
    };
    const data = await prisma.waterSale.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createSale = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, customer, litres, pricePerLitre, discount = 0, paymentMethod = "Cash", paymentStatus = "paid", attendant } = req.body;
    if (!date || litres == null || pricePerLitre == null) return res.status(400).json({ success: false, message: "date, litres, pricePerLitre required" });
    const l = +litres; const p = +pricePerLitre; const d = +discount;

    const available = await getAvailableWater(stationId);
    if (available < l) {
      return res.status(422).json({
        success: false,
        message: `Insufficient water stock: ${available.toFixed(0)}L available, ${l}L requested. Log production first.`,
      });
    }

    const data = await prisma.waterSale.create({
      data: { stationId, date: toISO(date), receiptNo: receiptNo(), customer, litres: l, pricePerLitre: p,
        discount: d, totalAmount: l * p - d, paymentMethod, paymentStatus, attendant }
    });

    if (paymentStatus === "paid") {
      await financeSync.postRevenue({
        stationId, module: "Water", category: "Water Sales",
        description: `Water sale — ${data.receiptNo}`, amount: data.totalAmount,
        paymentMethod, reference: data.receiptNo,
      });
    }

    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateSale = async (req, res) => {
  try {
    const existing = await prisma.waterSale.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Sale not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, customer, litres, pricePerLitre, discount, paymentMethod, paymentStatus, attendant } = req.body;
    const l = litres != null ? +litres : undefined; const p = pricePerLitre != null ? +pricePerLitre : undefined; const d = discount != null ? +discount : undefined;
    const data = await prisma.waterSale.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), customer,
        ...(l != null && { litres: l }), ...(p != null && { pricePerLitre: p }),
        ...(d != null && { discount: d }),
        ...(l != null && p != null && d != null && { totalAmount: l * p - d }),
        paymentMethod, paymentStatus, attendant }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// Core void logic — extracted so it can run as the `execute` step of an
// approved ApprovalRequest (see approvalRegistrations.js). Litres return to
// available stock implicitly since voided sales are excluded from the
// stock aggregate in createSale/getSummary.
async function voidSaleCore(saleId) {
  const sale = await prisma.waterSale.findUnique({ where: { id: saleId } });
  if (!sale) throw Object.assign(new Error("Sale not found"), { status: 404 });
  if (sale.paymentStatus === "voided") throw Object.assign(new Error("Sale is already voided"), { status: 409 });
  const updated = await prisma.waterSale.update({ where: { id: saleId }, data: { paymentStatus: "voided" } });
  await financeSync.reverseRevenue({ module: "Water", reference: sale.receiptNo });
  return updated;
}
exports.voidSaleCore = voidSaleCore;

exports.downloadSaleReceiptPdf = async (req, res) => {
  try {
    const sale = await prisma.waterSale.findUnique({ where: { id: req.params.id } });
    if (!sale) return res.status(404).json({ success: false, message: "Sale not found" });
    if (!await canAccessStation(req, sale.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const branding = await getBrandingForStation(sale.stationId);
    const bodyHtml = buildSaleReceiptHtml({
      receiptNo: sale.receiptNo,
      date: sale.date,
      details: [
        { label: "Litres", value: `${sale.litres.toLocaleString()} L` },
        { label: "Price/Litre", value: `KES ${sale.pricePerLitre.toLocaleString()}` },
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

// ── Orders ────────────────────────────────────────────────────────────────────

exports.listOrders = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, orderStatus, paymentStatus } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(orderStatus && { orderStatus }),
      ...(paymentStatus && { paymentStatus }),
    };
    const data = await prisma.waterOrder.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createOrder = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, client, clientPhone, litres, pricePerLitre, paymentMethod = "Cash",
      paymentStatus = "pending", orderStatus = "pending", processedBy, deliveredBy, deliveryAddress, deliveryDate, notes } = req.body;
    if (!date || !client || litres == null) return res.status(400).json({ success: false, message: "date, client, litres required" });
    const l = +litres; const p = +pricePerLitre || 0;

    // Orders record demand, not fulfillment — stock is only checked when an
    // order is actually marked "delivered" (see updateOrder), the point at
    // which it converts into a real WaterSale and litres leave the tank.
    const data = await prisma.waterOrder.create({
      data: { stationId, orderNo: orderNo(), date: toISO(date), client, clientPhone, litres: l, pricePerLitre: p,
        totalAmount: l * p, orderStatus, paymentStatus, paymentMethod, processedBy, deliveredBy,
        deliveryAddress, ...(deliveryDate && { deliveryDate: toISO(deliveryDate) }), notes }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// An order becomes a sale at the moment it's marked "delivered" — that's when
// water actually leaves the tank into the customer's hands, so it's the point
// stock availability is enforced and revenue is recognized. Orders themselves
// never block on stock (see createOrder); this is the one and only gate.
exports.updateOrder = async (req, res) => {
  try {
    const existing = await prisma.waterOrder.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Order not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, client, clientPhone, litres, pricePerLitre, orderStatus, paymentStatus, paymentMethod,
      processedBy, deliveredBy, deliveryAddress, deliveryDate, notes } = req.body;
    const l = litres != null ? +litres : undefined; const p = pricePerLitre != null ? +pricePerLitre : undefined;

    const becomingDelivered = orderStatus === "delivered" && existing.orderStatus !== "delivered" && !existing.saleId;
    if (becomingDelivered) {
      const finalLitres = l ?? existing.litres;
      const available = await getAvailableWater(existing.stationId);
      if (available < finalLitres) {
        return res.status(422).json({
          success: false,
          message: `Cannot mark as delivered: insufficient water stock. ${available.toFixed(0)}L available, ${finalLitres}L ordered.`,
        });
      }
    }

    const data = await prisma.$transaction(async (tx) => {
      const updated = await tx.waterOrder.update({
        where: { id: req.params.id },
        data: { ...(date && { date: toISO(date) }), client, clientPhone,
          ...(l != null && { litres: l }), ...(p != null && { pricePerLitre: p }),
          ...(l != null && p != null && { totalAmount: l * p }),
          orderStatus, paymentStatus, paymentMethod, processedBy, deliveredBy, deliveryAddress,
          ...(deliveryDate !== undefined && { deliveryDate: deliveryDate ? toISO(deliveryDate) : null }), notes }
      });
      if (!becomingDelivered) return updated;

      const sale = await tx.waterSale.create({
        data: {
          stationId: updated.stationId, date: updated.date, receiptNo: receiptNo(),
          customer: updated.client, litres: updated.litres, pricePerLitre: updated.pricePerLitre,
          discount: 0, totalAmount: updated.totalAmount,
          paymentMethod: updated.paymentMethod, paymentStatus: updated.paymentStatus,
          attendant: updated.deliveredBy || updated.processedBy || null,
        },
      });
      return tx.waterOrder.update({ where: { id: updated.id }, data: { saleId: sale.id } });
    });

    if (becomingDelivered && data.paymentStatus === "paid") {
      const sale = await prisma.waterSale.findUnique({ where: { id: data.saleId } });
      await financeSync.postRevenue({
        stationId: data.stationId, module: "Water", category: "Water Sales",
        description: `Water order delivered — ${data.orderNo}`, amount: sale.totalAmount,
        paymentMethod: sale.paymentMethod, reference: sale.receiptNo,
      });
    }

    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteOrderCore(id) {
  await prisma.waterOrder.delete({ where: { id } });
  return { id };
}
exports.deleteOrderCore = deleteOrderCore;

// ── Distribution ──────────────────────────────────────────────────────────────

exports.listDistribution = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, status } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(status && { status }),
    };
    const data = await prisma.waterDistribution.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createDistribution = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, vehicle, driver, destination, litresLoaded, litresDelivered = 0, client, status = "active", departureTime, arrivalTime } = req.body;
    if (!date || litresLoaded == null) return res.status(400).json({ success: false, message: "date and litresLoaded required" });
    const ll = +litresLoaded; const ld = +litresDelivered;
    if (ll < 0 || ld < 0) return res.status(422).json({ success: false, message: "Litres cannot be negative" });
    if (ld > ll) return res.status(422).json({ success: false, message: `Delivered litres (${ld}) cannot exceed loaded litres (${ll})` });

    const available = await getAvailableWater(stationId);
    if (available < ll) {
      return res.status(422).json({
        success: false,
        message: `Insufficient water stock: ${available.toFixed(0)}L available, ${ll}L to load. Log production first.`,
      });
    }

    const data = await prisma.waterDistribution.create({
      data: { stationId, date: toISO(date), vehicle, driver, destination, litresLoaded: ll, litresDelivered: ld,
        variance: ld - ll, client, status, departureTime, arrivalTime }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateDistribution = async (req, res) => {
  try {
    const existingRun = await prisma.waterDistribution.findUnique({ where: { id: req.params.id } });
    if (!existingRun) return res.status(404).json({ success: false, message: "Distribution run not found" });
    if (!await canAccessStation(req, existingRun.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, vehicle, driver, destination, litresLoaded, litresDelivered, client, status, departureTime, arrivalTime } = req.body;
    const ll = litresLoaded != null ? +litresLoaded : undefined; const ld = litresDelivered != null ? +litresDelivered : undefined;
    if ((ll != null && ll < 0) || (ld != null && ld < 0)) {
      return res.status(422).json({ success: false, message: "Litres cannot be negative" });
    }
    let varianceUpdate = {};
    if (ll != null || ld != null) {
      const existing = existingRun;
      const effLoaded = ll ?? existing.litresLoaded;
      const effDelivered = ld ?? existing.litresDelivered;
      if (effDelivered > effLoaded) {
        return res.status(422).json({ success: false, message: `Delivered litres (${effDelivered}) cannot exceed loaded litres (${effLoaded})` });
      }
      varianceUpdate = { variance: effDelivered - effLoaded };
    }
    const data = await prisma.waterDistribution.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), vehicle, driver, destination,
        ...(ll != null && { litresLoaded: ll }), ...(ld != null && { litresDelivered: ld }),
        ...varianceUpdate,
        client, status, departureTime, arrivalTime }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteDistributionCore(id) {
  await prisma.waterDistribution.delete({ where: { id } });
  return { id };
}
exports.deleteDistributionCore = deleteDistributionCore;

// ── Invoices ──────────────────────────────────────────────────────────────────

exports.listInvoices = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status, type, from, to } = req.query;
    const data = await prisma.waterInvoice.findMany({
      where: {
        stationId, ...(status && { status }), ...(type && { type }),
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
    const { date, dueDate, client, type = "TAX INVOICE", items = [], status = "pending" } = req.body;
    if (!date || !client) return res.status(400).json({ success: false, message: "date and client required" });
    const subtotal = items.reduce((s, i) => s + ((+i.litres || 0) * (+i.rate || 0)), 0);
    const vatAmount = Math.round(subtotal * 0.16);
    const data = await prisma.waterInvoice.create({
      data: { stationId, invoiceNo: invoiceNo(), date: toISO(date),
        ...(dueDate && { dueDate: toISO(dueDate) }), client, type,
        items: JSON.stringify(items), subtotal, vatAmount, totalAmount: subtotal + vatAmount, status }
    });
    res.status(201).json({ success: true, data: { ...data, items } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateInvoice = async (req, res) => {
  try {
    const existing = await prisma.waterInvoice.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Invoice not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, dueDate, client, type, items, status } = req.body;
    const updData = {
      ...(date && { date: toISO(date) }),
      ...(dueDate !== undefined && { dueDate: dueDate ? toISO(dueDate) : null }),
      client, type, status,
    };
    if (items) {
      const sub = items.reduce((s, i) => s + ((+i.litres || 0) * (+i.rate || 0)), 0);
      const va = Math.round(sub * 0.16);
      Object.assign(updData, { items: JSON.stringify(items), subtotal: sub, vatAmount: va, totalAmount: sub + va });
    }
    const data = await prisma.waterInvoice.update({ where: { id: req.params.id }, data: updData });
    res.json({ success: true, data: { ...data, items: JSON.parse(data.items || "[]") } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteInvoiceCore(id) {
  await prisma.waterInvoice.delete({ where: { id } });
  return { id };
}
exports.deleteInvoiceCore = deleteInvoiceCore;

exports.emailInvoice = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { email, name } = req.body;
    if (!email) return res.status(422).json({ success: false, message: "Recipient email is required" });

    const inv = await prisma.waterInvoice.findFirst({ where: { id: req.params.id, stationId } });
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
    const inv = await prisma.waterInvoice.findFirst({ where: { id: req.params.id, stationId } });
    if (!inv) return res.status(404).json({ success: false, message: "Invoice not found" });

    const bodyHtml = buildInvoiceHtml({ ...inv, items: JSON.parse(inv.items || "[]") });
    const branding = await getBrandingForStation(stationId);
    const [paymentDetails, qr] = await Promise.all([
      getModulePaymentDetails(stationId, "water"),
      qrDataUrl(`${branding.name || "ISMS"}\nInvoice: ${inv.invoiceNo}\nDate: ${inv.date}\nTotal: KES ${inv.totalAmount}`),
    ]);
    const html = wrapPrintHtml({
      docTitle: inv.type, docRef: inv.invoiceNo,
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
    const [sales, production, equipment, availableWater] = await Promise.all([
      prisma.waterSale.findMany({ where: { stationId, date: { gte: todayStart, lte: todayEnd }, paymentStatus: { not: "voided" } } }),
      prisma.waterProduction.findMany({ where: { stationId, date: { gte: todayStart, lte: todayEnd } } }),
      prisma.waterEquipment.findMany({ where: { stationId } }),
      getAvailableWater(stationId),
    ]);
    const todayRevenue = sales.reduce((s, r) => s + r.totalAmount, 0);
    const todayLitresSold = sales.reduce((s, r) => s + r.litres, 0);
    const todayProduced = production.reduce((s, r) => s + r.netOutput, 0);
    const maintenanceEquipment = equipment.filter(e => e.status === "maintenance").length;
    res.json({ success: true, data: { todayRevenue, todayLitresSold, todayProduced, totalEquipment: equipment.length, maintenanceEquipment, availableWater } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Price packages ────────────────────────────────────────────────────────────

exports.listPricePackages = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status } = req.query;
    const data = await prisma.waterPricePackage.findMany({
      where: { stationId, ...(status && { status }) },
      orderBy: { litres: "asc" }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createPricePackage = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { name, litres, price, status = "active" } = req.body;
    if (!name || litres == null || price == null) return res.status(400).json({ success: false, message: "name, litres and price are required" });
    if (+litres <= 0) return res.status(422).json({ success: false, message: "Litres must be greater than 0" });
    const data = await prisma.waterPricePackage.create({
      data: { stationId, name, litres: +litres, price: +price, status }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updatePricePackage = async (req, res) => {
  try {
    const existing = await prisma.waterPricePackage.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Price package not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { name, litres, price, status } = req.body;
    if (litres != null && +litres <= 0) return res.status(422).json({ success: false, message: "Litres must be greater than 0" });
    const data = await prisma.waterPricePackage.update({
      where: { id: req.params.id },
      data: { name, ...(litres != null && { litres: +litres }), ...(price != null && { price: +price }), status }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.deletePricePackage = async (req, res) => {
  try {
    const existing = await prisma.waterPricePackage.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Price package not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    await prisma.waterPricePackage.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};
