-- SwapX JPVM Token Management & Unified Payment System
-- KLE Technological University Student Marketplace
-- MySQL 8.0+ Relational Schema

CREATE DATABASE IF NOT EXISTS swapx_payments
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE swapx_payments;

-- 1. Users table (existing SwapX auth structure compatible)
CREATE TABLE IF NOT EXISTS users (
  user_id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(191) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('buyer', 'seller', 'tutor', 'admin') NOT NULL DEFAULT 'buyer',
  usn VARCHAR(32) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_users_role (role),
  INDEX idx_users_email (email)
) ENGINE=InnoDB;

-- 2. Marketplace Products
CREATE TABLE IF NOT EXISTS products (
  product_id INT AUTO_INCREMENT PRIMARY KEY,
  seller_id INT NOT NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NULL,
  price_inr DECIMAL(12, 2) NOT NULL,
  category VARCHAR(80) NOT NULL DEFAULT 'General',
  stock INT NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_products_price CHECK (price_inr > 0),
  CONSTRAINT chk_products_stock CHECK (stock >= 0),
  CONSTRAINT fk_products_seller FOREIGN KEY (seller_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  INDEX idx_products_seller (seller_id),
  INDEX idx_products_active (is_active)
) ENGINE=InnoDB;

-- 3. Tutoring Sessions
CREATE TABLE IF NOT EXISTS tutoring_sessions (
  session_id INT AUTO_INCREMENT PRIMARY KEY,
  tutor_id INT NOT NULL,
  subject VARCHAR(200) NOT NULL,
  description TEXT NULL,
  hourly_rate_inr DECIMAL(12, 2) NOT NULL,
  duration_minutes INT NOT NULL DEFAULT 60,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_tutoring_rate CHECK (hourly_rate_inr > 0),
  CONSTRAINT chk_tutoring_duration CHECK (duration_minutes > 0),
  CONSTRAINT fk_tutoring_tutor FOREIGN KEY (tutor_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  INDEX idx_tutoring_tutor (tutor_id),
  INDEX idx_tutoring_active (is_active)
) ENGINE=InnoDB;

-- 4. Product Orders
CREATE TABLE IF NOT EXISTS orders (
  order_id INT AUTO_INCREMENT PRIMARY KEY,
  buyer_id INT NOT NULL,
  seller_id INT NOT NULL,
  product_id INT NOT NULL,
  quantity INT NOT NULL DEFAULT 1,
  total_inr DECIMAL(12, 2) NOT NULL,
  payment_method ENUM('JPVM', 'UPI') NOT NULL,
  order_status VARCHAR(40) NOT NULL DEFAULT 'PAYMENT_PENDING',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_orders_qty CHECK (quantity > 0),
  CONSTRAINT chk_orders_total CHECK (total_inr > 0),
  CONSTRAINT fk_orders_buyer FOREIGN KEY (buyer_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_seller FOREIGN KEY (seller_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE RESTRICT,
  INDEX idx_orders_buyer (buyer_id),
  INDEX idx_orders_seller (seller_id),
  INDEX idx_orders_status (order_status)
) ENGINE=InnoDB;

-- 5. Tutoring Bookings
CREATE TABLE IF NOT EXISTS tutoring_bookings (
  booking_id INT AUTO_INCREMENT PRIMARY KEY,
  buyer_id INT NOT NULL,
  tutor_id INT NOT NULL,
  session_id INT NOT NULL,
  scheduled_at DATETIME NOT NULL,
  total_inr DECIMAL(12, 2) NOT NULL,
  payment_method ENUM('JPVM', 'UPI') NOT NULL,
  booking_status VARCHAR(40) NOT NULL DEFAULT 'PAYMENT_PENDING',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_bookings_total CHECK (total_inr > 0),
  CONSTRAINT fk_bookings_buyer FOREIGN KEY (buyer_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_bookings_tutor FOREIGN KEY (tutor_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_bookings_session FOREIGN KEY (session_id) REFERENCES tutoring_sessions(session_id) ON DELETE RESTRICT,
  INDEX idx_bookings_buyer (buyer_id),
  INDEX idx_bookings_tutor (tutor_id),
  INDEX idx_bookings_status (booking_status)
) ENGINE=InnoDB;

-- 6. JPVM Wallets (one per registered user)
CREATE TABLE IF NOT EXISTS jpvm_wallets (
  wallet_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL UNIQUE,
  available_balance INT UNSIGNED NOT NULL DEFAULT 0,
  locked_balance INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_wallet_available CHECK (available_balance >= 0),
  CONSTRAINT chk_wallet_locked CHECK (locked_balance >= 0),
  CONSTRAINT fk_wallet_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  INDEX idx_wallet_user (user_id)
) ENGINE=InnoDB;

-- 7. JPVM Purchases (Real money -> JPVM tokens via verified gateway)
CREATE TABLE IF NOT EXISTS jpvm_purchases (
  purchase_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  money_amount DECIMAL(12, 2) NOT NULL,
  token_amount INT UNSIGNED NOT NULL,
  conversion_rate INT UNSIGNED NOT NULL DEFAULT 4,
  gateway_order_id VARCHAR(128) NOT NULL UNIQUE,
  payment_gateway_reference VARCHAR(128) NULL UNIQUE,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  payment_status ENUM('CREATED', 'PENDING', 'VERIFIED', 'FAILED') NOT NULL DEFAULT 'CREATED',
  gateway_payload JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_purchase_money CHECK (money_amount > 0),
  CONSTRAINT chk_purchase_tokens CHECK (token_amount > 0),
  CONSTRAINT fk_purchase_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  INDEX idx_purchase_user (user_id),
  INDEX idx_purchase_status (payment_status)
) ENGINE=InnoDB;

-- 8. JPVM Transactions (Internal token movements and escrow locks)
CREATE TABLE IF NOT EXISTS jpvm_transactions (
  transaction_id INT AUTO_INCREMENT PRIMARY KEY,
  sender_id INT NULL,
  receiver_id INT NULL,
  transaction_type ENUM('PURCHASE', 'LOCK', 'RELEASE', 'REFUND', 'TRANSFER') NOT NULL,
  token_amount INT UNSIGNED NOT NULL,
  transaction_status ENUM(
    'PAYMENT_PENDING',
    'AWAITING_DELIVERY',
    'AWAITING_BUYER_CONFIRMATION',
    'COMPLETED',
    'CANCELLED',
    'DISPUTED',
    'REFUNDED'
  ) NOT NULL,
  order_id INT NULL,
  booking_id INT NULL,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_jpvm_tx_amount CHECK (token_amount > 0),
  CONSTRAINT fk_jpvm_tx_sender FOREIGN KEY (sender_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_jpvm_tx_receiver FOREIGN KEY (receiver_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_jpvm_tx_order FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_jpvm_tx_booking FOREIGN KEY (booking_id) REFERENCES tutoring_bookings(booking_id) ON DELETE RESTRICT,
  INDEX idx_jpvm_tx_sender (sender_id),
  INDEX idx_jpvm_tx_receiver (receiver_id),
  INDEX idx_jpvm_tx_status (transaction_status),
  INDEX idx_jpvm_tx_type (transaction_type),
  INDEX idx_jpvm_tx_order (order_id),
  INDEX idx_jpvm_tx_booking (booking_id)
) ENGINE=InnoDB;

-- 9. Payment Records (Tracks normal UPI direct payments & JPVM checkout records)
CREATE TABLE IF NOT EXISTS payment_records (
  payment_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  payee_id INT NOT NULL,
  order_id INT NULL,
  booking_id INT NULL,
  payment_method ENUM('UPI', 'JPVM') NOT NULL,
  payment_amount DECIMAL(12, 2) NOT NULL,
  token_amount INT UNSIGNED NULL,
  payment_reference VARCHAR(128) NOT NULL UNIQUE,
  upi_id VARCHAR(120) NULL,
  upi_uri TEXT NULL,
  provider_reference VARCHAR(128) NULL,
  payment_status ENUM(
    'PAYMENT_PENDING',
    'PAYMENT_VERIFICATION_PENDING',
    'PAYMENT_COMPLETED',
    'AWAITING_DELIVERY',
    'AWAITING_BUYER_CONFIRMATION',
    'COMPLETED',
    'CANCELLED',
    'DISPUTED',
    'REFUNDED'
  ) NOT NULL DEFAULT 'PAYMENT_PENDING',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_payment_amount CHECK (payment_amount > 0),
  CONSTRAINT fk_payment_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_payee FOREIGN KEY (payee_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_order FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_booking FOREIGN KEY (booking_id) REFERENCES tutoring_bookings(booking_id) ON DELETE RESTRICT,
  INDEX idx_payment_user (user_id),
  INDEX idx_payment_payee (payee_id),
  INDEX idx_payment_method (payment_method),
  INDEX idx_payment_status (payment_status)
) ENGINE=InnoDB;

-- 10. User Payment Details (Seller & Tutor UPI registration)
CREATE TABLE IF NOT EXISTS user_payment_details (
  payment_detail_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL UNIQUE,
  upi_id VARCHAR(120) NOT NULL,
  payee_name VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_upi_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  INDEX idx_upi_id (upi_id)
) ENGINE=InnoDB;

-- 11. Disputes (For JPVM escrow transactions)
CREATE TABLE IF NOT EXISTS disputes (
  dispute_id INT AUTO_INCREMENT PRIMARY KEY,
  transaction_id INT NOT NULL UNIQUE,
  raised_by INT NOT NULL,
  against_user_id INT NOT NULL,
  reason TEXT NOT NULL,
  dispute_status ENUM('OPEN', 'UNDER_REVIEW', 'RESOLVED_RELEASE', 'RESOLVED_REFUND') NOT NULL DEFAULT 'OPEN',
  resolution TEXT NULL,
  resolved_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMP NULL,
  CONSTRAINT fk_dispute_tx FOREIGN KEY (transaction_id) REFERENCES jpvm_transactions(transaction_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dispute_raised_by FOREIGN KEY (raised_by) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dispute_against FOREIGN KEY (against_user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dispute_admin FOREIGN KEY (resolved_by) REFERENCES users(user_id) ON DELETE RESTRICT,
  INDEX idx_dispute_status (dispute_status),
  INDEX idx_dispute_raised_by (raised_by)
) ENGINE=InnoDB;

-- 12. Transaction & Administrative Audit Logs
CREATE TABLE IF NOT EXISTS transaction_logs (
  log_id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NULL,
  actor_id INT NULL,
  action_type VARCHAR(80) NOT NULL,
  entity_type VARCHAR(50) NOT NULL,
  entity_id VARCHAR(64) NULL,
  amount_tokens INT NULL,
  amount_inr DECIMAL(12, 2) NULL,
  details JSON NULL,
  ip_address VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_log_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT fk_log_actor FOREIGN KEY (actor_id) REFERENCES users(user_id) ON DELETE SET NULL,
  INDEX idx_log_user (user_id),
  INDEX idx_log_actor (actor_id),
  INDEX idx_log_action (action_type),
  INDEX idx_log_entity (entity_type, entity_id)
) ENGINE=InnoDB;
