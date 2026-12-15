CREATE DATABASE IF NOT EXISTS swapx_db;
USE swapx_db;

-- 1. STUDENT
CREATE TABLE IF NOT EXISTS STUDENT (
    usn VARCHAR(15) PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(100) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    department VARCHAR(50),
    branch VARCHAR(50),
    sem INT CHECK (sem BETWEEN 1 AND 8),
    dob DATE,
    upi_id VARCHAR(100),
    token_balance INT DEFAULT 50,
    trust_score INT DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. PRODUCT
CREATE TABLE IF NOT EXISTS PRODUCT (
    product_id INT AUTO_INCREMENT PRIMARY KEY,
    seller_usn VARCHAR(15) NOT NULL,
    product_name VARCHAR(120) NOT NULL,
    category VARCHAR(50) NOT NULL,
    product_type ENUM('SELL', 'LEND') NOT NULL,
    listed_price DECIMAL(10,2) NOT NULL CHECK (listed_price >= 0),
    product_status ENUM('AVAILABLE', 'RESERVED', 'SOLD', 'LENT') DEFAULT 'AVAILABLE',
    product_description TEXT,
    image_url VARCHAR(255) NULL,
    notes_pdf_url VARCHAR(255) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_product_seller
        FOREIGN KEY (seller_usn) REFERENCES STUDENT(usn) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. TUTOR
CREATE TABLE IF NOT EXISTS TUTOR (
    tutor_id INT AUTO_INCREMENT PRIMARY KEY,
    tutor_usn VARCHAR(15) NOT NULL,
    subject VARCHAR(100) NOT NULL,
    avail_time VARCHAR(100) NOT NULL,
    token_charge INT NOT NULL CHECK (token_charge > 0),
    CONSTRAINT fk_tutor_student
        FOREIGN KEY (tutor_usn) REFERENCES STUDENT(usn) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. ORDERS
CREATE TABLE IF NOT EXISTS ORDERS (
    order_id INT AUTO_INCREMENT PRIMARY KEY,
    buyer_usn VARCHAR(15) NOT NULL,
    seller_usn VARCHAR(15) NOT NULL,
    product_id INT NULL,
    tutor_id INT NULL,
    negotiated_price DECIMAL(10,2) NULL,
    order_value DECIMAL(10,2) NOT NULL,
    last_offered_by ENUM('BUYER', 'SELLER') DEFAULT 'BUYER',
    order_status ENUM('PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED') DEFAULT 'PENDING',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_orders_buyer
        FOREIGN KEY (buyer_usn) REFERENCES STUDENT(usn) ON DELETE CASCADE,
    CONSTRAINT fk_orders_seller
        FOREIGN KEY (seller_usn) REFERENCES STUDENT(usn) ON DELETE CASCADE,
    CONSTRAINT fk_orders_product
        FOREIGN KEY (product_id) REFERENCES PRODUCT(product_id) ON DELETE SET NULL,
    CONSTRAINT fk_orders_tutor
        FOREIGN KEY (tutor_id) REFERENCES TUTOR(tutor_id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. JPVM_TRANSACTION
CREATE TABLE IF NOT EXISTS JPVM_TRANSACTION (
    tx_id INT AUTO_INCREMENT PRIMARY KEY,
    order_id INT UNIQUE NOT NULL,
    buyer_usn VARCHAR(15) NOT NULL,
    seller_usn VARCHAR(15) NOT NULL,
    payment_mode ENUM('UPI', 'CASH', 'TOKENS') NOT NULL,
    amount_inr DECIMAL(10,2) DEFAULT 0.00,
    token_value INT DEFAULT 0,
    buyer_confirmed BOOLEAN DEFAULT FALSE,
    seller_confirmed BOOLEAN DEFAULT FALSE,
    transaction_status ENUM('PENDING', 'COMPLETED', 'FAILED') DEFAULT 'PENDING',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_jpvm_order
        FOREIGN KEY (order_id) REFERENCES ORDERS(order_id) ON DELETE CASCADE,
    CONSTRAINT fk_jpvm_buyer
        FOREIGN KEY (buyer_usn) REFERENCES STUDENT(usn) ON DELETE CASCADE,
    CONSTRAINT fk_jpvm_seller
        FOREIGN KEY (seller_usn) REFERENCES STUDENT(usn) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
