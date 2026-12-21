const PDFDocument = require("pdfkit");
const { formatCurrency } = require("./money");

function formatDate(date) {
  if (!date) return "N/A";
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "N/A";
  return d.toISOString().slice(0, 10);
}

function buildPdfBuffer(renderFn) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: "A4" });
    const chunks = [];

    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    renderFn(doc);
    doc.end();
  });
}

function drawHeader(doc, title, subtitle) {
  doc
    .rect(0, 0, doc.page.width, 96)
    .fill("#0f172a");

  doc
    .fillColor("#10b981")
    .fontSize(11)
    .font("Helvetica-Bold")
    .text("SHIELDGUARD INSURANCE", 50, 26, { characterSpacing: 1.2 });

  doc
    .fillColor("#ffffff")
    .fontSize(20)
    .font("Helvetica-Bold")
    .text(title, 50, 44);

  if (subtitle) {
    doc
      .fillColor("#cbd5e1")
      .fontSize(10)
      .font("Helvetica")
      .text(subtitle, 50, 70);
  }

  doc.y = 120;
  doc.fillColor("#0f172a");
}

function drawSection(doc, title, rows) {
  doc
    .moveDown(0.5)
    .fillColor("#0f172a")
    .fontSize(12)
    .font("Helvetica-Bold")
    .text(title, 50);

  doc
    .moveTo(50, doc.y + 4)
    .lineTo(545, doc.y + 4)
    .strokeColor("#e2e8f0")
    .lineWidth(1)
    .stroke();

  doc.moveDown(0.6);

  for (const [label, value] of rows) {
    const y = doc.y;
    doc
      .fillColor("#64748b")
      .fontSize(10)
      .font("Helvetica-Bold")
      .text(label, 50, y, { width: 170 });

    doc
      .fillColor("#0f172a")
      .fontSize(10)
      .font("Helvetica")
      .text(String(value ?? "N/A"), 230, y, { width: 315 });

    doc.moveDown(0.45);
  }
}

function drawFooter(doc, reference) {
  const bottom = doc.page.height - 60;
  doc
    .moveTo(50, bottom - 10)
    .lineTo(545, bottom - 10)
    .strokeColor("#e2e8f0")
    .lineWidth(1)
    .stroke();

  doc
    .fillColor("#64748b")
    .fontSize(8)
    .font("Helvetica")
    .text(
      `Generated electronically on ${new Date().toISOString()} | Reference: ${reference} | Insurance Management Platform`,
      50,
      bottom,
      { width: 495, align: "center" }
    );
}

function generatePolicyCertificatePdf(policy) {
  return buildPdfBuffer((doc) => {
    drawHeader(
      doc,
      "Policy Certificate",
      `Policy No: ${policy.policyNumber}  |  Status: ${policy.status}`
    );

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
      ["Coverage Amount", formatCurrency(policy.coverageAmount)],
      ["Premium Amount", formatCurrency(policy.premiumAmount)],
      ["Deductible", formatCurrency(policy.deductible)],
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
    drawHeader(
      doc,
      "Premium Payment Receipt",
      `Receipt No: ${payment.receiptNumber}  |  Status: ${payment.paymentStatus}`
    );

    drawSection(doc, "Payer Details", [
      ["Policyholder", payment.policy?.customer?.user?.name || "N/A"],
      ["Email Address", payment.policy?.customer?.user?.email || "N/A"],
      ["Policy Number", payment.policy?.policyNumber || "N/A"],
      ["Policy Type", payment.policy?.policyType || "N/A"],
    ]);

    drawSection(doc, "Payment Summary", [
      ["Receipt Number", payment.receiptNumber],
      ["Amount", formatCurrency(payment.amount)],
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
    drawHeader(
      doc,
      "Insurance Claim Summary",
      `Claim No: ${claim.claimNumber}  |  Status: ${claim.status}`
    );

    drawSection(doc, "Claimant & Policy", [
      ["Policyholder", claim.policy?.customer?.user?.name || "N/A"],
      ["Email Address", claim.policy?.customer?.user?.email || "N/A"],
      ["Policy Number", claim.policy?.policyNumber || "N/A"],
      ["Policy Type", claim.policy?.policyType || "N/A"],
      ["Coverage Limit", formatCurrency(claim.policy?.coverageAmount)],
    ]);

    drawSection(doc, "Claim Details", [
      ["Claim Number", claim.claimNumber],
      ["Requested Amount", formatCurrency(claim.claimAmount)],
      [
        "Approved Amount",
        claim.approvedAmount !== null && claim.approvedAmount !== undefined
          ? formatCurrency(claim.approvedAmount)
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

function sendPdf(res, filename, buffer) {
  const safeFilename = String(filename || "document.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
  res.setHeader("Content-Length", buffer.length);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(buffer);
}

module.exports = {
  generatePolicyCertificatePdf,
  generatePaymentReceiptPdf,
  generateClaimSummaryPdf,
  sendPdf,
};
