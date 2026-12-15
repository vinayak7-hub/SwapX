const transactionService = require('../services/transactionService');
const marketplaceService = require('../services/marketplaceService');
const { assertPositiveInt } = require('../utils/validationUtils');

async function createTransaction(req, res, next) {
  try {
    const { itemType, itemId, quantity, scheduledAt, paymentMethod, idempotencyKey } = req.body;
    let result;
    if (itemType === 'product') {
      result = await marketplaceService.purchaseProduct({
        buyerId: req.user.userId,
        productId: itemId,
        quantity: quantity || 1,
        paymentMethod,
        idempotencyKey: idempotencyKey || req.headers['x-idempotency-key'],
        ipAddress: req.ip
      });
    } else if (itemType === 'tutoring') {
      result = await marketplaceService.bookTutoringSession({
        buyerId: req.user.userId,
        sessionId: itemId,
        scheduledAt,
        paymentMethod,
        idempotencyKey: idempotencyKey || req.headers['x-idempotency-key'],
        ipAddress: req.ip
      });
    } else {
      return res.status(400).json({ success: false, message: 'itemType must be product or tutoring' });
    }
    res.status(201).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function getTransaction(req, res, next) {
  try {
    const tx = await transactionService.getTransactionById({
      userId: req.user.userId,
      userRole: req.user.role,
      transactionId: assertPositiveInt(req.params.transactionId, 'transactionId')
    });
    res.json({ success: true, data: tx });
  } catch (err) {
    next(err);
  }
}

async function markDelivered(req, res, next) {
  try {
    const result = await transactionService.markAwaitingBuyerConfirmation({
      actorId: req.user.userId,
      transactionId: assertPositiveInt(req.params.transactionId, 'transactionId'),
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function confirmTransaction(req, res, next) {
  try {
    const result = await transactionService.confirmAndReleaseTokens({
      buyerId: req.user.userId,
      transactionId: assertPositiveInt(req.params.transactionId, 'transactionId'),
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function cancelTransaction(req, res, next) {
  try {
    const result = await transactionService.cancelJpvmTransaction({
      actorId: req.user.userId,
      actorRole: req.user.role,
      transactionId: assertPositiveInt(req.params.transactionId, 'transactionId'),
      reason: req.body?.reason || 'Cancelled by user',
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  createTransaction,
  getTransaction,
  markDelivered,
  confirmTransaction,
  cancelTransaction
};
