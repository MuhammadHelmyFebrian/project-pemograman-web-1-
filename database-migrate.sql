USE seleraku;

DROP PROCEDURE IF EXISTS migrate_moderation_schema;
DELIMITER //
CREATE PROCEDURE migrate_moderation_schema()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'accounts' AND column_name = 'title'
  ) THEN
    ALTER TABLE accounts ADD COLUMN title VARCHAR(80) NOT NULL DEFAULT '';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'accounts' AND column_name = 'role'
  ) THEN
    ALTER TABLE accounts ADD COLUMN `role` ENUM('user', 'admin') NOT NULL DEFAULT 'user';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'recipes' AND column_name = 'status'
  ) THEN
    ALTER TABLE recipes ADD COLUMN status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'approved';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'recipes' AND column_name = 'fingerprint'
  ) THEN
    ALTER TABLE recipes ADD COLUMN fingerprint CHAR(64) NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'recipes' AND column_name = 'moderation_note'
  ) THEN
    ALTER TABLE recipes ADD COLUMN moderation_note TEXT NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'recipes' AND column_name = 'is_deleted'
  ) THEN
    ALTER TABLE recipes ADD COLUMN is_deleted TINYINT(1) NOT NULL DEFAULT 0;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'recipes' AND index_name = 'uq_recipes_fingerprint'
  ) THEN
    ALTER TABLE recipes ADD UNIQUE KEY uq_recipes_fingerprint (fingerprint);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.statistics
    WHERE table_schema = DATABASE() AND table_name = 'recipes' AND index_name = 'idx_recipes_status_deleted'
  ) THEN
    ALTER TABLE recipes ADD KEY idx_recipes_status_deleted (status, is_deleted);
  END IF;
END//
DELIMITER ;

CALL migrate_moderation_schema();
DROP PROCEDURE migrate_moderation_schema;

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
