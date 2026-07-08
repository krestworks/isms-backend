const prisma = require("../config/prisma");
const permissionService = require("../services/permissionService");
const financeSync = require("../services/financeSyncService");
const { sendInvoiceEmail } = require("../services/emailService");
const { buildInvoiceHtml } = require("../utils/invoiceHtml");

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

    // Stock validation: available = total net production minus total non-voided sales
    const [prodAgg, salesAgg] = await Promise.all([
      prisma.waterProduction.aggregate({ where: { stationId }, _sum: { netOutput: true } }),
      prisma.waterSale.aggregate({ where: { stationId, paymentStatus: { not: "voided" } }, _sum: { litres: true } }),
    ]);
    const totalProduced = prodAgg._sum.netOutput ?? 0;
    const totalSold     = salesAgg._sum.litres   ?? 0;
    const available     = totalProduced - totalSold;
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
    const data = await prisma.waterOrder.create({
      data: { stationId, orderNo: orderNo(), date: toISO(date), client, clientPhone, litres: l, pricePerLitre: p,
        totalAmount: l * p, orderStatus, paymentStatus, paymentMethod, processedBy, deliveredBy,
        deliveryAddress, ...(deliveryDate && { deliveryDate: toISO(deliveryDate) }), notes }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateOrder = async (req, res) => {
  try {
    const { date, client, clientPhone, litres, pricePerLitre, orderStatus, paymentStatus, paymentMethod,
      processedBy, deliveredBy, deliveryAddress, deliveryDate, notes } = req.body;
    const l = litres != null ? +litres : undefined; const p = pricePerLitre != null ? +pricePerLitre : undefined;
    const data = await prisma.waterOrder.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), client, clientPhone,
        ...(l != null && { litres: l }), ...(p != null && { pricePerLitre: p }),
        ...(l != null && p != null && { totalAmount: l * p }),
        orderStatus, paymentStatus, paymentMethod, processedBy, deliveredBy, deliveryAddress,
        ...(deliveryDate !== undefined && { deliveryDate: deliveryDate ? toISO(deliveryDate) : null }), notes }
    });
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
    const data = await prisma.waterDistribution.create({
      data: { stationId, date: toISO(date), vehicle, driver, destination, litresLoaded: ll, litresDelivered: ld,
        variance: ld - ll, client, status, departureTime, arrivalTime }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateDistribution = async (req, res) => {
  try {
    const { date, vehicle, driver, destination, litresLoaded, litresDelivered, client, status, departureTime, arrivalTime } = req.body;
    const ll = litresLoaded != null ? +litresLoaded : undefined; const ld = litresDelivered != null ? +litresDelivered : undefined;
    const data = await prisma.waterDistribution.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), vehicle, driver, destination,
        ...(ll != null && { litresLoaded: ll }), ...(ld != null && { litresDelivered: ld }),
        ...(ll != null && ld != null && { variance: ld - ll }),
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
    const { status, type } = req.query;
    const data = await prisma.waterInvoice.findMany({
      where: { stationId, ...(status && { status }), ...(type && { type }) },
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
    if (result.dev) return res.json({ success: true, message: `[DEV] Invoice email logged to console for ${email}`, dev: true });
    if (!result.sent) return res.status(500).json({ success: false, message: result.reason || "Failed to send email" });
    res.json({ success: true, message: `Invoice emailed to ${email}` });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Summary ───────────────────────────────────────────────────────────────────

exports.getSummary = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
    const todayEnd   = new Date(); todayEnd.setUTCHours(23, 59, 59, 999);
    const [sales, production, equipment, prodAgg, salesAgg] = await Promise.all([
      prisma.waterSale.findMany({ where: { stationId, date: { gte: todayStart, lte: todayEnd }, paymentStatus: { not: "voided" } } }),
      prisma.waterProduction.findMany({ where: { stationId, date: { gte: todayStart, lte: todayEnd } } }),
      prisma.waterEquipment.findMany({ where: { stationId } }),
      prisma.waterProduction.aggregate({ where: { stationId }, _sum: { netOutput: true } }),
      prisma.waterSale.aggregate({ where: { stationId, paymentStatus: { not: "voided" } }, _sum: { litres: true } }),
    ]);
    const todayRevenue = sales.reduce((s, r) => s + r.totalAmount, 0);
    const todayLitresSold = sales.reduce((s, r) => s + r.litres, 0);
    const todayProduced = production.reduce((s, r) => s + r.netOutput, 0);
    const maintenanceEquipment = equipment.filter(e => e.status === "maintenance").length;
    const availableWater = (prodAgg._sum.netOutput ?? 0) - (salesAgg._sum.litres ?? 0);
    res.json({ success: true, data: { todayRevenue, todayLitresSold, todayProduced, totalEquipment: equipment.length, maintenanceEquipment, availableWater } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};
