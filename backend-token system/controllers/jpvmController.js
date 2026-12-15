const jpvmService = require('../services/jpvmService');
const walletService = require('../services/walletService');
const { getPaymentConfig } = require('../config/paymentConfig');

async function getConfig(req, res) {
  const { jpvm, gateway } = getPaymentConfig();
  res.json({
    success: true,
    data: {
      tokensPerInr: jpvm.tokensPerInr,
      minPurchaseInr: jpvm.minPurchaseInr,
      maxPurchaseInr: jpvm.maxPurchaseInr,
      gatewayProvider: gateway.provider,
      gatewayConfigured: gateway.isConfigured()
    }
  });
}

async function purchase(req, res, next) {
  try {
    const result = await jpvmService.initiateTokenPurchase({
      userId: req.user.userId,
      moneyAmount: req.body.moneyAmount,
      idempotencyKey: req.body.idempotencyKey || req.headers['x-idempotency-key'],
      ipAddress: req.ip
    });
    res.status(result.idempotentReplay ? 200 : 201).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function verifyPayment(req, res, next) {
  try {
    const result = await jpvmService.verifyAndCreditPurchase({
      userId: req.user.userId,
      gatewayOrderId: req.body.gatewayOrderId,
      paymentGatewayReference: req.body.paymentGatewayReference,
      gatewaySignature: req.body.gatewaySignature,
      rawPayload: req.body,
      ipAddress: req.ip
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function webhook(req, res, next) {
  try {
    const signature = req.headers['x-razorpay-signature'] || req.headers['x-gateway-signature'];
    const rawBody = req.rawBody || JSON.stringify(req.body);
    jpvmService.verifyWebhookSignature(rawBody, signature);

    const payload = req.body;
    const result = await jpvmService.verifyAndCreditPurchase({
      gatewayOrderId: payload.gatewayOrderId || payload.payload?.payment?.entity?.order_id,
      paymentGatewayReference: payload.paymentGatewayReference || payload.payload?.payment?.entity?.id,
      isWebhook: true,
      rawPayload: payload,
      ipAddress: req.ip
    });

    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

async function getHistory(req, res, next) {
  try {
    const [purchases, transactions] = await Promise.all([
      jpvmService.getPurchaseHistory(req.user.userId),
      walletService.getWalletTransactions(req.user.userId, req.query.filter || 'all')
    ]);
    res.json({ success: true, data: { purchases, transactions } });
  } catch (err) {
    next(err);
  }
}

async function transfer(req, res, next) {
  try {
    const result = await jpvmService.transferTokens({
      senderId: req.user.userId,
      receiverId: req.body.receiverId,
      tokenAmount: req.body.tokenAmount,
      idempotencyKey: req.body.idempotencyKey || req.headers['x-idempotency-key'],
      notes: req.body.notes,
      ipAddress: req.ip
    });
    res.status(result.idempotentReplay ? 200 : 201).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
}

module.exports = { getConfig, purchase, verifyPayment, webhook, getHistory, transfer };
