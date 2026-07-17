"use strict";

// puppeteer is required lazily, inside getBrowser(), not at module load —
// its package ships an ESM entry point that Jest's CJS module parser chokes
// on, and every controller in the app transitively requires this file via
// routes/index.js. Delaying the require until a PDF is actually generated
// means the test suite (which never hits a PDF endpoint) never touches it.
let puppeteer = null;

// One headless Chrome instance shared across the whole process — launching
// Chrome costs ~1-2s, far too slow to pay on every invoice/receipt/payslip
// download. Lazily started on first use, torn down on process exit.
let browserPromise = null;

function getBrowser() {
  if (!browserPromise) {
    puppeteer = puppeteer || require("puppeteer");
    browserPromise = puppeteer.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
  }
  return browserPromise;
}

/**
 * Renders a full HTML document to a PDF buffer.
 * @param {string} html - complete <html>...</html> document
 * @param {{ landscape?: boolean, width?: string, height?: string, margin?: object }} [opts]
 *   Pass width/height (e.g. "80mm") for receipt-style narrow pages instead of the A4 default.
 * @returns {Promise<Buffer>}
 */
async function htmlToPdfBuffer(html, opts = {}) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: "networkidle0" });
    return await page.pdf({
      ...(opts.width || opts.height ? { width: opts.width, height: opts.height } : { format: "A4" }),
      landscape: !!opts.landscape,
      printBackground: true,
      margin: opts.margin || { top: "12mm", bottom: "12mm", left: "10mm", right: "10mm" },
    });
  } finally {
    await page.close();
  }
}

async function shutdown() {
  if (browserPromise) {
    const browser = await browserPromise;
    await browser.close().catch(() => {});
    browserPromise = null;
  }
}

process.on("exit", () => { if (browserPromise) browserPromise.then(b => b.close()).catch(() => {}); });

module.exports = { htmlToPdfBuffer, shutdown };
