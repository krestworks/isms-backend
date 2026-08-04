-- AlterTable
ALTER TABLE `JobApplication` ADD COLUMN `cvFileName` VARCHAR(191) NULL,
    ADD COLUMN `education` TEXT NULL,
    ADD COLUMN `otherDocFile` LONGTEXT NULL,
    ADD COLUMN `otherDocFileName` VARCHAR(191) NULL,
    ADD COLUMN `workExperience` TEXT NULL;
