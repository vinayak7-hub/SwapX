const walletService = require('../services/walletService');

async function getWallet(req, res, next) {
  try {
    const summary = await walletService.getWalletSummary(req.user.userId);
    res.json({ success: true, data: summary });
  } catch (err) {
    next(err);
  }
}

async function getBalance(req, res, next) {
  try {
    const balance = await walletService.getWalletBalance(req.user.userId);
    res.json({ success: true, data: balance });
  } catch (err) {
    next(err);
  }
}

async function getTransactions(req, res, next) {
  try {
    const filter = req.query.filter || 'all';
    const transactions = await walletService.getWalletTransactions(req.user.userId, filter);
    res.json({ success: true, data: transactions });
  } catch (err) {
    next(err);
  }
}

module.exports = { getWallet, getBalance, getTransactions };
