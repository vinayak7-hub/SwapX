const disputeService = require('../services/disputeService');
const { assertPositiveInt } = require('../utils/validationUtils');

async function createDispute(req, res, next) {
  try {
    const dispute = await disputeService.createDispute({
      userId: req.user.userId,
      transactionId: assertPositiveInt(req.body.transactionId, 'transactionId'),
      reason: req.body.reason,
      ipAddress: req.ip
    });
    res.status(201).json({ success: true, data: dispute });
  } catch (err) {
    next(err);
  }
}

async function getDisputes(req, res, next) {
  try {
    const disputes = req.user.role === 'admin'
      ? await disputeService.getAllDisputesAdmin()
      : await disputeService.getDisputesForUser(req.user.userId);
    res.json({ success: true, data: disputes });
  } catch (err) {
    next(err);
  }
}

async function getDispute(req, res, next) {
  try {
    const dispute = await disputeService.getDisputeById({
      userId: req.user.userId,
      userRole: req.user.role,
      disputeId: assertPositiveInt(req.params.disputeId, 'disputeId')
    });
    res.json({ success: true, data: dispute });
  } catch (err) {
    next(err);
  }
}

module.exports = { createDispute, getDisputes, getDispute };
