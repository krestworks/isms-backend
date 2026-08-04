-- AlterTable
ALTER TABLE `BizProduct` ADD COLUMN `imageUrl` TEXT NULL;

-- AlterTable
ALTER TABLE `LeaveType` ADD COLUMN `accrualType` VARCHAR(191) NOT NULL DEFAULT 'annual',
    ADD COLUMN `carryOver` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `carryOverMax` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `excludeHolidays` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `excludeWeekends` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `genderRestriction` VARCHAR(191) NULL,
    ADD COLUMN `maxConsecutive` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `minTenureMonths` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `noticeDays` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `Station` ADD COLUMN `accountId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `User` ADD COLUMN `accountId` VARCHAR(191) NULL,
    ADD COLUMN `inviteToken` VARCHAR(191) NULL,
    ADD COLUMN `inviteTokenExpiry` DATETIME(3) NULL,
    MODIFY `password` VARCHAR(191) NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE `Account` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `contactEmail` VARCHAR(191) NULL,
    `contactPhone` VARCHAR(191) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'Active',
    `createdBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PublicHoliday` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `date` DATETIME(3) NOT NULL,
    `isRecurring` BOOLEAN NOT NULL DEFAULT true,
    `stationId` VARCHAR(191) NOT NULL DEFAULT 'global',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `EmployeeDocument` (
    `id` VARCHAR(191) NOT NULL,
    `employeeId` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `fileName` VARCHAR(191) NOT NULL,
    `fileSize` INTEGER NOT NULL DEFAULT 0,
    `fileData` LONGTEXT NULL,
    `expiresOn` VARCHAR(191) NULL,
    `status` VARCHAR(191) NOT NULL DEFAULT 'valid',
    `notes` TEXT NULL,
    `caseId` VARCHAR(191) NULL,
    `uploadedBy` VARCHAR(191) NOT NULL,
    `uploadedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Station` ADD CONSTRAINT `Station_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `User` ADD CONSTRAINT `User_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `Account`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `EmployeeDocument` ADD CONSTRAINT `EmployeeDocument_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `Employee`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
