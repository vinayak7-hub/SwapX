const mysql = require('mysql2/promise');
require('dotenv').config();

let pool = null;

function createPool() {
  return mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'swapx_payments',
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
    queueLimit: 0,
    decimalNumbers: true
  });
}

function getPool() {
  if (!pool) {
    pool = createPool();
  }
  return pool;
}

/**
 * Allows injecting a test/mock pool during automated testing.
 */
function setPool(customPool) {
  pool = customPool;
}

/**
 * Executes a callback inside an atomic MySQL database transaction.
 * Automatically commits on success and rolls back on any error.
 */
async function withTransaction(callback) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await callback(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      // Preserve original error
    }
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = {
  getPool,
  setPool,
  withTransaction
};
