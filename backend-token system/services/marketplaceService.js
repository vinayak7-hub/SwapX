const { getPool, withTransaction } = require('../config/database');
const { PAYMENT_METHODS, TRANSACTION_STATUS } = require('../config/paymentConfig');
const { AppError } = require('../middleware/errorMiddleware');
const { assertPositiveInt, assertPositiveMoney, requireNonEmptyString } = require('../utils/validationUtils');
const { calculateTokensFromInr } = require('../utils/transactionUtils');
const { lockJpvmTokens } = require('./transactionService');
const { initiateDirectUpiPayment } = require('./paymentService');

async function listProducts() {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT p.*, u.name AS seller_name, u.email AS seller_email,
            CASE WHEN upd.upi_id IS NOT NULL THEN 1 ELSE 0 END AS seller_has_upi
     FROM products p
     JOIN users u ON u.user_id = p.seller_id
     LEFT JOIN user_payment_details upd ON upd.user_id = p.seller_id
     WHERE p.is_active = 1
     ORDER BY p.created_at DESC, p.product_id DESC`
  );
  return rows.map((r) => ({
    ...r,
    required_jpvm_tokens: calculateTokensFromInr(r.price_inr),
    seller_has_upi: Boolean(r.seller_has_upi)
  }));
}

async function createProduct({ sellerId, title, description, priceInr, category = 'General', stock = 1 }) {
  const validTitle = requireNonEmptyString(title, 'title', 200);
  const validPrice = assertPositiveMoney(priceInr, 'priceInr');
  const validStock = assertPositiveInt(stock, 'stock');
  const pool = getPool();

  const [res] = await pool.execute(
    `INSERT INTO products (seller_id, title, description, price_inr, category, stock)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sellerId, validTitle, description || '', validPrice, category, validStock]
  );

  const [rows] = await pool.execute(`SELECT * FROM products WHERE product_id = ?`, [res.insertId]);
  return {
    ...rows[0],
    required_jpvm_tokens: calculateTokensFromInr(rows[0].price_inr)
  };
}

async function listTutoringSessions() {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT ts.*, u.name AS tutor_name, u.email AS tutor_email,
            CASE WHEN upd.upi_id IS NOT NULL THEN 1 ELSE 0 END AS tutor_has_upi
     FROM tutoring_sessions ts
     JOIN users u ON u.user_id = ts.tutor_id
     LEFT JOIN user_payment_details upd ON upd.user_id = ts.tutor_id
     WHERE ts.is_active = 1
     ORDER BY ts.created_at DESC, ts.session_id DESC`
  );
  return rows.map((r) => ({
    ...r,
    required_jpvm_tokens: calculateTokensFromInr(r.hourly_rate_inr),
    tutor_has_upi: Boolean(r.tutor_has_upi)
  }));
}

async function createTutoringSession({ tutorId, subject, description, hourlyRateInr, durationMinutes = 60 }) {
  const validSubject = requireNonEmptyString(subject, 'subject', 200);
  const validRate = assertPositiveMoney(hourlyRateInr, 'hourlyRateInr');
  const validDuration = assertPositiveInt(durationMinutes, 'durationMinutes');
  const pool = getPool();

  const [res] = await pool.execute(
    `INSERT INTO tutoring_sessions (tutor_id, subject, description, hourly_rate_inr, duration_minutes)
     VALUES (?, ?, ?, ?, ?)`,
    [tutorId, validSubject, description || '', validRate, validDuration]
  );

  const [rows] = await pool.execute(`SELECT * FROM tutoring_sessions WHERE session_id = ?`, [res.insertId]);
  return {
    ...rows[0],
    required_jpvm_tokens: calculateTokensFromInr(rows[0].hourly_rate_inr)
  };
}

/**
 * Unified product checkout supporting JPVM (locked escrow) or UPI (direct payment).
 */
async function purchaseProduct({
  buyerId,
  productId,
  quantity = 1,
  paymentMethod,
  idempotencyKey = null,
  ipAddress = null
}) {
  const validProductId = assertPositiveInt(productId, 'productId');
  const validQty = assertPositiveInt(quantity, 'quantity');
  const method = String(paymentMethod || '').toUpperCase();

  if (method !== PAYMENT_METHODS.JPVM && method !== PAYMENT_METHODS.UPI) {
    throw new AppError('paymentMethod must be JPVM or UPI', 400);
  }

  return withTransaction(async (conn) => {
    // Check idempotency before mutating stock or creating a new order
    if (method === PAYMENT_METHODS.JPVM && idempotencyKey) {
      const [existingTx] = await conn.execute(
        `SELECT t.*, o.order_id, o.product_id, o.quantity, o.total_inr, o.order_status, p.title AS product_title
         FROM jpvm_transactions t
         LEFT JOIN orders o ON o.order_id = t.order_id
         LEFT JOIN products p ON p.product_id = o.product_id
         WHERE t.idempotency_key = ? LIMIT 1`,
        [idempotencyKey]
      );
      if (existingTx.length > 0) {
        const tx = existingTx[0];
        if (tx.sender_id !== buyerId) {
          throw new AppError('Idempotency key conflict', 409);
        }
        return {
          orderId: tx.order_id,
          productId: tx.product_id || validProductId,
          productTitle: tx.product_title,
          quantity: tx.quantity || validQty,
          totalInr: Number(tx.total_inr),
          paymentMethod: method,
          orderStatus: tx.order_status || tx.transaction_status,
          payment: {
            transaction: tx,
            idempotentReplay: true
          }
        };
      }
    }

    const [prodRows] = await conn.execute(
      `SELECT * FROM products WHERE product_id = ? AND is_active = 1 FOR UPDATE`,
      [validProductId]
    );

    if (!prodRows.length) {
      throw new AppError('Product not found or inactive', 404);
    }

    const product = prodRows[0];
    if (product.seller_id === buyerId) {
      throw new AppError('You cannot purchase your own product', 400);
    }
    if (Number(product.stock) < validQty) {
      throw new AppError('Insufficient product stock', 400);
    }

    const totalInr = Math.round(Number(product.price_inr) * validQty * 100) / 100;
    const initialStatus = method === PAYMENT_METHODS.JPVM
      ? TRANSACTION_STATUS.AWAITING_DELIVERY
      : TRANSACTION_STATUS.PAYMENT_PENDING;

    await conn.execute(
      `UPDATE products SET stock = stock - ? WHERE product_id = ?`,
      [validQty, validProductId]
    );

    const [orderRes] = await conn.execute(
      `INSERT INTO orders (buyer_id, seller_id, product_id, quantity, total_inr, payment_method, order_status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [buyerId, product.seller_id, validProductId, validQty, totalInr, method, initialStatus]
    );
    const orderId = orderRes.insertId;

    let paymentDetails;
    if (method === PAYMENT_METHODS.JPVM) {
      paymentDetails = await lockJpvmTokens({
        conn,
        buyerId,
        payeeId: product.seller_id,
        orderId,
        amountInr: totalInr,
        idempotencyKey,
        notes: `Product Order #${orderId}: ${product.title}`,
        ipAddress
      });
    } else {
      paymentDetails = await initiateDirectUpiPayment({
        conn,
        buyerId,
        payeeId: product.seller_id,
        orderId,
        amountInr: totalInr,
        note: `SwapX Order #${orderId}`,
        ipAddress
      });
    }

    return {
      orderId,
      productId: validProductId,
      productTitle: product.title,
      quantity: validQty,
      totalInr,
      paymentMethod: method,
      orderStatus: initialStatus,
      payment: paymentDetails
    };
  });
}

/**
 * Unified tutoring booking checkout supporting JPVM (locked escrow) or UPI (direct payment).
 */
async function bookTutoringSession({
  buyerId,
  sessionId,
  scheduledAt = null,
  paymentMethod,
  idempotencyKey = null,
  ipAddress = null
}) {
  const validSessionId = assertPositiveInt(sessionId, 'sessionId');
  const method = String(paymentMethod || '').toUpperCase();

  if (method !== PAYMENT_METHODS.JPVM && method !== PAYMENT_METHODS.UPI) {
    throw new AppError('paymentMethod must be JPVM or UPI', 400);
  }

  const scheduleDate = scheduledAt ? new Date(scheduledAt) : new Date(Date.now() + 24 * 60 * 60 * 1000);
  if (Number.isNaN(scheduleDate.getTime())) {
    throw new AppError('Invalid scheduledAt date', 400);
  }

  return withTransaction(async (conn) => {
    // Check idempotency before creating a duplicate tutoring booking
    if (method === PAYMENT_METHODS.JPVM && idempotencyKey) {
      const [existingTx] = await conn.execute(
        `SELECT t.*, tb.booking_id, tb.session_id, tb.scheduled_at, tb.total_inr, tb.booking_status, ts.subject
         FROM jpvm_transactions t
         LEFT JOIN tutoring_bookings tb ON tb.booking_id = t.booking_id
         LEFT JOIN tutoring_sessions ts ON ts.session_id = tb.session_id
         WHERE t.idempotency_key = ? LIMIT 1`,
        [idempotencyKey]
      );
      if (existingTx.length > 0) {
        const tx = existingTx[0];
        if (tx.sender_id !== buyerId) {
          throw new AppError('Idempotency key conflict', 409);
        }
        return {
          bookingId: tx.booking_id,
          sessionId: tx.session_id || validSessionId,
          subject: tx.subject,
          scheduledAt: tx.scheduled_at ? new Date(tx.scheduled_at).toISOString() : scheduleDate.toISOString(),
          totalInr: Number(tx.total_inr),
          paymentMethod: method,
          bookingStatus: tx.booking_status || tx.transaction_status,
          payment: {
            transaction: tx,
            idempotentReplay: true
          }
        };
      }
    }

    const [sessRows] = await conn.execute(
      `SELECT * FROM tutoring_sessions WHERE session_id = ? AND is_active = 1 FOR UPDATE`,
      [validSessionId]
    );

    if (!sessRows.length) {
      throw new AppError('Tutoring session not found or inactive', 404);
    }

    const session = sessRows[0];
    if (session.tutor_id === buyerId) {
      throw new AppError('You cannot book your own tutoring session', 400);
    }

    const totalInr = Number(session.hourly_rate_inr);
    const initialStatus = method === PAYMENT_METHODS.JPVM
      ? TRANSACTION_STATUS.AWAITING_DELIVERY
      : TRANSACTION_STATUS.PAYMENT_PENDING;

    const [bookingRes] = await conn.execute(
      `INSERT INTO tutoring_bookings (buyer_id, tutor_id, session_id, scheduled_at, total_inr, payment_method, booking_status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [buyerId, session.tutor_id, validSessionId, scheduleDate, totalInr, method, initialStatus]
    );
    const bookingId = bookingRes.insertId;

    let paymentDetails;
    if (method === PAYMENT_METHODS.JPVM) {
      paymentDetails = await lockJpvmTokens({
        conn,
        buyerId,
        payeeId: session.tutor_id,
        bookingId,
        amountInr: totalInr,
        idempotencyKey,
        notes: `Tutoring Booking #${bookingId}: ${session.subject}`,
        ipAddress
      });
    } else {
      paymentDetails = await initiateDirectUpiPayment({
        conn,
        buyerId,
        payeeId: session.tutor_id,
        bookingId,
        amountInr: totalInr,
        note: `SwapX Tutor #${bookingId}`,
        ipAddress
      });
    }

    return {
      bookingId,
      sessionId: validSessionId,
      subject: session.subject,
      scheduledAt: scheduleDate.toISOString(),
      totalInr,
      paymentMethod: method,
      bookingStatus: initialStatus,
      payment: paymentDetails
    };
  });
}

async function getUserOrdersAndBookings(userId) {
  const pool = getPool();

  const [orders] = await pool.execute(
    `SELECT o.*, p.title AS product_title,
            ub.name AS buyer_name, us.name AS seller_name,
            jt.transaction_id AS jpvm_transaction_id, jt.token_amount, jt.transaction_status AS jpvm_status,
            pr.payment_id, pr.payment_reference, pr.payment_status, pr.upi_id, pr.upi_uri
     FROM orders o
     JOIN products p ON p.product_id = o.product_id
     JOIN users ub ON ub.user_id = o.buyer_id
     JOIN users us ON us.user_id = o.seller_id
     LEFT JOIN jpvm_transactions jt ON jt.order_id = o.order_id AND jt.transaction_type = 'LOCK'
     LEFT JOIN payment_records pr ON pr.order_id = o.order_id
     WHERE o.buyer_id = ? OR o.seller_id = ?
     ORDER BY o.created_at DESC, o.order_id DESC`,
    [userId, userId]
  );

  const [bookings] = await pool.execute(
    `SELECT tb.*, ts.subject, ts.duration_minutes,
            ub.name AS buyer_name, ut.name AS tutor_name,
            jt.transaction_id AS jpvm_transaction_id, jt.token_amount, jt.transaction_status AS jpvm_status,
            pr.payment_id, pr.payment_reference, pr.payment_status, pr.upi_id, pr.upi_uri
     FROM tutoring_bookings tb
     JOIN tutoring_sessions ts ON ts.session_id = tb.session_id
     JOIN users ub ON ub.user_id = tb.buyer_id
     JOIN users ut ON ut.user_id = tb.tutor_id
     LEFT JOIN jpvm_transactions jt ON jt.booking_id = tb.booking_id AND jt.transaction_type = 'LOCK'
     LEFT JOIN payment_records pr ON pr.booking_id = tb.booking_id
     WHERE tb.buyer_id = ? OR tb.tutor_id = ?
     ORDER BY tb.created_at DESC, tb.booking_id DESC`,
    [userId, userId]
  );

  return { orders, bookings };
}

module.exports = {
  listProducts,
  createProduct,
  listTutoringSessions,
  createTutoringSession,
  purchaseProduct,
  bookTutoringSession,
  getUserOrdersAndBookings
};
