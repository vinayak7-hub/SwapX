const marketplaceService = require('../services/marketplaceService');

async function listProducts(req, res, next) {
  try {
    const products = await marketplaceService.listProducts();
    res.json({ success: true, data: products });
  } catch (err) {
    next(err);
  }
}

async function createProduct(req, res, next) {
  try {
    const product = await marketplaceService.createProduct({
      sellerId: req.user.userId,
      title: req.body.title,
      description: req.body.description,
      priceInr: req.body.priceInr,
      category: req.body.category,
      stock: req.body.stock || 1
    });
    res.status(201).json({ success: true, data: product });
  } catch (err) {
    next(err);
  }
}

async function listTutoring(req, res, next) {
  try {
    const sessions = await marketplaceService.listTutoringSessions();
    res.json({ success: true, data: sessions });
  } catch (err) {
    next(err);
  }
}

async function createTutoring(req, res, next) {
  try {
    const session = await marketplaceService.createTutoringSession({
      tutorId: req.user.userId,
      subject: req.body.subject,
      description: req.body.description,
      hourlyRateInr: req.body.hourlyRateInr,
      durationMinutes: req.body.durationMinutes || 60
    });
    res.status(201).json({ success: true, data: session });
  } catch (err) {
    next(err);
  }
}

async function getMyActivity(req, res, next) {
  try {
    const activity = await marketplaceService.getUserOrdersAndBookings(req.user.userId);
    res.json({ success: true, data: activity });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listProducts,
  createProduct,
  listTutoring,
  createTutoring,
  getMyActivity
};
