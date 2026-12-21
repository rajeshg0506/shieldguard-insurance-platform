const paymentService = require("../services/payment.service");
const { generatePaymentReceiptPdf, sendPdf } = require("../utils/pdf");
const { sendCsv } = require("../utils/csv");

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
    message: "Payment recorded successfully",
    data,
  });
};

const markPaid = async (req, res) => {
  const data = await paymentService.markPaymentPaid(
    req.user,
    req.validated.params.id,
    req.body,
    { ipAddress: req.ip }
  );
  res.json({
    success: true,
    message: "Payment marked as PAID",
    data,
  });
};

const downloadReceipt = async (req, res) => {
  const payment = await paymentService.getPaymentById(req.user, req.validated.params.id);
  const buffer = await generatePaymentReceiptPdf(payment);
  sendPdf(res, `receipt-${payment.receiptNumber}.pdf`, buffer);
};

const exportCsv = async (req, res) => {
  const rows = await paymentService.exportPayments(req.user, req.validated.query);
  sendCsv(res, "payments-export.csv", rows, [
    { label: "Receipt Number", key: "receiptNumber" },
    { label: "Policy Number", value: (r) => r.policy?.policyNumber || "" },
    { label: "Customer", value: (r) => r.policy?.customer?.user?.name || "" },
    { label: "Amount", key: "amount" },
    { label: "Status", key: "paymentStatus" },
    { label: "Method", key: "paymentMethod" },
    { label: "Payment Date", key: "paymentDate" },
    { label: "Due Date", key: "dueDate" },
    { label: "Transaction Ref", key: "transactionRef" },
  ]);
};

module.exports = {
  list,
  getById,
  create,
  markPaid,
  downloadReceipt,
  exportCsv,
};
