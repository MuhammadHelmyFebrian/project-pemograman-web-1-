CREATE DATABASE IF NOT EXISTS seleraku
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE seleraku;

CREATE TABLE IF NOT EXISTS accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email VARCHAR(254) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(60) NOT NULL,
  title VARCHAR(80) NOT NULL DEFAULT '',
  `role` ENUM('user', 'admin') NOT NULL DEFAULT 'user',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_accounts_email (email)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS countries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(100) NOT NULL,
  flag VARCHAR(16) NOT NULL DEFAULT '🌍',
  PRIMARY KEY (id),
  UNIQUE KEY uq_countries_name (name)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(80) NOT NULL,
  type ENUM('Makanan', 'Minuman') NOT NULL DEFAULT 'Makanan',
  PRIMARY KEY (id),
  UNIQUE KEY uq_categories_name (name)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS recipes (
  id VARCHAR(64) NOT NULL,
  owner_id BIGINT UNSIGNED NULL,
  country_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  moderation_note TEXT NULL,
  fingerprint CHAR(64) NULL,
  is_deleted TINYINT(1) NOT NULL DEFAULT 0,
  title VARCHAR(180) NOT NULL,
  difficulty VARCHAR(30) NOT NULL DEFAULT 'Sedang',
  time_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 30,
  servings SMALLINT UNSIGNED NOT NULL DEFAULT 2,
  calories SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  rating DECIMAL(3, 2) NOT NULL DEFAULT 5.00,
  image TEXT NOT NULL,
  description TEXT NOT NULL,
  nutrition JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_recipes_country (country_id),
  KEY idx_recipes_category (category_id),
  KEY idx_recipes_owner (owner_id),
  UNIQUE KEY uq_recipes_fingerprint (fingerprint),
  KEY idx_recipes_status_deleted (status, is_deleted),
  CONSTRAINT fk_recipes_owner FOREIGN KEY (owner_id) REFERENCES accounts(id) ON DELETE SET NULL,
  CONSTRAINT fk_recipes_country FOREIGN KEY (country_id) REFERENCES countries(id),
  CONSTRAINT fk_recipes_category FOREIGN KEY (category_id) REFERENCES categories(id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS recipe_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipe_id VARCHAR(64) NOT NULL,
  changed_by BIGINT UNSIGNED NULL,
  action ENUM('created', 'updated', 'status_changed', 'deleted') NOT NULL,
  before_data JSON NULL,
  after_data JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_recipe_history_recipe (recipe_id, created_at),
  CONSTRAINT fk_recipe_history_account FOREIGN KEY (changed_by) REFERENCES accounts(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS content_reports (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipe_id VARCHAR(64) NOT NULL,
  reporter_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  status ENUM('pending', 'resolved', 'dismissed') NOT NULL DEFAULT 'pending',
  admin_note VARCHAR(1000) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMP NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_content_report_recipe_reporter (recipe_id, reporter_id),
  KEY idx_content_reports_status_created (status, created_at),
  CONSTRAINT fk_content_reports_recipe FOREIGN KEY (recipe_id) REFERENCES recipes(id),
  CONSTRAINT fk_content_reports_reporter FOREIGN KEY (reporter_id) REFERENCES accounts(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS ingredients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipe_id VARCHAR(64) NOT NULL,
  amount DECIMAL(10, 2) NULL,
  unit VARCHAR(40) NOT NULL DEFAULT '',
  item TEXT NOT NULL,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_ingredients_recipe (recipe_id),
  CONSTRAINT fk_ingredients_recipe FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS recipe_steps (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  recipe_id VARCHAR(64) NOT NULL,
  step_number SMALLINT UNSIGNED NOT NULL,
  title VARCHAR(180) NOT NULL,
  instruction TEXT NOT NULL,
  image TEXT NOT NULL,
  duration_minutes SMALLINT UNSIGNED NOT NULL DEFAULT 5,
  pro_tip TEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_steps_recipe_number (recipe_id, step_number),
  CONSTRAINT fk_steps_recipe FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE
) ENGINE=InnoDB;

INSERT INTO categories (name, type) VALUES
  ('Daging', 'Makanan'),
  ('Ayam', 'Makanan'),
  ('Seafood', 'Makanan'),
  ('Sarapan & Dessert', 'Makanan'),
  ('Minuman', 'Minuman')
ON DUPLICATE KEY UPDATE type = VALUES(type);
