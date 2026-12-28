const paymentService = require("../services/payment.service");
const { BadRequestError } = require("../utils/errors");

const handleRazorpayWebhook = async (req, res) => {
  if (!Buffer.isBuffer(req.body)) {
    throw new BadRequestError("Webhook endpoint requires an unparsed raw JSON body");
  }
  const signature = req.get("x-razorpay-signature") || "";
  const eventId = req.get("x-razorpay-event-id") || "";
  if (!eventId || eventId.length > 160) {
    throw new BadRequestError("Missing or invalid X-Razorpay-Event-Id header", null, "MISSING_EVENT_ID");
  }

  const result = await paymentService.processRazorpayWebhook(req.body, signature, eventId, {
    ipAddress: req.ip,
  });
  res.status(200).json({ success: true, data: result });
};

module.exports = {
  handleRazorpayWebhook,
};
