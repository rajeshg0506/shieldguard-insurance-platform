const paymentService = require("../services/payment.service");
const razorpayService = require("../services/razorpay.service");
const { BadRequestError } = require("../utils/errors");
const { generatePaymentReceiptPdf, sendPdf } = require("../utils/pdf");
const { sendCsv } = require("../utils/csv");

const gatewayStatus = async (_req, res) => {
  res.json({ success: true, data: razorpayService.getPublicGatewayStatus() });
};

const listAttempts = async (req, res) => {
  const data = await paymentService.listPaymentAttempts(req.user, req.query);
  res.json({ success: true, data });
};

const createRazorpayOrder = async (req, res) => {
  const data = await paymentService.createRazorpayOrder(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({ success: true, message: "Razorpay TEST order created", data });
};

const verifyRazorpay = async (req, res) => {
  const data = await paymentService.verifyRazorpayCallback(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.json({ success: true, message: "Payment verified and settled", data });
};

const list = async (req, res) => {
  const data = await paymentService.listPayments(req.user, req.validated.query);
  res.json({ success: true, data });
};

const getById = async (req, res) => {
  const data = await paymentService.getPaymentById(req.user, req.validated.params.id);
  res.json({ success: true, data });
};

const create = async (req, res) => {
  const data = await paymentService.createPayment(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Pending payment request created. Online payment coming soon.",
    data,
  });
};

const recordOffline = async (req, res) => {
  const data = await paymentService.recordOfflinePayment(req.user, req.body, {
    ipAddress: req.ip,
  });
  res.status(201).json({
    success: true,
    message: "Offline payment recorded. A second FINANCE officer must verify it.",
    data,
  });
};

const verifyOffline = async (req, res) => {
  const data = await paymentService.verifyOfflinePayment(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Offline payment verified and marked PAID.",
    data,
  });
};

const refund = async (req, res) => {
  const data = await paymentService.refundPayment(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Refund recorded.",
    data,
  });
};

const reconcile = async (req, res) => {
  const data = await paymentService.reconcilePayment(
    req.user,
    req.validated.params.id,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Payment reconciled.",
    data,
  });
};

const downloadReceipt = async (req, res) => {
  const payment = await paymentService.getPaymentById(req.user, req.validated.params.id);
  if (payment.paymentStatus !== "PAID") {
    throw new BadRequestError(
      `Receipts are only issued for PAID payments (current status: ${payment.paymentStatus})`,
      null,
      "RECEIPT_NOT_AVAILABLE"
    );
  }
  const buffer = await generatePaymentReceiptPdf(payment);
  sendPdf(res, `receipt-${payment.receiptNumber}.pdf`, buffer);
};

const exportCsv = async (req, res) => {
  const rows = await paymentService.exportPayments(req.user, req.validated.query);
  sendCsv(res, "payments-export.csv", rows, [
    { label: "Receipt Number", key: "receiptNumber" },
    { label: "Policy Number", value: (r) => r.policy?.policyNumber || "" },
    { label: "Customer", value: (r) => r.policy?.customer?.user?.name || "" },
    { label: "Billing Period", key: "billingPeriod" },
    { label: "Amount", key: "amount" },
    { label: "Status", key: "paymentStatus" },
    { label: "Method", key: "paymentMethod" },
    { label: "Offline", value: (r) => (r.isOffline ? "Yes" : "No") },
    { label: "Payment Date", key: "paymentDate" },
    { label: "Due Date", key: "dueDate" },
    { label: "Transaction Ref", key: "transactionRef" },
  ]);
};

module.exports = {
  gatewayStatus,
  listAttempts,
  createRazorpayOrder,
  verifyRazorpay,
  list,
  getById,
  create,
  recordOffline,
  verifyOffline,
  refund,
  reconcile,
  downloadReceipt,
  exportCsv,
};
