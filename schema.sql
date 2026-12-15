CREATE DATABASE IF NOT EXISTS swapx CHARACTER SET utf8mb4;
USE swapx;

-- ONE table for everyone. A person is a buyer, a seller, or both (flags below).
-- Same USN + same password for both roles.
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
  upi_id        VARCHAR(100) NULL,
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
