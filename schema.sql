CREATE DATABASE IF NOT EXISTS swapx CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE swapx;

-- ONE table for everyone. A person can be a buyer, seller, tutor, or any combination.
-- Same USN + same password for all roles.
CREATE TABLE IF NOT EXISTS users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  usn           VARCHAR(15)  NOT NULL UNIQUE,
  email         VARCHAR(150) NOT NULL UNIQUE,
  name          VARCHAR(100) NOT NULL,
  semester      TINYINT      NOT NULL,
  dept          VARCHAR(20)  NOT NULL,
  dob           DATE         NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  is_buyer      TINYINT(1)   NOT NULL DEFAULT 0,
  is_seller     TINYINT(1)   NOT NULL DEFAULT 0,
  is_tutor      TINYINT(1)   NOT NULL DEFAULT 0,
  upi_id        VARCHAR(100) NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Token wallet for each registered student
CREATE TABLE IF NOT EXISTS wallets (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  user_id        INT       NOT NULL UNIQUE,
  balance        INT       NOT NULL DEFAULT 500,
  total_received INT       NOT NULL DEFAULT 500,
  total_spent    INT       NOT NULL DEFAULT 0,
  updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_wallet_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_wallet_non_negative CHECK (balance >= 0)
);

-- Immutable ledger of all token movements
CREATE TABLE IF NOT EXISTS token_transactions (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  user_id         INT          NOT NULL,
  type            ENUM('credit', 'debit') NOT NULL,
  amount          INT          NOT NULL,
  balance_after   INT          NOT NULL,
  description     VARCHAR(255) NOT NULL,
  reference_type  VARCHAR(50)  NULL,
  reference_id    INT          NULL,
  idempotency_key VARCHAR(100) NULL UNIQUE,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_tx_user_created (user_id, created_at),
  CONSTRAINT fk_tx_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Marketplace listings with seller ownership and stock
CREATE TABLE IF NOT EXISTS products (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  seller_id   INT            NOT NULL,
  title       VARCHAR(150)   NOT NULL,
  description TEXT           NOT NULL,
  price       DECIMAL(10, 2) NOT NULL,
  category    ENUM('Books', 'Tech', 'Tools') NOT NULL DEFAULT 'Books',
  stock       INT            NOT NULL DEFAULT 1,
  image_url   MEDIUMTEXT     NOT NULL,
  status      ENUM('Active', 'Sold') NOT NULL DEFAULT 'Active',
  created_at  TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_products_seller (seller_id),
  INDEX idx_products_status_cat (status, category),
  CONSTRAINT fk_product_seller FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Persistent buyer cart (enforces single-seller restriction via seller_id)
CREATE TABLE IF NOT EXISTS carts (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  buyer_id   INT       NOT NULL UNIQUE,
  seller_id  INT       NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_cart_buyer  FOREIGN KEY (buyer_id)  REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_cart_seller FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS cart_items (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  cart_id    INT       NOT NULL,
  product_id INT       NOT NULL,
  quantity   INT       NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_cart_product (cart_id, product_id),
  CONSTRAINT fk_ci_cart    FOREIGN KEY (cart_id)    REFERENCES carts(id)    ON DELETE CASCADE,
  CONSTRAINT fk_ci_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

-- Marketplace orders (No escrow)
CREATE TABLE IF NOT EXISTS orders (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  buyer_id        INT            NOT NULL,
  seller_id       INT            NOT NULL,
  total_amount    DECIMAL(10, 2) NOT NULL,
  payment_method  ENUM('TOKENS', 'UPI', 'COD') NOT NULL,
  payment_status  ENUM('Paid', 'Pending', 'Pending Verification', 'Failed') NOT NULL DEFAULT 'Pending',
  order_status    ENUM('Placed', 'Confirmed', 'Completed', 'Cancelled') NOT NULL DEFAULT 'Placed',
  idempotency_key VARCHAR(100)   NULL UNIQUE,
  created_at      TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_orders_buyer (buyer_id, created_at),
  INDEX idx_orders_seller (seller_id, created_at),
  CONSTRAINT fk_order_buyer  FOREIGN KEY (buyer_id)  REFERENCES users(id),
  CONSTRAINT fk_order_seller FOREIGN KEY (seller_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS order_items (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  order_id   INT            NOT NULL,
  product_id INT            NOT NULL,
  title      VARCHAR(150)   NOT NULL,
  unit_price DECIMAL(10, 2) NOT NULL,
  quantity   INT            NOT NULL,
  subtotal   DECIMAL(10, 2) NOT NULL,
  CONSTRAINT fk_oi_order   FOREIGN KEY (order_id)   REFERENCES orders(id)   ON DELETE CASCADE,
  CONSTRAINT fk_oi_product FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE TABLE IF NOT EXISTS payments (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  order_id   INT            NOT NULL UNIQUE,
  buyer_id   INT            NOT NULL,
  seller_id  INT            NOT NULL,
  method     ENUM('TOKENS', 'UPI', 'COD') NOT NULL,
  amount     DECIMAL(10, 2) NOT NULL,
  upi_id     VARCHAR(100)   NULL,
  upi_ref    VARCHAR(120)   NULL,
  status     ENUM('Paid', 'Pending', 'Pending Verification', 'Failed') NOT NULL DEFAULT 'Pending',
  created_at TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pay_order  FOREIGN KEY (order_id)  REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_pay_buyer  FOREIGN KEY (buyer_id)  REFERENCES users(id),
  CONSTRAINT fk_pay_seller FOREIGN KEY (seller_id) REFERENCES users(id)
);

-- Buyer-Seller product messages
CREATE TABLE IF NOT EXISTS product_messages (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  product_id  INT       NOT NULL,
  sender_id   INT       NOT NULL,
  receiver_id INT       NOT NULL,
  message     TEXT      NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_pm_prod (product_id, created_at),
  CONSTRAINT fk_pm_prod   FOREIGN KEY (product_id)  REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT fk_pm_sender FOREIGN KEY (sender_id)   REFERENCES users(id)    ON DELETE CASCADE,
  CONSTRAINT fk_pm_recv   FOREIGN KEY (receiver_id) REFERENCES users(id)    ON DELETE CASCADE
);

-- Offline Student Tutors
CREATE TABLE IF NOT EXISTS tutors (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  user_id            INT          NOT NULL UNIQUE,
  bio                TEXT         NOT NULL,
  experience         VARCHAR(255) NULL,
  preferred_location VARCHAR(150) NOT NULL,
  tokens_per_session INT          NOT NULL DEFAULT 50,
  is_active          TINYINT(1)   NOT NULL DEFAULT 1,
  created_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_tutor_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tutor_subjects (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  tutor_id     INT          NOT NULL,
  subject_name VARCHAR(100) NOT NULL,
  UNIQUE KEY uniq_tutor_subject (tutor_id, subject_name),
  INDEX idx_ts_subject (subject_name),
  CONSTRAINT fk_ts_tutor FOREIGN KEY (tutor_id) REFERENCES tutors(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tutor_availability (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  tutor_id     INT NOT NULL,
  day_of_week  ENUM('Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday') NOT NULL,
  time_slot    VARCHAR(60) NOT NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uniq_tutor_slot (tutor_id, day_of_week, time_slot),
  CONSTRAINT fk_ta_tutor FOREIGN KEY (tutor_id) REFERENCES tutors(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tutor_notes (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  tutor_id    INT          NOT NULL,
  title       VARCHAR(150) NOT NULL,
  subject     VARCHAR(100) NOT NULL,
  description TEXT         NULL,
  file_name   VARCHAR(255) NOT NULL,
  file_path   VARCHAR(255) NOT NULL,
  file_size   INT          NOT NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_tn_tutor (tutor_id),
  INDEX idx_tn_subject (subject),
  CONSTRAINT fk_tn_tutor FOREIGN KEY (tutor_id) REFERENCES tutors(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tutor_bookings (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  tutor_id        INT          NOT NULL,
  student_id      INT          NOT NULL,
  availability_id INT          NOT NULL,
  subject         VARCHAR(100) NOT NULL,
  session_date    DATE         NOT NULL,
  day_of_week     VARCHAR(20)  NOT NULL,
  time_slot       VARCHAR(60)  NOT NULL,
  location        VARCHAR(150) NOT NULL,
  tokens_paid     INT          NOT NULL,
  status          ENUM('Pending', 'Accepted', 'Rejected', 'Completed', 'Cancelled') NOT NULL DEFAULT 'Pending',
  idempotency_key VARCHAR(100) NULL UNIQUE,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_tb_tutor_slot_date (tutor_id, availability_id, session_date),
  INDEX idx_tb_student (student_id, created_at),
  CONSTRAINT fk_tb_tutor   FOREIGN KEY (tutor_id)        REFERENCES tutors(id)             ON DELETE CASCADE,
  CONSTRAINT fk_tb_student FOREIGN KEY (student_id)      REFERENCES users(id)              ON DELETE CASCADE,
  CONSTRAINT fk_tb_avail   FOREIGN KEY (availability_id) REFERENCES tutor_availability(id) ON DELETE CASCADE
);
