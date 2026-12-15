const paymentService = require('../services/paymentService');
const qrService = require('../services/qrService');
const { AppError } = require('../middleware/errorMiddleware');
const { assertPositiveInt } = require('../utils/validationUtils');

async function saveUpiDetails(req, res, next) {
  try {
    const result = await paymentService.upsertUserUpiDetails({
      userId: req.user.userId,
      upiId: req.body.upiId,
      payeeName: req.body.payeeName || req.user.name,
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function getUpiDetails(req, res, next) {
  try {
    const targetUserId = req.params.userId ? Number(req.params.userId) : req.user.userId;
    if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
      throw new AppError('Invalid userId', 400);
    }
    const details = await paymentService.getUserUpiDetails(targetUserId);
    if (!details) {
      return res.json({ success: true, data: null });
    }
    res.json({ success: true, data: details });
  } catch (err) {
    next(err);
  }
}

async function generateQr(req, res, next) {
  try {
    const { payeeId, amountInr, transactionRef, note } = req.body;
    const targetUserId = payeeId !== undefined && payeeId !== null
      ? assertPositiveInt(payeeId, 'payeeId')
      : req.user.userId;
    const details = await paymentService.getUserUpiDetails(targetUserId);
    if (!details) {
      throw new AppError('Payee has not registered a UPI ID', 404);
    }
    const qr = await qrService.generateUpiQrDataUrl({
      upiId: details.upi_id,
      payeeName: details.payee_name,
      amountInr,
      transactionRef,
      note: note || 'SwapX Direct UPI'
    });
    res.json({
      success: true,
      data: {
        upiId: details.upi_id,
        payeeName: details.payee_name,
        ...qr
      }
    });
  } catch (err) {
    next(err);
  }
}

async function submitUpiReference(req, res, next) {
  try {
    const result = await paymentService.markUpiPaymentSubmitted({
      userId: req.user.userId,
      paymentId: assertPositiveInt(req.body.paymentId, 'paymentId'),
      providerReference: req.body.providerReference,
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function verifyUpi(req, res, next) {
  try {
    const webhookSignature = req.headers['x-upi-signature'];
    const result = await paymentService.verifyUpiPayment({
      actorId: req.user?.userId || null,
      actorRole: req.user?.role || null,
      paymentId: assertPositiveInt(req.body.paymentId, 'paymentId'),
      providerReference: req.body.providerReference,
      webhookSignature,
      rawBody: req.rawBody,
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function confirmUpiCompletion(req, res, next) {
  try {
    const result = await paymentService.confirmUpiOrderCompletion({
      buyerId: req.user.userId,
      paymentId: assertPositiveInt(req.params.paymentId, 'paymentId'),
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function getMyUpiPayments(req, res, next) {
  try {
    const records = await paymentService.getUserUpiPayments(req.user.userId);
    res.json({ success: true, data: records });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  saveUpiDetails,
  getUpiDetails,
  generateQr,
  submitUpiReference,
  verifyUpi,
  confirmUpiCompletion,
  getMyUpiPayments
};
