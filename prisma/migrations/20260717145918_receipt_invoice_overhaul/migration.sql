-- AlterTable
ALTER TABLE `BizBusiness` ADD COLUMN `paymentDetails` TEXT NULL;

-- AlterTable
ALTER TABLE `BizProduct` ADD COLUMN `taxCategory` VARCHAR(191) NOT NULL DEFAULT 'standard';

-- Backfill from the boolean this column replaces, before dropping it
UPDATE `BizProduct` SET `taxCategory` = 'exempt' WHERE `vatExempt` = 1;

-- AlterTable
ALTER TABLE `BizProduct` DROP COLUMN `vatExempt`;

-- AlterTable
ALTER TABLE `BizSale` ADD COLUMN `tillNumber` VARCHAR(191) NULL;
