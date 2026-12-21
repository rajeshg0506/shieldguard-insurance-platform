const notificationService = require("../services/notification.service");

const list = async (req, res) => {
  const data = await notificationService.listMyNotifications(req.user, req.query);
  res.json({ success: true, data });
};

const markRead = async (req, res) => {
  const data = await notificationService.markRead(req.user, req.validated.params.id);
  res.json({ success: true, message: "Notification marked as read", data });
};

const markAllRead = async (req, res) => {
  const data = await notificationService.markAllRead(req.user);
  res.json({ success: true, message: "All notifications marked as read", data });
};

module.exports = {
  list,
  markRead,
  markAllRead,
};
