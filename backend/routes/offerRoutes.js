const express = require('express');
const verifyToken = require('../middleware/authMiddleware');
const {
  submitOffer,
  directBuy,
  getMyOffers,
  counterOffer,
  acceptOffer,
  rejectOffer,
} = require('../controllers/offerController');

const router = express.Router();

router.use(verifyToken);

router.post('/', submitOffer);
router.post('/direct-buy', directBuy);
router.get('/my-offers', getMyOffers);
router.patch('/:orderId/counter', counterOffer);
router.patch('/:orderId/accept', acceptOffer);
router.patch('/:orderId/reject', rejectOffer);

module.exports = router;
