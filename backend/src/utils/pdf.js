const fs = require("fs");
const PDFDocument = require("pdfkit");
const { toNumber } = require("./money");

const CANDIDATE_REGULAR_FONTS = [
  process.env.PDF_FONT_PATH,
  "C:/Windows/Fonts/arial.ttf",
  "C:/Windows/Fonts/segoeui.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
].filter(Boolean);

const CANDIDATE_BOLD_FONTS = [
  process.env.PDF_FONT_BOLD_PATH,
  "C:/Windows/Fonts/arialbd.ttf",
  "C:/Windows/Fonts/segoeuib.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
].filter(Boolean);

let resolvedFonts = null;
function getRupeeFonts() {
  if (resolvedFonts) return resolvedFonts;
  let regular = null;
  let bold = null;
  try {
    const fontkit = require("fontkit");
    for (const p of CANDIDATE_REGULAR_FONTS) {
      if (fs.existsSync(p) && fontkit.openSync(p).hasGlyphForCodePoint(0x20b9)) {
        regular = p;
        break;
      }
    }
    for (const p of CANDIDATE_BOLD_FONTS) {
      if (fs.existsSync(p) && fontkit.openSync(p).hasGlyphForCodePoint(0x20b9)) {
        bold = p;
        break;
      }
    }
  } catch {
    regular = null;
    bold = null;
  }
  resolvedFonts = {
    regular,
    bold: bold || regular,
    hasRupeeGlyph: Boolean(regular),
  };
  return resolvedFonts;
}

function formatPdfInr(amount) {
  const num = toNumber(amount, 0);
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
  return getRupeeFonts().hasRupeeGlyph ? `₹${formatted}` : `INR ${formatted}`;
}

function formatDate(date) {
  if (!date) return "N/A";
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "N/A";
  return d.toISOString().slice(0, 10);
}

function buildPdfBuffer(renderFn) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: "A4" });
    const fonts = getRupeeFonts();
    if (fonts.hasRupeeGlyph) {
      doc.registerFont("Body", fonts.regular);
      doc.registerFont("BodyBold", fonts.bold);
    } else {
      doc.registerFont("Body", "Helvetica");
      doc.registerFont("BodyBold", "Helvetica-Bold");
    }

    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    renderFn(doc);
    doc.end();
  });
}

function drawHeader(doc, title, subtitle) {
  doc.rect(0, 0, doc.page.width, 96).fill("#0f172a");

  doc
    .fillColor("#10b981")
    .fontSize(10)
    .font("BodyBold")
    .text("SHIELDGUARD INSURANCE (DEMO — NOT A REAL INSURER)", 50, 24);

  doc.fillColor("#ffffff").fontSize(19).font("BodyBold").text(title, 50, 42);

  if (subtitle) {
    doc.fillColor("#cbd5e1").fontSize(10).font("Body").text(subtitle, 50, 69);
  }

  doc.y = 118;
  doc.fillColor("#0f172a");
}

function ensurePageSpace(doc, needed = 80) {
  if (doc.y + needed > doc.page.height - 70) {
    doc.addPage();
    doc.y = 50;
  }
}

function drawSection(doc, title, rows) {
  ensurePageSpace(doc, 90);
  doc.moveDown(0.5).fillColor("#0f172a").fontSize(12).font("BodyBold").text(title, 50);

  doc
    .moveTo(50, doc.y + 4)
    .lineTo(545, doc.y + 4)
    .strokeColor("#e2e8f0")
    .lineWidth(1)
    .stroke();

  doc.moveDown(0.55);

  for (const [label, value] of rows) {
    ensurePageSpace(doc, 32);
    const y = doc.y;
    doc.fillColor("#64748b").fontSize(9.5).font("BodyBold").text(label, 50, y, { width: 170 });
    doc.fillColor("#0f172a").fontSize(9.5).font("Body").text(String(value ?? "N/A"), 230, y, { width: 315 });
    doc.moveDown(0.4);
  }
}

function drawBullets(doc, title, items) {
  ensurePageSpace(doc, 80);
  doc.moveDown(0.5).fillColor("#0f172a").fontSize(12).font("BodyBold").text(title, 50);
  doc
    .moveTo(50, doc.y + 4)
    .lineTo(545, doc.y + 4)
    .strokeColor("#e2e8f0")
    .lineWidth(1)
    .stroke();
  doc.moveDown(0.5);
  for (const item of items) {
    ensurePageSpace(doc, 24);
    doc.fillColor("#0f172a").fontSize(9.5).font("Body").text(`• ${item}`, 58, doc.y, { width: 487 });
    doc.moveDown(0.25);
  }
}

function drawFooter(doc, reference) {
  const bottom = doc.page.height - 55;
  doc
    .moveTo(50, bottom - 8)
    .lineTo(545, bottom - 8)
    .strokeColor("#e2e8f0")
    .lineWidth(1)
    .stroke();

  doc
    .fillColor("#64748b")
    .fontSize(8)
    .font("Body")
    .text(
      `DEMO ONLY — Generated ${new Date().toISOString()} | Ref: ${reference} | ShieldGuard Insurance`,
      50,
      bottom,
      { width: 495, align: "center" }
    );
}

function generatePolicyCertificatePdf(policy) {
  return buildPdfBuffer((doc) => {
    drawHeader(doc, "Policy Certificate", `Policy No: ${policy.policyNumber}  |  Status: ${policy.status}`);

    drawSection(doc, "Policyholder Information", [
      ["Full Name", policy.customer?.user?.name || "N/A"],
      ["Email Address", policy.customer?.user?.email || "N/A"],
      ["Phone Number", policy.customer?.phone || "N/A"],
      ["Address", policy.customer?.address || "N/A"],
    ]);

    drawSection(doc, "Coverage Details", [
      ["Policy Number", policy.policyNumber],
      ["Policy Type", policy.policyType],
      ["Plan", policy.plan?.name || "Custom Policy"],
      ["Coverage Amount", formatPdfInr(policy.coverageAmount)],
      ["Premium Amount (incl. GST)", formatPdfInr(policy.premiumAmount)],
      ["GST Rate", `${((policy.gstRateBps || 0) / 100).toFixed(2)}% (${formatPdfInr(policy.gstAmount || 0)})`],
      ["Deductible", formatPdfInr(policy.deductible)],
      ["Billing Cycle", policy.billingCycle],
      ["Effective Date", formatDate(policy.startDate)],
      ["Expiration Date", formatDate(policy.endDate)],
      ["Current Status", policy.status],
    ]);

    if (policy.notes) {
      drawSection(doc, "Policy Notes", [["Notes", policy.notes]]);
    }

    if (policy.status === "CANCELLED" && policy.cancellationReason) {
      drawSection(doc, "Cancellation Details", [
        ["Cancelled On", formatDate(policy.cancelledAt)],
        ["Reason", policy.cancellationReason],
      ]);
    }

    drawFooter(doc, policy.policyNumber);
  });
}

function generatePaymentReceiptPdf(payment) {
  return buildPdfBuffer((doc) => {
    drawHeader(doc, "Premium Payment Receipt", `Receipt No: ${payment.receiptNumber}  |  Status: ${payment.paymentStatus}`);

    drawSection(doc, "Payer Details", [
      ["Policyholder", payment.policy?.customer?.user?.name || "N/A"],
      ["Email Address", payment.policy?.customer?.user?.email || "N/A"],
      ["Policy Number", payment.policy?.policyNumber || "N/A"],
      ["Policy Type", payment.policy?.policyType || "N/A"],
    ]);

    drawSection(doc, "Payment Summary", [
      ["Receipt Number", payment.receiptNumber],
      ["Amount Paid", formatPdfInr(payment.amount)],
      ["Payment Status", payment.paymentStatus],
      ["Payment Method", payment.paymentMethod],
      ["Payment Date", formatDate(payment.paymentDate)],
      ["Due Date", formatDate(payment.dueDate)],
      ["Transaction Ref", payment.transactionRef || "N/A"],
      ["Notes", payment.notes || "—"],
    ]);

    drawFooter(doc, payment.receiptNumber);
  });
}

function generateClaimSummaryPdf(claim) {
  return buildPdfBuffer((doc) => {
    drawHeader(doc, "Insurance Claim Summary", `Claim No: ${claim.claimNumber}  |  Status: ${claim.status}`);

    drawSection(doc, "Claimant & Policy", [
      ["Policyholder", claim.policy?.customer?.user?.name || "N/A"],
      ["Email Address", claim.policy?.customer?.user?.email || "N/A"],
      ["Policy Number", claim.policy?.policyNumber || "N/A"],
      ["Policy Type", claim.policy?.policyType || "N/A"],
      ["Coverage Limit", formatPdfInr(claim.policy?.coverageAmount)],
    ]);

    drawSection(doc, "Claim Details", [
      ["Claim Number", claim.claimNumber],
      ["Requested Amount", formatPdfInr(claim.claimAmount)],
      ["Deductible Applied", formatPdfInr(claim.deductibleApplied || 0)],
      [
        "Net Approved Amount",
        claim.netApprovedAmount !== null && claim.netApprovedAmount !== undefined
          ? formatPdfInr(claim.netApprovedAmount)
          : claim.approvedAmount !== null && claim.approvedAmount !== undefined
            ? formatPdfInr(claim.approvedAmount)
            : "Pending decision",
      ],
      ["Status", claim.status],
      ["Incident Date", formatDate(claim.incidentDate)],
      ["Submission Date", formatDate(claim.submissionDate)],
      ["Reason", claim.reason],
    ]);

    if (claim.reviewedAt || claim.reviewNotes) {
      drawSection(doc, "Review Decision", [
        ["Reviewed By", claim.reviewedBy?.name || "N/A"],
        ["Reviewed On", formatDate(claim.reviewedAt)],
        ["Reviewer Notes", claim.reviewNotes || "—"],
      ]);
    }

    drawFooter(doc, claim.claimNumber);
  });
}

function generateCisPdf(cis) {
  return buildPdfBuffer((doc) => {
    drawHeader(
      doc,
      "Customer Information Sheet (CIS)",
      `Policy No: ${cis.policy.policyNumber}  |  ${cis.policy.policyType}  |  DEMO`
    );

    drawSection(doc, "Key Policy Terms", [
      ["Policyholder", cis.policy.customerName],
      ["Policy Number", cis.policy.policyNumber],
      ["Plan / Type", `${cis.policy.planName} (${cis.policy.policyType})`],
      ["Status", cis.policy.status],
      ["Sum Insured (Cover)", formatPdfInr(cis.cover.sumInsured)],
      ["Deductible", formatPdfInr(cis.cover.deductible)],
      ["Premium (incl. GST)", formatPdfInr(cis.cover.premiumAmount)],
      ["GST Rate & Tax", `${cis.cover.gstRatePercent}% (${formatPdfInr(cis.cover.gstAmount)}) — ${cis.cover.gstNote}`],
      ["Term", `${formatDate(cis.policy.startDate)} to ${formatDate(cis.policy.endDate)}`],
      ["Grace Period", `${cis.terms.graceDays} days (${cis.policy.billingCycle})`],
      ["Free-Look Window", cis.terms.freeLookNote || `${cis.terms.freeLookDays} days`],
    ]);

    if (cis.nominees.length > 0) {
      drawBullets(
        doc,
        "Registered Nominees",
        cis.nominees.map(
          (n) => `${n.name} (${n.relationship}) — ${n.sharePercent}%${n.guardianName ? `, Guardian: ${n.guardianName}` : ""}`
        )
      );
    }

    drawBullets(doc, "Waiting Periods (Configurable — Review vs IRDAI Rules)", cis.waitingPeriods);
    drawBullets(doc, "Major Exclusions", cis.exclusions);
    drawBullets(doc, "How to File a Claim", cis.claimSteps);

    drawFooter(doc, `${cis.policy.policyNumber}-CIS`);
  });
}

function sendPdf(res, filename, buffer) {
  const safeFilename = String(filename || "document.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
  res.setHeader("Content-Length", buffer.length);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(buffer);
}

module.exports = {
  getRupeeFonts,
  formatPdfInr,
  generatePolicyCertificatePdf,
  generatePaymentReceiptPdf,
  generateClaimSummaryPdf,
  generateCisPdf,
  sendPdf,
};
