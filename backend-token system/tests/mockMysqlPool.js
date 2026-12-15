/**
 * In-memory transactional MySQL mock pool for SwapX backend integration tests.
 * Supports atomic beginTransaction/commit/rollback, row-level mutexes for
 * concurrency testing, UNIQUE constraints, and CHECK constraints.
 */
class MockMysqlPool {
  constructor() {
    this.reset();
    this._txLock = Promise.resolve();
  }

  reset() {
    this.tables = {
      users: [],
      products: [],
      tutoring_sessions: [],
      orders: [],
      tutoring_bookings: [],
      jpvm_wallets: [],
      jpvm_purchases: [],
      jpvm_transactions: [],
      payment_records: [],
      user_payment_details: [],
      disputes: [],
      transaction_logs: []
    };
    this.autoInc = {
      users: 1,
      products: 1,
      tutoring_sessions: 1,
      orders: 1,
      tutoring_bookings: 1,
      jpvm_wallets: 1,
      jpvm_purchases: 1,
      jpvm_transactions: 1,
      payment_records: 1,
      user_payment_details: 1,
      disputes: 1,
      transaction_logs: 1
    };
  }

  _cloneTables() {
    return JSON.parse(JSON.stringify(this.tables));
  }

  _cloneAutoInc() {
    return { ...this.autoInc };
  }

  async execute(sql, params = []) {
    return this._runQuery(this.tables, this.autoInc, sql, params);
  }

  async query(sql, params = []) {
    return this.execute(sql, params);
  }

  async getConnection() {
    const pool = this;
    let inTx = false;
    let snapshotTables = null;
    let snapshotAutoInc = null;
    let releaseLock = null;

    return {
      async beginTransaction() {
        // Serialize transactions that acquire row locks (simulates InnoDB row-level serialization)
        let prev = pool._txLock;
        let resolver;
        pool._txLock = new Promise((r) => {
          resolver = r;
        });
        await prev;
        releaseLock = resolver;
        inTx = true;
        snapshotTables = pool._cloneTables();
        snapshotAutoInc = pool._cloneAutoInc();
      },
      async commit() {
        if (inTx) {
          pool.tables = snapshotTables;
          pool.autoInc = snapshotAutoInc;
          inTx = false;
          snapshotTables = null;
          snapshotAutoInc = null;
          if (releaseLock) {
            const r = releaseLock;
            releaseLock = null;
            r();
          }
        }
      },
      async rollback() {
        if (inTx) {
          inTx = false;
          snapshotTables = null;
          snapshotAutoInc = null;
          if (releaseLock) {
            const r = releaseLock;
            releaseLock = null;
            r();
          }
        }
      },
      release() {
        if (inTx) {
          inTx = false;
          snapshotTables = null;
          snapshotAutoInc = null;
        }
        if (releaseLock) {
          const r = releaseLock;
          releaseLock = null;
          r();
        }
      },
      async execute(sql, params = []) {
        const targetTables = inTx ? snapshotTables : pool.tables;
        const targetAutoInc = inTx ? snapshotAutoInc : pool.autoInc;
        return pool._runQuery(targetTables, targetAutoInc, sql, params);
      },
      async query(sql, params = []) {
        return this.execute(sql, params);
      }
    };
  }

  _dupError(msg) {
    const err = new Error(msg);
    err.code = 'ER_DUP_ENTRY';
    return err;
  }

  _runQuery(db, inc, rawSql, params = []) {
    const sql = rawSql.replace(/\s+/g, ' ').trim();
    const upper = sql.toUpperCase();
    const now = new Date().toISOString();

    if (upper === 'SELECT 1') {
      return [[{ 1: 1 }], []];
    }

    // --- USERS ---
    if (upper.startsWith('SELECT USER_ID FROM USERS WHERE EMAIL = ?')) {
      const rows = db.users.filter((u) => u.email === params[0]).map((u) => ({ user_id: u.user_id }));
      return [rows, []];
    }
    if (upper.startsWith('SELECT USER_ID, NAME, EMAIL, PASSWORD_HASH, ROLE, USN, IS_ACTIVE FROM USERS WHERE EMAIL = ?')) {
      const rows = db.users.filter((u) => u.email === params[0]);
      return [rows, []];
    }
    if (upper.startsWith('SELECT USER_ID, NAME, EMAIL, ROLE, USN, CREATED_AT FROM USERS WHERE USER_ID = ?')) {
      const rows = db.users.filter((u) => u.user_id === Number(params[0]));
      return [rows, []];
    }
    if (upper.startsWith('SELECT USER_ID FROM USERS WHERE USER_ID = ? AND IS_ACTIVE = 1')) {
      const rows = db.users.filter((u) => u.user_id === Number(params[0]) && u.is_active === 1);
      return [rows, []];
    }
    if (upper.startsWith('INSERT INTO USERS')) {
      if (db.users.some((u) => u.email === params[1])) {
        throw this._dupError('Duplicate email');
      }
      const user_id = inc.users++;
      db.users.push({
        user_id,
        name: params[0],
        email: params[1],
        password_hash: params[2],
        role: params[3],
        usn: params[4],
        is_active: 1,
        created_at: now,
        updated_at: now
      });
      return [{ insertId: user_id }, []];
    }

    // --- WALLETS ---
    if (upper.startsWith('INSERT IGNORE INTO JPVM_WALLETS')) {
      const uid = Number(params[0]);
      if (!db.jpvm_wallets.some((w) => w.user_id === uid)) {
        db.jpvm_wallets.push({
          wallet_id: inc.jpvm_wallets++,
          user_id: uid,
          available_balance: 0,
          locked_balance: 0,
          created_at: now,
          updated_at: now
        });
      }
      return [{ affectedRows: 1 }, []];
    }
    if (upper.includes('FROM JPVM_WALLETS') && upper.includes('WHERE USER_ID IN')) {
      const ids = params.map(Number);
      const rows = db.jpvm_wallets
        .filter((w) => ids.includes(w.user_id))
        .sort((a, b) => a.user_id - b.user_id);
      return [rows, []];
    }
    if (upper.includes('FROM JPVM_WALLETS') && upper.includes('WHERE USER_ID = ?')) {
      const uid = Number(params[0]);
      const rows = db.jpvm_wallets.filter((w) => w.user_id === uid);
      return [rows, []];
    }
    if (upper.startsWith('UPDATE JPVM_WALLETS SET AVAILABLE_BALANCE = AVAILABLE_BALANCE + ? WHERE USER_ID = ?')) {
      const [amt, uid] = [Number(params[0]), Number(params[1])];
      const w = db.jpvm_wallets.find((x) => x.user_id === uid);
      w.available_balance += amt;
      w.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE JPVM_WALLETS SET AVAILABLE_BALANCE = AVAILABLE_BALANCE - ? WHERE USER_ID = ?')) {
      const [amt, uid] = [Number(params[0]), Number(params[1])];
      const w = db.jpvm_wallets.find((x) => x.user_id === uid);
      if (w.available_balance - amt < 0) throw new Error('CHECK constraint chk_wallet_available violated');
      w.available_balance -= amt;
      w.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE JPVM_WALLETS SET AVAILABLE_BALANCE = AVAILABLE_BALANCE - ?, LOCKED_BALANCE = LOCKED_BALANCE + ? WHERE USER_ID = ?')) {
      const [amt1, amt2, uid] = [Number(params[0]), Number(params[1]), Number(params[2])];
      const w = db.jpvm_wallets.find((x) => x.user_id === uid);
      if (w.available_balance - amt1 < 0) throw new Error('CHECK constraint chk_wallet_available violated');
      w.available_balance -= amt1;
      w.locked_balance += amt2;
      w.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE JPVM_WALLETS SET LOCKED_BALANCE = LOCKED_BALANCE - ? WHERE USER_ID = ?')) {
      const [amt, uid] = [Number(params[0]), Number(params[1])];
      const w = db.jpvm_wallets.find((x) => x.user_id === uid);
      if (w.locked_balance - amt < 0) throw new Error('CHECK constraint chk_wallet_locked violated');
      w.locked_balance -= amt;
      w.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE JPVM_WALLETS SET LOCKED_BALANCE = LOCKED_BALANCE - ?, AVAILABLE_BALANCE = AVAILABLE_BALANCE + ? WHERE USER_ID = ?')) {
      const [amt1, amt2, uid] = [Number(params[0]), Number(params[1]), Number(params[2])];
      const w = db.jpvm_wallets.find((x) => x.user_id === uid);
      if (w.locked_balance - amt1 < 0) throw new Error('CHECK constraint chk_wallet_locked violated');
      w.locked_balance -= amt1;
      w.available_balance += amt2;
      w.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.includes('FROM USERS U LEFT JOIN JPVM_WALLETS W')) {
      const rows = db.users
        .slice()
        .sort((a, b) => a.user_id - b.user_id)
        .map((u) => {
          const w = db.jpvm_wallets.find((x) => x.user_id === u.user_id);
          return {
            user_id: u.user_id,
            name: u.name,
            email: u.email,
            role: u.role,
            usn: u.usn,
            wallet_id: w ? w.wallet_id : 0,
            available_balance: w ? w.available_balance : 0,
            locked_balance: w ? w.locked_balance : 0,
            updated_at: w ? w.updated_at : null
          };
        });
      return [rows, []];
    }

    // --- JPVM PURCHASES ---
    if (upper.includes('AS TOTAL_PURCHASED FROM JPVM_PURCHASES')) {
      const uid = Number(params[0]);
      const sum = db.jpvm_purchases
        .filter((p) => p.user_id === uid && p.payment_status === 'VERIFIED')
        .reduce((acc, p) => acc + Number(p.token_amount), 0);
      return [[{ total_purchased: sum }], []];
    }
    if (upper.startsWith('SELECT * FROM JPVM_PURCHASES WHERE IDEMPOTENCY_KEY = ?')) {
      return [db.jpvm_purchases.filter((p) => p.idempotency_key === params[0]), []];
    }
    if (upper.startsWith('SELECT * FROM JPVM_PURCHASES WHERE GATEWAY_ORDER_ID = ?')) {
      return [db.jpvm_purchases.filter((p) => p.gateway_order_id === params[0]), []];
    }
    if (upper.startsWith('SELECT * FROM JPVM_PURCHASES WHERE PURCHASE_ID = ?')) {
      return [db.jpvm_purchases.filter((p) => p.purchase_id === Number(params[0])), []];
    }
    if (upper.startsWith('SELECT PURCHASE_ID FROM JPVM_PURCHASES WHERE PAYMENT_GATEWAY_REFERENCE = ?')) {
      return [
        db.jpvm_purchases.filter(
          (p) => p.payment_gateway_reference === params[0] && p.purchase_id !== Number(params[1])
        ),
        []
      ];
    }
    if (upper.includes('FROM JPVM_PURCHASES WHERE USER_ID = ?')) {
      const rows = db.jpvm_purchases
        .filter((p) => p.user_id === Number(params[0]))
        .sort((a, b) => b.purchase_id - a.purchase_id);
      return [rows, []];
    }
    if (upper.includes('FROM JPVM_PURCHASES JP JOIN USERS U')) {
      const rows = db.jpvm_purchases
        .map((jp) => {
          const u = db.users.find((x) => x.user_id === jp.user_id);
          return { ...jp, user_name: u?.name, user_email: u?.email };
        })
        .sort((a, b) => b.purchase_id - a.purchase_id);
      return [rows, []];
    }
    if (upper.startsWith('INSERT INTO JPVM_PURCHASES')) {
      if (db.jpvm_purchases.some((p) => p.idempotency_key === params[5])) {
        throw this._dupError('Duplicate idempotency_key');
      }
      const purchase_id = inc.jpvm_purchases++;
      db.jpvm_purchases.push({
        purchase_id,
        user_id: Number(params[0]),
        money_amount: Number(params[1]),
        token_amount: Number(params[2]),
        conversion_rate: Number(params[3]),
        gateway_order_id: params[4],
        payment_gateway_reference: null,
        idempotency_key: params[5],
        payment_status: 'CREATED',
        gateway_payload: null,
        created_at: now,
        updated_at: now
      });
      return [{ insertId: purchase_id }, []];
    }
    if (upper.startsWith('UPDATE JPVM_PURCHASES SET PAYMENT_STATUS = \'VERIFIED\'')) {
      const [ref, payload, id] = [params[0], params[1], Number(params[2])];
      if (ref && db.jpvm_purchases.some((p) => p.payment_gateway_reference === ref && p.purchase_id !== id)) {
        throw this._dupError('Duplicate payment_gateway_reference');
      }
      const p = db.jpvm_purchases.find((x) => x.purchase_id === id);
      p.payment_status = 'VERIFIED';
      p.payment_gateway_reference = ref;
      p.gateway_payload = payload;
      p.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }

    // --- JPVM TRANSACTIONS ---
    if (upper.includes('AS TOTAL_RECEIVED FROM JPVM_TRANSACTIONS')) {
      const uid = Number(params[0]);
      const sum = db.jpvm_transactions
        .filter(
          (t) =>
            t.receiver_id === uid &&
            t.transaction_status === 'COMPLETED' &&
            ['LOCK', 'RELEASE', 'TRANSFER'].includes(t.transaction_type)
        )
        .reduce((acc, t) => acc + Number(t.token_amount), 0);
      return [[{ total_received: sum }], []];
    }
    if (upper.includes('AS TOTAL_SPENT FROM JPVM_TRANSACTIONS')) {
      const uid = Number(params[0]);
      const sum = db.jpvm_transactions
        .filter(
          (t) =>
            t.sender_id === uid &&
            ['AWAITING_DELIVERY', 'AWAITING_BUYER_CONFIRMATION', 'COMPLETED', 'DISPUTED'].includes(
              t.transaction_status
            ) &&
            ['LOCK', 'TRANSFER'].includes(t.transaction_type)
        )
        .reduce((acc, t) => acc + Number(t.token_amount), 0);
      return [[{ total_spent: sum }], []];
    }
    if (upper.startsWith('SELECT * FROM JPVM_TRANSACTIONS WHERE IDEMPOTENCY_KEY = ?')) {
      return [db.jpvm_transactions.filter((t) => t.idempotency_key === params[0]), []];
    }
    if (upper.startsWith('SELECT * FROM JPVM_TRANSACTIONS WHERE TRANSACTION_ID = ?')) {
      return [db.jpvm_transactions.filter((t) => t.transaction_id === Number(params[0])), []];
    }
    if (upper.includes('FROM JPVM_TRANSACTIONS T') && upper.includes('WHERE T.IDEMPOTENCY_KEY = ?')) {
      const rows = db.jpvm_transactions
        .filter((t) => t.idempotency_key === params[0])
        .map((t) => {
          const o = db.orders.find((x) => x.order_id === t.order_id);
          const p = o ? db.products.find((x) => x.product_id === o.product_id) : null;
          const tb = db.tutoring_bookings.find((x) => x.booking_id === t.booking_id);
          const ts = tb ? db.tutoring_sessions.find((x) => x.session_id === tb.session_id) : null;
          return {
            ...t,
            product_id: o?.product_id,
            quantity: o?.quantity,
            total_inr: o?.total_inr ?? tb?.total_inr,
            order_status: o?.order_status,
            product_title: p?.title,
            session_id: tb?.session_id,
            scheduled_at: tb?.scheduled_at,
            booking_status: tb?.booking_status,
            subject: ts?.subject
          };
        });
      return [rows, []];
    }
    if (upper.includes('FROM JPVM_TRANSACTIONS T') && upper.includes('WHERE T.TRANSACTION_ID = ?')) {
      const rows = db.jpvm_transactions
        .filter((t) => t.transaction_id === Number(params[0]))
        .map((t) => this._enrichTx(db, t));
      return [rows, []];
    }
    if (upper.includes('FROM JPVM_TRANSACTIONS T') && upper.includes('ORDER BY T.CREATED_AT DESC')) {
      let filtered = db.jpvm_transactions.slice();
      if (upper.includes('T.RECEIVER_ID = ? AND T.TRANSACTION_TYPE = "PURCHASE"')) {
        const uid = Number(params[0]);
        filtered = filtered.filter((t) => t.receiver_id === uid && t.transaction_type === 'PURCHASE');
      } else if (upper.includes('T.SENDER_ID = ? AND T.TRANSACTION_TYPE IN ("LOCK", "TRANSFER")')) {
        const uid = Number(params[0]);
        filtered = filtered.filter((t) => t.sender_id === uid && ['LOCK', 'TRANSFER'].includes(t.transaction_type));
      } else if (upper.includes('T.RECEIVER_ID = ? AND T.TRANSACTION_STATUS = "COMPLETED"')) {
        const uid = Number(params[0]);
        filtered = filtered.filter(
          (t) =>
            t.receiver_id === uid &&
            t.transaction_status === 'COMPLETED' &&
            ['LOCK', 'RELEASE', 'TRANSFER'].includes(t.transaction_type)
        );
      } else if (upper.includes('T.TRANSACTION_STATUS IN ("AWAITING_DELIVERY"')) {
        const uid = Number(params[0]);
        filtered = filtered.filter(
          (t) =>
            (t.sender_id === uid || t.receiver_id === uid) &&
            ['AWAITING_DELIVERY', 'AWAITING_BUYER_CONFIRMATION', 'DISPUTED'].includes(t.transaction_status)
        );
      } else if (upper.includes('T.TRANSACTION_STATUS = "COMPLETED" AND T.TRANSACTION_TYPE IN ("LOCK", "RELEASE")')) {
        const uid = Number(params[0]);
        filtered = filtered.filter(
          (t) =>
            (t.sender_id === uid || t.receiver_id === uid) &&
            t.transaction_status === 'COMPLETED' &&
            ['LOCK', 'RELEASE'].includes(t.transaction_type)
        );
      } else if (upper.includes('T.TRANSACTION_STATUS = "REFUNDED"')) {
        const uid = Number(params[0]);
        filtered = filtered.filter(
          (t) => (t.sender_id === uid || t.receiver_id === uid) && t.transaction_status === 'REFUNDED'
        );
      } else if (upper.includes('(T.SENDER_ID = ? OR T.RECEIVER_ID = ?)')) {
        const uid = Number(params[0]);
        filtered = filtered.filter((t) => t.sender_id === uid || t.receiver_id === uid);
      }
      const rows = filtered
        .sort((a, b) => b.transaction_id - a.transaction_id)
        .map((t) => this._enrichTx(db, t));
      return [rows, []];
    }
    if (upper.startsWith('INSERT INTO JPVM_TRANSACTIONS (SENDER_ID, RECEIVER_ID, TRANSACTION_TYPE, TOKEN_AMOUNT, TRANSACTION_STATUS, IDEMPOTENCY_KEY, NOTES)')) {
      const transaction_id = inc.jpvm_transactions++;
      db.jpvm_transactions.push({
        transaction_id,
        sender_id: params[0] === null ? null : Number(params[0]),
        receiver_id: params[1] === null ? null : Number(params[1]),
        transaction_type: params[2],
        token_amount: Number(params[3]),
        transaction_status: params[4],
        order_id: null,
        booking_id: null,
        idempotency_key: params[5],
        notes: params[6],
        created_at: now,
        updated_at: now
      });
      return [{ insertId: transaction_id }, []];
    }
    if (upper.startsWith('INSERT INTO JPVM_TRANSACTIONS (SENDER_ID, RECEIVER_ID, TRANSACTION_TYPE, TOKEN_AMOUNT, TRANSACTION_STATUS, ORDER_ID, BOOKING_ID, IDEMPOTENCY_KEY, NOTES)')) {
      if (db.jpvm_transactions.some((t) => t.idempotency_key === params[7])) {
        throw this._dupError('Duplicate idempotency_key');
      }
      const transaction_id = inc.jpvm_transactions++;
      db.jpvm_transactions.push({
        transaction_id,
        sender_id: params[0] === null ? null : Number(params[0]),
        receiver_id: params[1] === null ? null : Number(params[1]),
        transaction_type: params[2],
        token_amount: Number(params[3]),
        transaction_status: params[4],
        order_id: params[5] ? Number(params[5]) : null,
        booking_id: params[6] ? Number(params[6]) : null,
        idempotency_key: params[7],
        notes: params[8],
        created_at: now,
        updated_at: now
      });
      return [{ insertId: transaction_id }, []];
    }
    if (upper.startsWith('UPDATE JPVM_TRANSACTIONS SET TRANSACTION_STATUS = ?, NOTES = ? WHERE TRANSACTION_ID = ?')) {
      const tx = db.jpvm_transactions.find((t) => t.transaction_id === Number(params[2]));
      tx.transaction_status = params[0];
      tx.notes = params[1];
      tx.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE JPVM_TRANSACTIONS SET TRANSACTION_STATUS = ? WHERE TRANSACTION_ID = ?')) {
      const tx = db.jpvm_transactions.find((t) => t.transaction_id === Number(params[1]));
      tx.transaction_status = params[0];
      tx.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }

    // --- PRODUCTS & ORDERS ---
    if (upper.includes('FROM PRODUCTS P JOIN USERS U')) {
      const rows = db.products
        .filter((p) => p.is_active === 1)
        .map((p) => {
          const u = db.users.find((x) => x.user_id === p.seller_id);
          const upd = db.user_payment_details.find((x) => x.user_id === p.seller_id);
          return {
            ...p,
            seller_name: u?.name,
            seller_email: u?.email,
            seller_has_upi: upd ? 1 : 0
          };
        });
      return [rows, []];
    }
    if (upper.startsWith('SELECT * FROM PRODUCTS WHERE PRODUCT_ID = ? AND IS_ACTIVE = 1')) {
      return [db.products.filter((p) => p.product_id === Number(params[0]) && p.is_active === 1), []];
    }
    if (upper.startsWith('SELECT * FROM PRODUCTS WHERE PRODUCT_ID = ?')) {
      return [db.products.filter((p) => p.product_id === Number(params[0])), []];
    }
    if (upper.startsWith('INSERT INTO PRODUCTS')) {
      const product_id = inc.products++;
      db.products.push({
        product_id,
        seller_id: Number(params[0]),
        title: params[1],
        description: params[2],
        price_inr: Number(params[3]),
        category: params[4],
        stock: Number(params[5]),
        is_active: 1,
        created_at: now,
        updated_at: now
      });
      return [{ insertId: product_id }, []];
    }
    if (upper.startsWith('UPDATE PRODUCTS SET STOCK = STOCK - ? WHERE PRODUCT_ID = ?')) {
      const p = db.products.find((x) => x.product_id === Number(params[1]));
      if (p.stock - Number(params[0]) < 0) throw new Error('CHECK constraint chk_products_stock violated');
      p.stock -= Number(params[0]);
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE PRODUCTS SET STOCK = STOCK + ? WHERE PRODUCT_ID = ?')) {
      const p = db.products.find((x) => x.product_id === Number(params[1]));
      p.stock += Number(params[0]);
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('SELECT PRODUCT_ID, QUANTITY FROM ORDERS WHERE ORDER_ID = ?')) {
      return [db.orders.filter((o) => o.order_id === Number(params[0])), []];
    }
    if (upper.startsWith('INSERT INTO ORDERS')) {
      const order_id = inc.orders++;
      db.orders.push({
        order_id,
        buyer_id: Number(params[0]),
        seller_id: Number(params[1]),
        product_id: Number(params[2]),
        quantity: Number(params[3]),
        total_inr: Number(params[4]),
        payment_method: params[5],
        order_status: params[6],
        created_at: now,
        updated_at: now
      });
      return [{ insertId: order_id }, []];
    }
    if (upper.startsWith('UPDATE ORDERS SET ORDER_STATUS = ? WHERE ORDER_ID = ?')) {
      const o = db.orders.find((x) => x.order_id === Number(params[1]));
      if (o) o.order_status = params[0];
      return [{ affectedRows: 1 }, []];
    }

    // --- TUTORING SESSIONS & BOOKINGS ---
    if (upper.includes('FROM TUTORING_SESSIONS TS JOIN USERS U')) {
      const rows = db.tutoring_sessions
        .filter((ts) => ts.is_active === 1)
        .map((ts) => {
          const u = db.users.find((x) => x.user_id === ts.tutor_id);
          const upd = db.user_payment_details.find((x) => x.user_id === ts.tutor_id);
          return {
            ...ts,
            tutor_name: u?.name,
            tutor_email: u?.email,
            tutor_has_upi: upd ? 1 : 0
          };
        });
      return [rows, []];
    }
    if (upper.startsWith('SELECT * FROM TUTORING_SESSIONS WHERE SESSION_ID = ? AND IS_ACTIVE = 1')) {
      return [db.tutoring_sessions.filter((s) => s.session_id === Number(params[0]) && s.is_active === 1), []];
    }
    if (upper.startsWith('SELECT * FROM TUTORING_SESSIONS WHERE SESSION_ID = ?')) {
      return [db.tutoring_sessions.filter((s) => s.session_id === Number(params[0])), []];
    }
    if (upper.startsWith('INSERT INTO TUTORING_SESSIONS')) {
      const session_id = inc.tutoring_sessions++;
      db.tutoring_sessions.push({
        session_id,
        tutor_id: Number(params[0]),
        subject: params[1],
        description: params[2],
        hourly_rate_inr: Number(params[3]),
        duration_minutes: Number(params[4]),
        is_active: 1,
        created_at: now,
        updated_at: now
      });
      return [{ insertId: session_id }, []];
    }
    if (upper.startsWith('INSERT INTO TUTORING_BOOKINGS')) {
      const booking_id = inc.tutoring_bookings++;
      db.tutoring_bookings.push({
        booking_id,
        buyer_id: Number(params[0]),
        tutor_id: Number(params[1]),
        session_id: Number(params[2]),
        scheduled_at: params[3],
        total_inr: Number(params[4]),
        payment_method: params[5],
        booking_status: params[6],
        created_at: now,
        updated_at: now
      });
      return [{ insertId: booking_id }, []];
    }
    if (upper.startsWith('UPDATE TUTORING_BOOKINGS SET BOOKING_STATUS = ? WHERE BOOKING_ID = ?')) {
      const b = db.tutoring_bookings.find((x) => x.booking_id === Number(params[1]));
      if (b) b.booking_status = params[0];
      return [{ affectedRows: 1 }, []];
    }

    // --- USER PAYMENT DETAILS (UPI) ---
    if (upper.startsWith('SELECT PAYMENT_DETAIL_ID FROM USER_PAYMENT_DETAILS WHERE USER_ID = ?')) {
      return [db.user_payment_details.filter((d) => d.user_id === Number(params[0])), []];
    }
    if (upper.startsWith('SELECT PAYMENT_DETAIL_ID, USER_ID, UPI_ID, PAYEE_NAME, CREATED_AT, UPDATED_AT FROM USER_PAYMENT_DETAILS WHERE USER_ID = ?')) {
      return [db.user_payment_details.filter((d) => d.user_id === Number(params[0])), []];
    }
    if (upper.startsWith('SELECT UPI_ID, PAYEE_NAME FROM USER_PAYMENT_DETAILS WHERE USER_ID = ?')) {
      return [db.user_payment_details.filter((d) => d.user_id === Number(params[0])), []];
    }
    if (upper.startsWith('INSERT INTO USER_PAYMENT_DETAILS')) {
      const payment_detail_id = inc.user_payment_details++;
      db.user_payment_details.push({
        payment_detail_id,
        user_id: Number(params[0]),
        upi_id: params[1],
        payee_name: params[2],
        created_at: now,
        updated_at: now
      });
      return [{ insertId: payment_detail_id }, []];
    }
    if (upper.startsWith('UPDATE USER_PAYMENT_DETAILS SET UPI_ID = ?, PAYEE_NAME = ? WHERE USER_ID = ?')) {
      const d = db.user_payment_details.find((x) => x.user_id === Number(params[2]));
      d.upi_id = params[0];
      d.payee_name = params[1];
      d.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }

    // --- PAYMENT RECORDS ---
    if (upper.startsWith('SELECT * FROM PAYMENT_RECORDS WHERE PAYMENT_ID = ? AND PAYMENT_METHOD = \'UPI\'')) {
      return [
        db.payment_records.filter((r) => r.payment_id === Number(params[0]) && r.payment_method === 'UPI'),
        []
      ];
    }
    if (upper.startsWith('INSERT INTO PAYMENT_RECORDS (USER_ID, PAYEE_ID, ORDER_ID, BOOKING_ID, PAYMENT_METHOD, PAYMENT_AMOUNT, PAYMENT_REFERENCE, UPI_ID, UPI_URI, PAYMENT_STATUS)')) {
      const payment_id = inc.payment_records++;
      db.payment_records.push({
        payment_id,
        user_id: Number(params[0]),
        payee_id: Number(params[1]),
        order_id: params[2] ? Number(params[2]) : null,
        booking_id: params[3] ? Number(params[3]) : null,
        payment_method: params[4],
        payment_amount: Number(params[5]),
        token_amount: null,
        payment_reference: params[6],
        upi_id: params[7],
        upi_uri: params[8],
        provider_reference: null,
        payment_status: params[9],
        created_at: now,
        updated_at: now
      });
      return [{ insertId: payment_id }, []];
    }
    if (upper.startsWith('INSERT INTO PAYMENT_RECORDS (USER_ID, PAYEE_ID, ORDER_ID, BOOKING_ID, PAYMENT_METHOD, PAYMENT_AMOUNT, TOKEN_AMOUNT, PAYMENT_REFERENCE, PAYMENT_STATUS)')) {
      const payment_id = inc.payment_records++;
      db.payment_records.push({
        payment_id,
        user_id: Number(params[0]),
        payee_id: Number(params[1]),
        order_id: params[2] ? Number(params[2]) : null,
        booking_id: params[3] ? Number(params[3]) : null,
        payment_method: params[4],
        payment_amount: Number(params[5]),
        token_amount: Number(params[6]),
        payment_reference: params[7],
        upi_id: null,
        upi_uri: null,
        provider_reference: null,
        payment_status: params[8],
        created_at: now,
        updated_at: now
      });
      return [{ insertId: payment_id }, []];
    }
    if (upper.startsWith('UPDATE PAYMENT_RECORDS SET PAYMENT_STATUS = ?, PROVIDER_REFERENCE = ? WHERE PAYMENT_ID = ?')) {
      const r = db.payment_records.find((x) => x.payment_id === Number(params[2]));
      r.payment_status = params[0];
      r.provider_reference = params[1];
      r.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE PAYMENT_RECORDS SET PAYMENT_STATUS = ? WHERE PAYMENT_ID = ?')) {
      const r = db.payment_records.find((x) => x.payment_id === Number(params[1]));
      r.payment_status = params[0];
      r.updated_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE PAYMENT_RECORDS SET PAYMENT_STATUS = ? WHERE ORDER_ID = ?')) {
      db.payment_records
        .filter((x) => x.order_id === Number(params[1]) && x.payment_method === 'JPVM')
        .forEach((x) => {
          x.payment_status = params[0];
          x.updated_at = now;
        });
      return [{ affectedRows: 1 }, []];
    }
    if (upper.startsWith('UPDATE PAYMENT_RECORDS SET PAYMENT_STATUS = ? WHERE BOOKING_ID = ?')) {
      db.payment_records
        .filter((x) => x.booking_id === Number(params[1]) && x.payment_method === 'JPVM')
        .forEach((x) => {
          x.payment_status = params[0];
          x.updated_at = now;
        });
      return [{ affectedRows: 1 }, []];
    }
    if (upper.includes('FROM PAYMENT_RECORDS PR') && upper.includes('PR.PAYMENT_METHOD = \'UPI\'')) {
      let rows = db.payment_records.filter((r) => r.payment_method === 'UPI');
      if (params.length === 2) {
        const uid = Number(params[0]);
        rows = rows.filter((r) => r.user_id === uid || r.payee_id === uid);
      }
      const enriched = rows
        .map((pr) => {
          const ub = db.users.find((u) => u.user_id === pr.user_id);
          const up = db.users.find((u) => u.user_id === pr.payee_id);
          return { ...pr, buyer_name: ub?.name, payee_name: up?.name };
        })
        .sort((a, b) => b.payment_id - a.payment_id);
      return [enriched, []];
    }

    // --- DISPUTES ---
    if (upper.startsWith('SELECT DISPUTE_ID FROM DISPUTES WHERE TRANSACTION_ID = ?')) {
      return [db.disputes.filter((d) => d.transaction_id === Number(params[0])), []];
    }
    if (upper.startsWith('SELECT * FROM DISPUTES WHERE DISPUTE_ID = ?')) {
      return [db.disputes.filter((d) => d.dispute_id === Number(params[0])), []];
    }
    if (upper.startsWith('INSERT INTO DISPUTES')) {
      if (db.disputes.some((d) => d.transaction_id === Number(params[0]))) {
        throw this._dupError('Duplicate dispute for transaction');
      }
      const dispute_id = inc.disputes++;
      db.disputes.push({
        dispute_id,
        transaction_id: Number(params[0]),
        raised_by: Number(params[1]),
        against_user_id: Number(params[2]),
        reason: params[3],
        dispute_status: params[4],
        resolution: null,
        resolved_by: null,
        created_at: now,
        resolved_at: null
      });
      return [{ insertId: dispute_id }, []];
    }
    if (upper.startsWith('UPDATE DISPUTES SET DISPUTE_STATUS = ?, RESOLUTION = ?, RESOLVED_BY = ?, RESOLVED_AT = CURRENT_TIMESTAMP WHERE DISPUTE_ID = ?')) {
      const d = db.disputes.find((x) => x.dispute_id === Number(params[3]));
      d.dispute_status = params[0];
      d.resolution = params[1];
      d.resolved_by = Number(params[2]);
      d.resolved_at = now;
      return [{ affectedRows: 1 }, []];
    }
    if (upper.includes('FROM DISPUTES D JOIN JPVM_TRANSACTIONS T')) {
      let rows = db.disputes.slice();
      if (upper.includes('WHERE D.DISPUTE_ID = ?')) {
        rows = rows.filter((d) => d.dispute_id === Number(params[0]));
      } else if (upper.includes('WHERE D.RAISED_BY = ? OR D.AGAINST_USER_ID = ?')) {
        const uid = Number(params[0]);
        rows = rows.filter((d) => d.raised_by === uid || d.against_user_id === uid);
      }
      const enriched = rows
        .map((d) => {
          const t = db.jpvm_transactions.find((x) => x.transaction_id === d.transaction_id);
          const ub = db.users.find((x) => x.user_id === d.raised_by);
          const ua = db.users.find((x) => x.user_id === d.against_user_id);
          const uadm = d.resolved_by ? db.users.find((x) => x.user_id === d.resolved_by) : null;
          return {
            ...d,
            token_amount: t?.token_amount,
            transaction_status: t?.transaction_status,
            order_id: t?.order_id,
            booking_id: t?.booking_id,
            raised_by_name: ub?.name,
            against_user_name: ua?.name,
            resolved_by_name: uadm?.name || null
          };
        })
        .sort((a, b) => b.dispute_id - a.dispute_id);
      return [enriched, []];
    }

    // --- TRANSACTION LOGS ---
    if (upper.startsWith('INSERT INTO TRANSACTION_LOGS')) {
      const log_id = inc.transaction_logs++;
      db.transaction_logs.push({
        log_id,
        user_id: params[0],
        actor_id: params[1],
        action_type: params[2],
        entity_type: params[3],
        entity_id: params[4],
        amount_tokens: params[5],
        amount_inr: params[6],
        details: params[7],
        ip_address: params[8],
        created_at: now
      });
      return [{ insertId: log_id }, []];
    }
    if (upper.includes('FROM TRANSACTION_LOGS L')) {
      const rows = db.transaction_logs
        .map((l) => ({
          ...l,
          user_name: db.users.find((u) => u.user_id === l.user_id)?.name || null,
          actor_name: db.users.find((u) => u.user_id === l.actor_id)?.name || null
        }))
        .sort((a, b) => b.log_id - a.log_id);
      return [rows, []];
    }

    throw new Error(`MockMysqlPool unhandled SQL: ${sql}`);
  }

  _enrichTx(db, t) {
    const s = db.users.find((u) => u.user_id === t.sender_id);
    const r = db.users.find((u) => u.user_id === t.receiver_id);
    const o = t.order_id ? db.orders.find((x) => x.order_id === t.order_id) : null;
    const p = o ? db.products.find((x) => x.product_id === o.product_id) : null;
    const tb = t.booking_id ? db.tutoring_bookings.find((x) => x.booking_id === t.booking_id) : null;
    const ts = tb ? db.tutoring_sessions.find((x) => x.session_id === tb.session_id) : null;
    return {
      ...t,
      sender_name: s?.name || null,
      receiver_name: r?.name || null,
      product_title: p?.title || null,
      tutoring_subject: ts?.subject || null
    };
  }
}

module.exports = { MockMysqlPool };
