const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

// Configure test environment before loading app modules
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_jwt_secret_for_swapx_kletech_payment_system_2026';
process.env.JPVM_TOKENS_PER_INR = '4';
process.env.JPVM_MIN_PURCHASE_INR = '10';
process.env.JPVM_MAX_PURCHASE_INR = '50000';
process.env.PAYMENT_GATEWAY_PROVIDER = 'razorpay';
process.env.PAYMENT_GATEWAY_KEY_ID = 'rzp_test_swapx_123';
process.env.PAYMENT_GATEWAY_KEY_SECRET = 'rzp_test_secret_swapx_456';
process.env.PAYMENT_GATEWAY_WEBHOOK_SECRET = 'rzp_webhook_secret_swapx_789';

const { setPool } = require('../config/database');
const { createApp } = require('../app');
const { MockMysqlPool } = require('./mockMysqlPool');

const mockPool = new MockMysqlPool();
setPool(mockPool);

let server;
let baseUrl;

async function api(path, { method = 'GET', token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== null && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const data = await res.json();
  return { status: res.status, data };
}

function signGatewayPayment(gatewayOrderId, paymentGatewayReference) {
  return crypto
    .createHmac('sha256', process.env.PAYMENT_GATEWAY_KEY_SECRET)
    .update(`${gatewayOrderId}|${paymentGatewayReference}`)
    .digest('hex');
}

async function seedTestUsersAndCatalog() {
  mockPool.reset();

  // Register buyer, seller, tutor via API
  const buyerReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Aarav Buyer',
      email: 'aarav.buyer@kletech.ac.in',
      password: 'Password123',
      role: 'buyer',
      usn: '01FE22BCS101'
    }
  });
  const sellerReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Sneha Seller',
      email: 'sneha.seller@kletech.ac.in',
      password: 'Password123',
      role: 'seller',
      usn: '01FE22BCS102'
    }
  });
  const tutorReg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Rohan Tutor',
      email: 'rohan.tutor@kletech.ac.in',
      password: 'Password123',
      role: 'tutor',
      usn: '01FE21BCS045'
    }
  });

  // Insert admin directly into DB (public registration disallows admin role)
  const adminHash = await bcrypt.hash('AdminPass123', 10);
  await mockPool.execute(
    `INSERT INTO users (name, email, password_hash, role, usn) VALUES (?, ?, ?, ?, ?)`,
    ['SwapX Admin', 'admin@kletech.ac.in', adminHash, 'admin', 'ADMIN001']
  );
  const adminLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@kletech.ac.in', password: 'AdminPass123' }
  });

  const buyer = { ...buyerReg.data.data.user, token: buyerReg.data.data.token };
  const seller = { ...sellerReg.data.data.user, token: sellerReg.data.data.token };
  const tutor = { ...tutorReg.data.data.user, token: tutorReg.data.data.token };
  const admin = { ...adminLogin.data.data.user, token: adminLogin.data.data.token };

  // Create product (₹250 = 1,000 JPVM) and tutoring session (₹100 = 400 JPVM)
  const prodRes = await api('/api/marketplace/products', {
    method: 'POST',
    token: seller.token,
    body: {
      title: 'Engineering Drafter Kit',
      description: 'KLE Tech 1st year kit',
      priceInr: 250,
      category: 'Academics',
      stock: 5
    }
  });

  const sessRes = await api('/api/marketplace/tutoring', {
    method: 'POST',
    token: tutor.token,
    body: {
      subject: 'Data Structures & Algorithms',
      description: '1-on-1 exam prep',
      hourlyRateInr: 100,
      durationMinutes: 60
    }
  });

  return {
    buyer,
    seller,
    tutor,
    admin,
    product: prodRes.data.data,
    session: sessRes.data.data
  };
}

async function purchaseAndVerifyJpvm(userToken, moneyAmount, suffix = '1') {
  const initRes = await api('/api/jpvm/purchase', {
    method: 'POST',
    token: userToken,
    body: { moneyAmount, idempotencyKey: `idem_pur_${suffix}_${Date.now()}_${Math.random()}` }
  });
  assert.equal(initRes.status, 201);
  const { gateway_order_id: gatewayOrderId } = initRes.data.data.purchase;
  const paymentGatewayReference = `pay_gw_${suffix}_${Date.now()}_${Math.random()}`;
  const gatewaySignature = signGatewayPayment(gatewayOrderId, paymentGatewayReference);

  const verifyRes = await api('/api/jpvm/payment/verify', {
    method: 'POST',
    token: userToken,
    body: { gatewayOrderId, paymentGatewayReference, gatewaySignature }
  });
  assert.equal(verifyRes.status, 200);
  return verifyRes.data.data.purchase;
}

describe('SwapX JPVM Token & Unified Payment Backend (All 24 Scenarios)', () => {
  before(async () => {
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  let ctx;
  beforeEach(async () => {
    ctx = await seedTestUsersAndCatalog();
  });

  it('1-3. Buyer, Seller, and Tutor can all purchase JPVM tokens (₹1 = 4 JPVM)', async () => {
    // 1. Buyer purchases ₹500 -> 2000 JPVM
    const buyerPur = await purchaseAndVerifyJpvm(ctx.buyer.token, 500, 'buyer');
    assert.equal(buyerPur.token_amount, 2000);

    // 2. Seller purchases ₹100 -> 400 JPVM
    const sellerPur = await purchaseAndVerifyJpvm(ctx.seller.token, 100, 'seller');
    assert.equal(sellerPur.token_amount, 400);

    // 3. Tutor purchases ₹50 -> 200 JPVM
    const tutorPur = await purchaseAndVerifyJpvm(ctx.tutor.token, 50, 'tutor');
    assert.equal(tutorPur.token_amount, 200);

    const [bw, sw, tw] = await Promise.all([
      api('/api/wallet/balance', { token: ctx.buyer.token }),
      api('/api/wallet/balance', { token: ctx.seller.token }),
      api('/api/wallet/balance', { token: ctx.tutor.token })
    ]);

    assert.equal(bw.data.data.available_balance, 2000);
    assert.equal(sw.data.data.available_balance, 400);
    assert.equal(tw.data.data.available_balance, 200);
  });

  it('4, 9, 15. Buyer purchases product using JPVM, confirms receipt, Seller receives released JPVM', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 500, 'b1'); // 2000 JPVM

    // 4. Buyer purchases product (₹250 = 1000 JPVM)
    const createRes = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM' }
    });
    assert.equal(createRes.status, 201);
    const txId = createRes.data.data.payment.transaction.transaction_id;
    assert.equal(createRes.data.data.payment.transaction.token_amount, 1000);
    assert.equal(createRes.data.data.payment.transaction.transaction_status, 'AWAITING_DELIVERY');

    // Buyer has 1000 available, 1000 locked; Seller still has 0
    const bwMid = await api('/api/wallet/balance', { token: ctx.buyer.token });
    const swMid = await api('/api/wallet/balance', { token: ctx.seller.token });
    assert.equal(bwMid.data.data.available_balance, 1000);
    assert.equal(bwMid.data.data.locked_balance, 1000);
    assert.equal(swMid.data.data.available_balance, 0);

    // Seller marks delivered
    const delivRes = await api(`/api/transactions/${txId}/deliver`, {
      method: 'POST',
      token: ctx.seller.token
    });
    assert.equal(delivRes.status, 200);
    assert.equal(delivRes.data.data.transactionStatus, 'AWAITING_BUYER_CONFIRMATION');

    // 15. Buyer confirms product receipt -> 9. Seller receives released JPVM
    const confRes = await api(`/api/transactions/${txId}/confirm`, {
      method: 'POST',
      token: ctx.buyer.token
    });
    assert.equal(confRes.status, 200);
    assert.equal(confRes.data.data.transactionStatus, 'COMPLETED');
    assert.equal(confRes.data.data.releasedTokens, 1000);

    const bwEnd = await api('/api/wallet/balance', { token: ctx.buyer.token });
    const swEnd = await api('/api/wallet/balance', { token: ctx.seller.token });
    assert.equal(bwEnd.data.data.available_balance, 1000);
    assert.equal(bwEnd.data.data.locked_balance, 0);
    assert.equal(swEnd.data.data.available_balance, 1000);
  });

  it('5, 10, 16. Buyer books tutor using JPVM, confirms completion, Tutor receives released JPVM', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 250, 'b2'); // 1000 JPVM

    // 5. Book tutor (₹100 = 400 JPVM)
    const bookRes = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'tutoring', itemId: ctx.session.session_id, paymentMethod: 'JPVM' }
    });
    assert.equal(bookRes.status, 201);
    const txId = bookRes.data.data.payment.transaction.transaction_id;
    assert.equal(bookRes.data.data.payment.transaction.token_amount, 400);

    // 16. Buyer confirms tutoring completion -> 10. Tutor receives released JPVM
    const confRes = await api(`/api/transactions/${txId}/confirm`, {
      method: 'POST',
      token: ctx.buyer.token
    });
    assert.equal(confRes.status, 200);
    assert.equal(confRes.data.data.transactionStatus, 'COMPLETED');

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    const tw = await api('/api/wallet/balance', { token: ctx.tutor.token });
    assert.equal(bw.data.data.available_balance, 600);
    assert.equal(bw.data.data.locked_balance, 0);
    assert.equal(tw.data.data.available_balance, 400);
  });

  it('6, 7, 8. Normal UPI product purchase, tutoring booking, and automatic QR code generation', async () => {
    // Register UPI IDs for Seller and Tutor
    const sellerUpi = await api('/api/payment/upi/details', {
      method: 'POST',
      token: ctx.seller.token,
      body: { upiId: 'sneha.kulkarni@okicici', payeeName: 'Sneha Kulkarni' }
    });
    assert.equal(sellerUpi.status, 200);
    assert.match(sellerUpi.data.data.qrDataUrl, /^data:image\/png;base64,/);

    const tutorUpi = await api('/api/payment/upi/details', {
      method: 'POST',
      token: ctx.tutor.token,
      body: { upiId: 'rohan.tutor@oksbi', payeeName: 'Rohan Deshmukh' }
    });
    assert.equal(tutorUpi.status, 200);

    // 8. Standalone QR generation from registered UPI ID
    const qrRes = await api('/api/payment/upi/generate-qr', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { payeeId: ctx.seller.user_id, amountInr: 250, transactionRef: 'TESTREF001', note: 'SwapX Test' }
    });
    assert.equal(qrRes.status, 200);
    assert.ok(qrRes.data.data.upiUri.includes('pa=sneha.kulkarni%40okicici'));
    assert.ok(qrRes.data.data.upiUri.includes('am=250.00'));
    assert.match(qrRes.data.data.qrDataUrl, /^data:image\/png;base64,/);

    // 6. Buyer purchases product using normal UPI (no escrow held)
    const prodUpi = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'UPI' }
    });
    assert.equal(prodUpi.status, 201);
    assert.equal(prodUpi.data.data.payment.escrowHeld, false);
    assert.equal(prodUpi.data.data.payment.paymentStatus, 'PAYMENT_PENDING');

    // Buyer submits UTR -> marked PAYMENT_VERIFICATION_PENDING (never falsely PAYMENT_COMPLETED)
    const subRes = await api('/api/payment/upi/submit-reference', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { paymentId: prodUpi.data.data.payment.paymentId, providerReference: 'UTR123456789' }
    });
    assert.equal(subRes.status, 200);
    assert.equal(subRes.data.data.paymentStatus, 'PAYMENT_VERIFICATION_PENDING');

    // Payee verifies UPI receipt -> PAYMENT_COMPLETED
    const verUpi = await api('/api/payment/upi/verify', {
      method: 'POST',
      token: ctx.seller.token,
      body: { paymentId: prodUpi.data.data.payment.paymentId }
    });
    assert.equal(verUpi.status, 200);
    assert.equal(verUpi.data.data.paymentStatus, 'PAYMENT_COMPLETED');

    // Buyer confirms product receipt -> COMPLETED
    const compUpi = await api(`/api/payment/upi/${prodUpi.data.data.payment.paymentId}/confirm`, {
      method: 'POST',
      token: ctx.buyer.token
    });
    assert.equal(compUpi.status, 200);
    assert.equal(compUpi.data.data.paymentStatus, 'COMPLETED');

    // 7. Buyer books tutor using normal UPI
    const tutorBookUpi = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'tutoring', itemId: ctx.session.session_id, paymentMethod: 'UPI' }
    });
    assert.equal(tutorBookUpi.status, 201);
    assert.equal(tutorBookUpi.data.data.payment.escrowHeld, false);
    assert.ok(tutorBookUpi.data.data.payment.upiUri.includes('rohan.tutor%40oksbi'));
  });

  it('11. Insufficient token balance is rejected without mutating wallet', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 50, 'b_low'); // 200 JPVM, product needs 1000 JPVM

    const res = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM' }
    });
    assert.equal(res.status, 400);
    assert.equal(res.data.code, 'INSUFFICIENT_JPVM_BALANCE');

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    assert.equal(bw.data.data.available_balance, 200);
    assert.equal(bw.data.data.locked_balance, 0);
  });

  it('12. Duplicate token purchase request & duplicate gateway verification do not double-credit', async () => {
    const key = 'idem_dup_purchase_001';
    const p1 = await api('/api/jpvm/purchase', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { moneyAmount: 100, idempotencyKey: key }
    });
    const p2 = await api('/api/jpvm/purchase', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { moneyAmount: 100, idempotencyKey: key }
    });
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 200);
    assert.equal(p2.data.data.idempotentReplay, true);
    assert.equal(p1.data.data.purchase.purchase_id, p2.data.data.purchase.purchase_id);

    const orderId = p1.data.data.purchase.gateway_order_id;
    const gwRef = 'pay_dup_ref_001';
    const sig = signGatewayPayment(orderId, gwRef);

    const v1 = await api('/api/jpvm/payment/verify', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { gatewayOrderId: orderId, paymentGatewayReference: gwRef, gatewaySignature: sig }
    });
    const v2 = await api('/api/jpvm/payment/verify', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { gatewayOrderId: orderId, paymentGatewayReference: gwRef, gatewaySignature: sig }
    });
    assert.equal(v1.status, 200);
    assert.equal(v1.data.data.alreadyVerified, false);
    assert.equal(v2.status, 200);
    assert.equal(v2.data.data.alreadyVerified, true);

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    assert.equal(bw.data.data.available_balance, 400); // Credited only once
  });

  it('13. Duplicate token deduction is prevented by idempotency key', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 500, 'b_dup_deduct'); // 2000 JPVM
    const key = 'idem_dup_order_001';

    const o1 = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM', idempotencyKey: key }
    });
    const o2 = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM', idempotencyKey: key }
    });

    assert.equal(o1.status, 201);
    assert.equal(o2.data.data.payment.idempotentReplay, true);

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    assert.equal(bw.data.data.available_balance, 1000);
    assert.equal(bw.data.data.locked_balance, 1000);
  });

  it('14. Duplicate token release is rejected', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 500, 'b_dup_rel');
    const createRes = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM' }
    });
    const txId = createRes.data.data.payment.transaction.transaction_id;

    const c1 = await api(`/api/transactions/${txId}/confirm`, { method: 'POST', token: ctx.buyer.token });
    const c2 = await api(`/api/transactions/${txId}/confirm`, { method: 'POST', token: ctx.buyer.token });
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 409);
    assert.equal(c2.data.code, 'DUPLICATE_RELEASE');

    const sw = await api('/api/wallet/balance', { token: ctx.seller.token });
    assert.equal(sw.data.data.available_balance, 1000);
  });

  it('17-18. Buyer raises dispute (locks tokens & blocks release); Admin resolves dispute', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 500, 'b_disp');
    const createRes = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM' }
    });
    const txId = createRes.data.data.payment.transaction.transaction_id;

    // 17. Buyer raises dispute
    const dispRes = await api('/api/disputes/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { transactionId: txId, reason: 'Item damaged on delivery' }
    });
    assert.equal(dispRes.status, 201);
    const disputeId = dispRes.data.data.dispute_id;

    // Automatic release is disabled while DISPUTED
    const blockedRelease = await api(`/api/transactions/${txId}/confirm`, {
      method: 'POST',
      token: ctx.buyer.token
    });
    assert.equal(blockedRelease.status, 400);
    assert.equal(blockedRelease.data.code, 'TRANSACTION_DISPUTED');

    // Non-admin cannot resolve dispute
    const nonAdminResolve = await api(`/api/admin/disputes/${disputeId}/resolve`, {
      method: 'POST',
      token: ctx.buyer.token,
      body: { decision: 'REFUND', resolutionNote: 'Self refund attempt' }
    });
    assert.equal(nonAdminResolve.status, 403);

    // 18. Admin resolves dispute with REFUND
    const adminResolve = await api(`/api/admin/disputes/${disputeId}/resolve`, {
      method: 'POST',
      token: ctx.admin.token,
      body: { decision: 'REFUND', resolutionNote: 'Verified damage evidence, refunding buyer' }
    });
    assert.equal(adminResolve.status, 200);
    assert.equal(adminResolve.data.data.dispute_status, 'RESOLVED_REFUND');
    assert.equal(adminResolve.data.data.resolved_by, ctx.admin.user_id);

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    assert.equal(bw.data.data.available_balance, 2000);
    assert.equal(bw.data.data.locked_balance, 0);
  });

  it('19-20. Cancelled JPVM transaction refunds locked tokens; completed transaction cannot be cancelled', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 500, 'b_cancel');
    const createRes = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM' }
    });
    const txId = createRes.data.data.payment.transaction.transaction_id;

    // 19 & 20. Cancel pending JPVM transaction -> refunds 1000 locked JPVM
    const cancelRes = await api(`/api/transactions/${txId}/cancel`, {
      method: 'POST',
      token: ctx.buyer.token,
      body: { reason: 'Changed mind before delivery' }
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.data.transactionStatus, 'REFUNDED');
    assert.equal(cancelRes.data.data.refundedTokens, 1000);

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    assert.equal(bw.data.data.available_balance, 2000);
    assert.equal(bw.data.data.locked_balance, 0);

    // Completed transaction cannot be cancelled
    const o2 = await api('/api/transactions/create', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { itemType: 'tutoring', itemId: ctx.session.session_id, paymentMethod: 'JPVM' }
    });
    const tx2Id = o2.data.data.payment.transaction.transaction_id;
    await api(`/api/transactions/${tx2Id}/confirm`, { method: 'POST', token: ctx.buyer.token });

    const cancelCompleted = await api(`/api/transactions/${tx2Id}/cancel`, {
      method: 'POST',
      token: ctx.buyer.token
    });
    assert.equal(cancelCompleted.status, 400);
    assert.equal(cancelCompleted.data.code, 'CANNOT_CANCEL_COMPLETED');
  });

  it('21. Unauthorized wallet modification and unauthorized admin access are blocked', async () => {
    const unauthWallet = await api('/api/wallet');
    assert.equal(unauthWallet.status, 401);

    const directModify = await api('/api/wallet/balance', {
      method: 'PUT',
      token: ctx.buyer.token,
      body: { available_balance: 999999 }
    });
    assert.equal(directModify.status, 404);

    const adminAttempt = await api('/api/admin/wallets', { token: ctx.buyer.token });
    assert.equal(adminAttempt.status, 403);
  });

  it('22. Payment gateway verification failure does not credit tokens', async () => {
    const initRes = await api('/api/jpvm/purchase', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { moneyAmount: 100 }
    });
    const orderId = initRes.data.data.purchase.gateway_order_id;

    const badVerify = await api('/api/jpvm/payment/verify', {
      method: 'POST',
      token: ctx.buyer.token,
      body: {
        gatewayOrderId: orderId,
        paymentGatewayReference: 'pay_forged_123',
        gatewaySignature: '0'.repeat(64)
      }
    });
    assert.equal(badVerify.status, 400);
    assert.equal(badVerify.data.code, 'INVALID_GATEWAY_SIGNATURE');

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    assert.equal(bw.data.data.available_balance, 0);
  });

  it('23. Invalid UPI ID is rejected', async () => {
    const res = await api('/api/payment/upi/details', {
      method: 'POST',
      token: ctx.seller.token,
      body: { upiId: 'invalid-upi-without-at', payeeName: 'Sneha' }
    });
    assert.equal(res.status, 400);
  });

  it('24. Concurrent wallet transactions cannot overspend available balance', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 250, 'b_conc'); // Exactly 1000 JPVM (enough for 1 product, not 2)

    // Fire 2 concurrent JPVM product purchases at the exact same time
    const [r1, r2] = await Promise.all([
      api('/api/transactions/create', {
        method: 'POST',
        token: ctx.buyer.token,
        body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM' }
      }),
      api('/api/transactions/create', {
        method: 'POST',
        token: ctx.buyer.token,
        body: { itemType: 'product', itemId: ctx.product.product_id, quantity: 1, paymentMethod: 'JPVM' }
      })
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 400]);

    const bw = await api('/api/wallet/balance', { token: ctx.buyer.token });
    assert.equal(bw.data.data.available_balance, 0);
    assert.equal(bw.data.data.locked_balance, 1000);
  });

  it('Extra: JPVM peer transfer, wallet history filters, and admin audit logs work accurately', async () => {
    await purchaseAndVerifyJpvm(ctx.buyer.token, 100, 'b_xfer'); // 400 JPVM

    const xferRes = await api('/api/jpvm/transfer', {
      method: 'POST',
      token: ctx.buyer.token,
      body: { receiverId: ctx.tutor.user_id, tokenAmount: 150, notes: 'Tip for extra help' }
    });
    assert.equal(xferRes.status, 201);

    const bw = await api('/api/wallet', { token: ctx.buyer.token });
    assert.equal(bw.data.data.availableBalance, 250);
    assert.equal(bw.data.data.totalPurchased, 400);
    assert.equal(bw.data.data.totalSpent, 150);

    const tw = await api('/api/wallet', { token: ctx.tutor.token });
    assert.equal(tw.data.data.availableBalance, 150);
    assert.equal(tw.data.data.totalReceived, 150);

    const logsRes = await api('/api/admin/logs', { token: ctx.admin.token });
    assert.equal(logsRes.status, 200);
    assert.ok(logsRes.data.data.length >= 2);
  });
});
