const pool = require('../config/db');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const parsePositiveId = (rawId) => {
  if (!/^\d+$/.test(String(rawId))) return null;
  const parsed = Number(rawId);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parsePositivePrice = (rawPrice) => {
  if (rawPrice === undefined || rawPrice === null || String(rawPrice).trim() === '') {
    return null;
  }
  const num = Number(rawPrice);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Number(num.toFixed(2));
};

const runTransaction = async (work) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

const getUserRoleForOrder = (order, userUsn) => {
  if (order.buyer_usn === userUsn) return 'BUYER';
  if (order.seller_usn === userUsn) return 'SELLER';
  return null;
};

const buildSummaryMessage = (row) => {
  if (row.negotiated_price === null) {
    return `${row.buyer_name} purchased ${row.product_name} directly at ₹${row.order_value}`;
  }
  if (row.last_offered_by === 'BUYER') {
    return `${row.buyer_name} offered ₹${row.negotiated_price} for ${row.product_name}`;
  }
  return `${row.seller_name} countered with ₹${row.negotiated_price} for ${row.product_name}`;
};

const submitOffer = async (req, res) => {
  try {
    const buyerUsn = req.user.usn;
    const productId = parsePositiveId(req.body.product_id);
    const offeredPrice = parsePositivePrice(req.body.offered_price);

    if (!productId || offeredPrice === null) {
      return res.status(400).json({
        error: 'Invalid input. Provide a valid product_id and offered_price > 0.',
      });
    }

    const [productRows] = await pool.execute(
      'SELECT * FROM PRODUCT WHERE product_id = ?',
      [productId]
    );

    if (productRows.length === 0) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const product = productRows[0];
    if (product.product_status !== 'AVAILABLE') {
      return res.status(400).json({
        error: `Cannot place offer. Product is currently ${product.product_status}.`,
      });
    }

    if (product.seller_usn === buyerUsn) {
      return res.status(400).json({ error: 'You cannot make an offer on your own item.' });
    }

    const [existingOffers] = await pool.execute(
      `SELECT order_id FROM ORDERS
       WHERE buyer_usn = ? AND product_id = ? AND order_status = 'PENDING'
       LIMIT 1`,
      [buyerUsn, productId]
    );

    if (existingOffers.length > 0) {
      return res.status(409).json({
        error: 'You already have an active offer on this item.',
      });
    }

    const [insertResult] = await pool.execute(
      `INSERT INTO ORDERS
        (buyer_usn, seller_usn, product_id, tutor_id, negotiated_price, order_value, last_offered_by, order_status)
       VALUES (?, ?, ?, NULL, ?, ?, 'BUYER', 'PENDING')`,
      [buyerUsn, product.seller_usn, productId, offeredPrice, offeredPrice]
    );

    const [createdRows] = await pool.execute(
      'SELECT * FROM ORDERS WHERE order_id = ?',
      [insertResult.insertId]
    );

    return res.status(201).json(createdRows[0]);
  } catch (err) {
    console.error('Error submitting offer:', err);
    return res.status(500).json({ error: 'Failed to submit offer.' });
  }
};

const directBuy = async (req, res) => {
  try {
    const buyerUsn = req.user.usn;
    const productId = parsePositiveId(req.body.product_id);

    if (!productId) {
      return res.status(400).json({ error: 'Invalid product_id.' });
    }

    const result = await runTransaction(async (conn) => {
      const [productRows] = await conn.execute(
        'SELECT * FROM PRODUCT WHERE product_id = ? FOR UPDATE',
        [productId]
      );

      if (productRows.length === 0) {
        throw new HttpError(404, 'Product not found.');
      }

      const product = productRows[0];
      if (product.product_status !== 'AVAILABLE') {
        throw new HttpError(409, `Product is already ${product.product_status}.`);
      }

      if (product.seller_usn === buyerUsn) {
        throw new HttpError(400, 'You cannot buy your own item.');
      }

      const [insertResult] = await conn.execute(
        `INSERT INTO ORDERS
          (buyer_usn, seller_usn, product_id, tutor_id, negotiated_price, order_value, last_offered_by, order_status)
         VALUES (?, ?, ?, NULL, NULL, ?, 'BUYER', 'CONFIRMED')`,
        [buyerUsn, product.seller_usn, productId, product.listed_price]
      );

      await conn.execute(
        "UPDATE PRODUCT SET product_status = 'RESERVED' WHERE product_id = ?",
        [productId]
      );

      await conn.execute(
        "UPDATE ORDERS SET order_status = 'CANCELLED' WHERE product_id = ? AND order_status = 'PENDING'",
        [productId]
      );

      return {
        message: 'Direct purchase confirmed. Proceed to JPVM settlement.',
        order_id: insertResult.insertId,
        product_id: productId,
        order_value: Number(product.listed_price),
        order_status: 'CONFIRMED',
      };
    });

    return res.status(201).json(result);
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Error during direct buy:', err);
    return res.status(500).json({ error: 'Failed to complete direct purchase.' });
  }
};

const getMyOffers = async (req, res) => {
  try {
    const userUsn = req.user.usn;

    const [rows] = await pool.execute(
      `SELECT o.order_id, o.buyer_usn, o.seller_usn, o.product_id, o.tutor_id,
              o.negotiated_price, o.order_value, o.last_offered_by, o.order_status, o.created_at,
              p.product_name, p.listed_price, p.product_type, p.product_status, p.image_url,
              buyer.name AS buyer_name,
              seller.name AS seller_name
       FROM ORDERS o
       INNER JOIN PRODUCT p ON o.product_id = p.product_id
       INNER JOIN STUDENT buyer ON o.buyer_usn = buyer.usn
       INNER JOIN STUDENT seller ON o.seller_usn = seller.usn
       WHERE o.product_id IS NOT NULL
         AND (o.buyer_usn = ? OR o.seller_usn = ?)
       ORDER BY o.created_at DESC`,
      [userUsn, userUsn]
    );

    const enriched = rows.map((row) => {
      const userRole = getUserRoleForOrder(row, userUsn);
      const isMyTurn = row.order_status === 'PENDING' && row.last_offered_by !== userRole;

      return {
        ...row,
        user_role: userRole,
        is_my_turn: isMyTurn,
        summary_message: buildSummaryMessage(row),
      };
    });

    return res.status(200).json(enriched);
  } catch (err) {
    console.error('Error fetching offers:', err);
    return res.status(500).json({ error: 'Failed to fetch offers.' });
  }
};

const counterOffer = async (req, res) => {
  try {
    const orderId = parsePositiveId(req.params.orderId);
    const counterPrice = parsePositivePrice(req.body.counter_price);

    if (!orderId || counterPrice === null) {
      return res.status(400).json({
        error: 'Invalid input. Provide a valid orderId and counter_price > 0.',
      });
    }

    const [rows] = await pool.execute(
      'SELECT * FROM ORDERS WHERE order_id = ? AND product_id IS NOT NULL',
      [orderId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Offer not found.' });
    }

    const order = rows[0];
    const userRole = getUserRoleForOrder(order, req.user.usn);
    if (!userRole) {
      return res.status(403).json({ error: 'Forbidden. You are not part of this offer.' });
    }

    if (order.order_status !== 'PENDING') {
      return res.status(400).json({
        error: `Cannot counter an offer with status ${order.order_status}.`,
      });
    }

    if (order.last_offered_by === userRole) {
      return res.status(400).json({ error: 'Waiting for the other party to respond.' });
    }

    const nextOfferedBy = order.last_offered_by === 'BUYER' ? 'SELLER' : 'BUYER';

    await pool.execute(
      `UPDATE ORDERS
       SET negotiated_price = ?, order_value = ?, last_offered_by = ?
       WHERE order_id = ?`,
      [counterPrice, counterPrice, nextOfferedBy, orderId]
    );

    const [updatedRows] = await pool.execute(
      'SELECT * FROM ORDERS WHERE order_id = ?',
      [orderId]
    );

    return res.status(200).json(updatedRows[0]);
  } catch (err) {
    console.error('Error sending counter-offer:', err);
    return res.status(500).json({ error: 'Failed to send counter-offer.' });
  }
};

const acceptOffer = async (req, res) => {
  try {
    const orderId = parsePositiveId(req.params.orderId);
    if (!orderId) {
      return res.status(400).json({ error: 'Invalid orderId.' });
    }

    const result = await runTransaction(async (conn) => {
      const [orderRows] = await conn.execute(
        'SELECT * FROM ORDERS WHERE order_id = ? AND product_id IS NOT NULL FOR UPDATE',
        [orderId]
      );

      if (orderRows.length === 0) {
        throw new HttpError(404, 'Offer not found.');
      }

      const order = orderRows[0];
      const userRole = getUserRoleForOrder(order, req.user.usn);
      if (!userRole) {
        throw new HttpError(403, 'Forbidden. You are not part of this offer.');
      }

      if (order.order_status !== 'PENDING') {
        throw new HttpError(400, `Cannot accept an offer with status ${order.order_status}.`);
      }

      if (order.last_offered_by === userRole) {
        throw new HttpError(400, 'Waiting for the other party to respond.');
      }

      const [productRows] = await conn.execute(
        'SELECT * FROM PRODUCT WHERE product_id = ? FOR UPDATE',
        [order.product_id]
      );

      if (productRows.length === 0) {
        throw new HttpError(404, 'Associated product not found.');
      }

      const product = productRows[0];
      if (product.product_status !== 'AVAILABLE') {
        throw new HttpError(409, `Product is no longer available (${product.product_status}).`);
      }

      await conn.execute(
        "UPDATE ORDERS SET order_status = 'CONFIRMED' WHERE order_id = ?",
        [orderId]
      );

      await conn.execute(
        "UPDATE PRODUCT SET product_status = 'RESERVED' WHERE product_id = ?",
        [order.product_id]
      );

      await conn.execute(
        "UPDATE ORDERS SET order_status = 'CANCELLED' WHERE product_id = ? AND order_id != ? AND order_status = 'PENDING'",
        [order.product_id, orderId]
      );

      return {
        message: 'Offer accepted and price locked. Proceed to JPVM settlement.',
        order_id: orderId,
        locked_price: Number(order.order_value),
        order_status: 'CONFIRMED',
      };
    });

    return res.status(200).json(result);
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Error accepting offer:', err);
    return res.status(500).json({ error: 'Failed to accept offer.' });
  }
};

const rejectOffer = async (req, res) => {
  try {
    const orderId = parsePositiveId(req.params.orderId);
    if (!orderId) {
      return res.status(400).json({ error: 'Invalid orderId.' });
    }

    const [rows] = await pool.execute(
      'SELECT * FROM ORDERS WHERE order_id = ? AND product_id IS NOT NULL',
      [orderId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Offer not found.' });
    }

    const order = rows[0];
    const userRole = getUserRoleForOrder(order, req.user.usn);
    if (!userRole) {
      return res.status(403).json({ error: 'Forbidden. You are not part of this offer.' });
    }

    if (order.order_status !== 'PENDING') {
      return res.status(400).json({
        error: `Cannot reject/cancel an offer with status ${order.order_status}.`,
      });
    }

    await pool.execute(
      "UPDATE ORDERS SET order_status = 'CANCELLED' WHERE order_id = ?",
      [orderId]
    );

    return res.status(200).json({
      message: 'Offer rejected/cancelled',
      order_id: orderId,
      order_status: 'CANCELLED',
    });
  } catch (err) {
    console.error('Error rejecting offer:', err);
    return res.status(500).json({ error: 'Failed to reject/cancel offer.' });
  }
};

module.exports = {
  submitOffer,
  directBuy,
  getMyOffers,
  counterOffer,
  acceptOffer,
  rejectOffer,
};
