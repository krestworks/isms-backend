const prisma = require("../config/prisma");
const permissionService = require("../services/permissionService");
const { canAccessStation } = require("../middleware/station");
const inventorySync = require("../services/inventorySyncService");
const { sendInvoiceEmail } = require("../services/emailService");
const { buildInvoiceHtml } = require("../utils/invoiceHtml");
const { getBrandingForStation, wrapPrintHtml } = require("../utils/printDoc");
const { htmlToPdfBuffer } = require("../services/pdfService");
const { qrDataUrl } = require("../utils/qrCode");
const { getModulePaymentDetails, invoiceFooterHtml } = require("../utils/paymentDetails");
const { buildSaleReceiptHtml } = require("../utils/saleReceiptHtml");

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
const serviceNo  = () => `SR-${Date.now().toString(36).toUpperCase()}`;
const billNo     = () => `BL-${Date.now().toString(36).toUpperCase()}`;
const invoiceNo  = () => `AI-${Date.now().toString(36).toUpperCase()}`;

// ── Service Records ───────────────────────────────────────────────────────────

exports.listServiceRecords = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { from, to, status, serviceType } = req.query;
    const where = {
      stationId,
      ...(from || to ? { date: { ...(from && { gte: toISO(from) }), ...(to && { lte: new Date(to + "T23:59:59.999Z") }) } } : {}),
      ...(status && { status }),
      ...(serviceType && { serviceType }),
    };
    const data = await prisma.autoServiceRecord.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createServiceRecord = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, vehicleReg, vehicleMake, customerName, customerPhone, serviceType, description,
      technician, estimatedCost = 0, actualCost = 0, status = "pending", startTime, endTime } = req.body;
    if (!date || !vehicleReg || !customerName || !serviceType)
      return res.status(400).json({ success: false, message: "date, vehicleReg, customerName, serviceType required" });
    const data = await prisma.autoServiceRecord.create({
      data: { stationId, serviceNo: serviceNo(), date: toISO(date), vehicleReg, vehicleMake,
        customerName, customerPhone, serviceType, description, technician,
        estimatedCost: +estimatedCost, actualCost: +actualCost, status, startTime, endTime }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateServiceRecord = async (req, res) => {
  try {
    const existing = await prisma.autoServiceRecord.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Service record not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, vehicleReg, vehicleMake, customerName, customerPhone, serviceType, description,
      technician, estimatedCost, actualCost, status, startTime, endTime } = req.body;
    const data = await prisma.autoServiceRecord.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), vehicleReg, vehicleMake, customerName, customerPhone,
        serviceType, description, technician,
        ...(estimatedCost != null && { estimatedCost: +estimatedCost }),
        ...(actualCost != null && { actualCost: +actualCost }),
        status, startTime, endTime }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteServiceRecordCore(id) {
  await prisma.autoServiceRecord.delete({ where: { id } });
  return { id };
}
exports.deleteServiceRecordCore = deleteServiceRecordCore;

// ── Billing ───────────────────────────────────────────────────────────────────

exports.listBills = async (req, res) => {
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
    const data = await prisma.autoBill.findMany({ where, orderBy: { date: "desc" } });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createBill = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { date, serviceRef, customerName, vehicleReg, labourCharges = 0, partsCost = 0,
      discount = 0, paymentMethod = "Cash", paymentStatus = "pending", paidAmount = 0 } = req.body;
    if (!date || !customerName || !vehicleReg)
      return res.status(400).json({ success: false, message: "date, customerName, vehicleReg required" });
    const lc = +labourCharges; const pc = +partsCost; const dc = +discount; const pa = +paidAmount;
    const total = lc + pc - dc;
    const data = await prisma.autoBill.create({
      data: { stationId, billNo: billNo(), date: toISO(date), serviceRef, customerName, vehicleReg,
        labourCharges: lc, partsCost: pc, discount: dc, totalAmount: total,
        paymentMethod, paymentStatus, paidAmount: pa, balance: total - pa }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateBill = async (req, res) => {
  try {
    const existing = await prisma.autoBill.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Bill not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, serviceRef, customerName, vehicleReg, labourCharges, partsCost, discount,
      paymentMethod, paymentStatus, paidAmount } = req.body;
    // Merge with existing values so a partial update (e.g. just paidAmount) still
    // recomputes totalAmount/balance correctly instead of leaving them stale.
    const lc = labourCharges != null ? +labourCharges : existing.labourCharges;
    const pc = partsCost != null ? +partsCost : existing.partsCost;
    const dc = discount != null ? +discount : existing.discount;
    const pa = paidAmount != null ? +paidAmount : existing.paidAmount;
    const total = lc + pc - dc;
    const data = await prisma.autoBill.update({
      where: { id: req.params.id },
      data: { ...(date && { date: toISO(date) }), serviceRef, customerName, vehicleReg,
        labourCharges: lc, partsCost: pc, discount: dc, totalAmount: total,
        paymentMethod, paymentStatus, paidAmount: pa, balance: total - pa }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteBillCore(id) {
  await prisma.autoBill.delete({ where: { id } });
  return { id };
}
exports.deleteBillCore = deleteBillCore;

exports.downloadBillReceiptPdf = async (req, res) => {
  try {
    const bill = await prisma.autoBill.findUnique({ where: { id: req.params.id } });
    if (!bill) return res.status(404).json({ success: false, message: "Bill not found" });
    if (!await canAccessStation(req, bill.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const branding = await getBrandingForStation(bill.stationId);
    const bodyHtml = buildSaleReceiptHtml({
      receiptNo: bill.billNo,
      date: bill.date,
      details: [
        { label: "Customer", value: bill.customerName },
        { label: "Vehicle Reg", value: bill.vehicleReg },
        { label: "Service Ref", value: bill.serviceRef },
        { label: "Labour Charges", value: `KES ${bill.labourCharges.toLocaleString()}` },
        { label: "Parts Cost", value: `KES ${bill.partsCost.toLocaleString()}` },
      ],
      amountRows: [
        ...(bill.discount > 0 ? [{ label: "Discount", value: bill.discount, negative: true }] : []),
        { label: "TOTAL", value: bill.totalAmount, emphasis: true },
        { label: "Paid", value: bill.paidAmount },
        ...(bill.balance > 0 ? [{ label: "Balance", value: bill.balance }] : []),
      ],
      paymentMethod: bill.paymentMethod,
      paymentStatus: bill.paymentStatus,
    });
    const html = wrapPrintHtml({
      docTitle: "SALE RECEIPT", docRef: bill.billNo,
      docDate: new Date(bill.date).toLocaleDateString("en-GB"),
      branding, bodyHtml,
    });
    const pdf = await htmlToPdfBuffer(html);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="receipt-${bill.billNo}.pdf"`);
    res.send(pdf);
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Invoices ──────────────────────────────────────────────────────────────────

exports.listInvoices = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status, type, from, to } = req.query;
    const data = await prisma.autoInvoice.findMany({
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
    const { date, dueDate, type = "TAX INVOICE", client, vehicleReg, serviceRef, items = [], status = "pending" } = req.body;
    if (!date || !client) return res.status(400).json({ success: false, message: "date and client required" });
    const subtotal = items.reduce((s, i) => s + ((+i.qty || 0) * (+i.rate || 0)), 0);
    const vatAmount = Math.round(subtotal * 0.16);
    const data = await prisma.autoInvoice.create({
      data: { stationId, invoiceNo: invoiceNo(), date: toISO(date),
        ...(dueDate && { dueDate: toISO(dueDate) }), type, client, vehicleReg, serviceRef,
        items: JSON.stringify(items), subtotal, vatAmount, totalAmount: subtotal + vatAmount, status }
    });
    res.status(201).json({ success: true, data: { ...data, items } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateInvoice = async (req, res) => {
  try {
    const existing = await prisma.autoInvoice.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Invoice not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { date, dueDate, type, client, vehicleReg, serviceRef, items, status } = req.body;
    const updData = { ...(date && { date: toISO(date) }),
      ...(dueDate !== undefined && { dueDate: dueDate ? toISO(dueDate) : null }),
      type, client, vehicleReg, serviceRef, status };
    if (items) {
      const sub = items.reduce((s, i) => s + ((+i.qty || 0) * (+i.rate || 0)), 0);
      const va = Math.round(sub * 0.16);
      Object.assign(updData, { items: JSON.stringify(items), subtotal: sub, vatAmount: va, totalAmount: sub + va });
    }
    const data = await prisma.autoInvoice.update({ where: { id: req.params.id }, data: updData });
    res.json({ success: true, data: { ...data, items: JSON.parse(data.items || "[]") } });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

async function deleteInvoiceCore(id) {
  await prisma.autoInvoice.delete({ where: { id } });
  return { id };
}
exports.deleteInvoiceCore = deleteInvoiceCore;

exports.emailInvoice = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { email, name } = req.body;
    if (!email) return res.status(422).json({ success: false, message: "Recipient email is required" });

    const inv = await prisma.autoInvoice.findFirst({ where: { id: req.params.id, stationId } });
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
    const inv = await prisma.autoInvoice.findFirst({ where: { id: req.params.id, stationId } });
    if (!inv) return res.status(404).json({ success: false, message: "Invoice not found" });

    const bodyHtml = buildInvoiceHtml({ ...inv, items: JSON.parse(inv.items || "[]") });
    const branding = await getBrandingForStation(stationId);
    const [paymentDetails, qr] = await Promise.all([
      getModulePaymentDetails(stationId, "auto"),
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

// ── Parts ─────────────────────────────────────────────────────────────────────

exports.listParts = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status, category } = req.query;
    const data = await prisma.autoPart.findMany({
      where: { stationId, ...(status && { status }), ...(category && { category }) },
      orderBy: { name: "asc" }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createPart = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { name, category, partNumber, supplier, buyingPrice = 0, sellingPrice = 0, stockQty = 0, reorderLevel = 5, status = "in-stock" } = req.body;
    if (!name || !category) return res.status(400).json({ success: false, message: "name and category required" });
    const data = await prisma.autoPart.create({
      data: { stationId, name, category, partNumber, supplier,
        buyingPrice: +buyingPrice, sellingPrice: +sellingPrice, stockQty: +stockQty,
        reorderLevel: +reorderLevel, status }
    });
    await inventorySync.syncFromSource({
      sourceModule: "auto", sourceId: data.id, stationId,
      name: data.name, category: data.category, unit: "pcs",
      currentQty: data.stockQty, reorderLevel: data.reorderLevel,
      costPrice: data.buyingPrice, sellingPrice: data.sellingPrice, status: data.status,
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updatePart = async (req, res) => {
  try {
    const existing = await prisma.autoPart.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Part not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { name, category, partNumber, supplier, buyingPrice, sellingPrice, stockQty, reorderLevel, status } = req.body;
    const data = await prisma.autoPart.update({
      where: { id: req.params.id },
      data: { name, category, partNumber, supplier,
        ...(buyingPrice != null && { buyingPrice: +buyingPrice }),
        ...(sellingPrice != null && { sellingPrice: +sellingPrice }),
        ...(stockQty != null && { stockQty: +stockQty }),
        ...(reorderLevel != null && { reorderLevel: +reorderLevel }),
        status }
    });
    await inventorySync.syncFromSource({
      sourceModule: "auto", sourceId: data.id, stationId: data.stationId,
      name: data.name, category: data.category, unit: "pcs",
      currentQty: data.stockQty, reorderLevel: data.reorderLevel,
      costPrice: data.buyingPrice, sellingPrice: data.sellingPrice, status: data.status,
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.deletePart = async (req, res) => {
  try {
    const existing = await prisma.autoPart.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Part not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    await prisma.autoPart.delete({ where: { id: req.params.id } });
    await inventorySync.deleteSource("auto", req.params.id);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Service Pricing ───────────────────────────────────────────────────────────

exports.listPricing = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status, category } = req.query;
    const data = await prisma.autoServicePrice.findMany({
      where: { stationId, ...(status && { status }), ...(category && { category }) },
      orderBy: { serviceName: "asc" }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createPricing = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { serviceName, category, labourCost = 0, partsEstimate = 0, duration, warranty, status = "active" } = req.body;
    if (!serviceName || !category) return res.status(400).json({ success: false, message: "serviceName and category required" });
    const lc = +labourCost; const pe = +partsEstimate;
    const data = await prisma.autoServicePrice.create({
      data: { stationId, serviceName, category, labourCost: lc, partsEstimate: pe,
        totalPrice: lc + pe, duration, warranty, status }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updatePricing = async (req, res) => {
  try {
    const existing = await prisma.autoServicePrice.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Pricing not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { serviceName, category, labourCost, partsEstimate, duration, warranty, status } = req.body;
    const lc = labourCost != null ? +labourCost : existing.labourCost;
    const pe = partsEstimate != null ? +partsEstimate : existing.partsEstimate;
    const data = await prisma.autoServicePrice.update({
      where: { id: req.params.id },
      data: { serviceName, category, labourCost: lc, partsEstimate: pe, totalPrice: lc + pe, duration, warranty, status }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.deletePricing = async (req, res) => {
  try {
    const existing = await prisma.autoServicePrice.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Pricing not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    await prisma.autoServicePrice.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

// ── Technicians ───────────────────────────────────────────────────────────────

exports.listTechnicians = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { status, specialization } = req.query;
    const data = await prisma.autoTechnician.findMany({
      where: { stationId, ...(status && { status }), ...(specialization && { specialization }) },
      orderBy: { name: "asc" }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.createTechnician = async (req, res) => {
  try {
    const stationId = await resolveStation(req);
    if (!stationId) return res.status(400).json({ success: false, message: "No station context" });
    const { name, phone, specialization, experience, certifications, dailyRate = 0, jobsCompleted = 0, rating = 0, status = "active" } = req.body;
    if (!name) return res.status(400).json({ success: false, message: "name required" });
    const data = await prisma.autoTechnician.create({
      data: { stationId, name, phone, specialization, experience, certifications,
        dailyRate: +dailyRate, jobsCompleted: +jobsCompleted, rating: +rating, status }
    });
    res.status(201).json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.updateTechnician = async (req, res) => {
  try {
    const existing = await prisma.autoTechnician.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Technician not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    const { name, phone, specialization, experience, certifications, dailyRate, jobsCompleted, rating, status } = req.body;
    const data = await prisma.autoTechnician.update({
      where: { id: req.params.id },
      data: { name, phone, specialization, experience, certifications,
        ...(dailyRate != null && { dailyRate: +dailyRate }),
        ...(jobsCompleted != null && { jobsCompleted: +jobsCompleted }),
        ...(rating != null && { rating: +rating }),
        status }
    });
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};

exports.deleteTechnician = async (req, res) => {
  try {
    const existing = await prisma.autoTechnician.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ success: false, message: "Technician not found" });
    if (!await canAccessStation(req, existing.stationId)) {
      return res.status(403).json({ success: false, message: "Access denied" });
    }
    await prisma.autoTechnician.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, message: e.message }); }
};
