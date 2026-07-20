-- AlterTable
ALTER TABLE `bizbusiness` ADD COLUMN `paymentDetails` TEXT NULL;

-- AlterTable
ALTER TABLE `bizproduct` ADD COLUMN `taxCategory` VARCHAR(191) NOT NULL DEFAULT 'standard';

-- Backfill from the boolean this column replaces, before dropping it
UPDATE `bizproduct` SET `taxCategory` = 'exempt' WHERE `vatExempt` = 1;

-- AlterTable
ALTER TABLE `bizproduct` DROP COLUMN `vatExempt`;

-- AlterTable
ALTER TABLE `bizsale` ADD COLUMN `tillNumber` VARCHAR(191) NULL;
