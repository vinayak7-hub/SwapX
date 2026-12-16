/**
 * Safe database migration script for existing SwapX installations.
 * - Creates the database if missing
 * - Adds `is_tutor` column to `users` if missing
 * - Creates all new tables (IF NOT EXISTS) without dropping existing data
 * - Backfills a `wallets` row (500 welcome tokens) for any existing user without one
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

async function migrate() {
  const dbName = process.env.DB_NAME || 'swapx';
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    allowPublicKeyRetrieval: true,
    multipleStatements: true
  });

  try {
    console.log(`Ensuring database "${dbName}" exists...`);
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${dbName}\``);

    // Run schema.sql statements (all use CREATE TABLE IF NOT EXISTS)
    const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    await conn.query(schemaSql);
    console.log('Core tables verified/created.');

    // Safe column migration for existing `users` table
    const [cols] = await conn.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND COLUMN_NAME = 'is_tutor'`,
      [dbName]
    );
    if (cols.length === 0) {
      await conn.query(`ALTER TABLE users ADD COLUMN is_tutor TINYINT(1) NOT NULL DEFAULT 0 AFTER is_seller`);
      console.log('Added column users.is_tutor.');
    }

    // Backfill wallets for any existing users who do not have one yet
    const [usersWithoutWallet] = await conn.query(
      `SELECT u.id FROM users u LEFT JOIN wallets w ON w.user_id = u.id WHERE w.id IS NULL`
    );
    for (const u of usersWithoutWallet) {
      await conn.query(
        `INSERT INTO wallets (user_id, balance, total_received, total_spent) VALUES (?, 500, 500, 0)`,
        [u.id]
      );
      await conn.query(
        `INSERT INTO token_transactions (user_id, type, amount, balance_after, description, reference_type, reference_id)
         VALUES (?, 'credit', 500, 500, 'Welcome token balance', 'welcome', ?)`,
        [u.id, u.id]
      );
    }
    if (usersWithoutWallet.length > 0) {
      console.log(`Backfilled wallets for ${usersWithoutWallet.length} existing user(s).`);
    }

    console.log('Migration completed successfully.');
  } finally {
    await conn.end();
  }
}

migrate().catch((err) => {
  console.error('Migration failed:', err.code || '', err.message);
  process.exit(1);
});
