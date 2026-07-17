-- AlterTable
ALTER TABLE `account` ADD COLUMN `slug` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `payroll` ADD COLUMN `batchId` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `careersapikey` (
    `id` VARCHAR(191) NOT NULL,
    `accountId` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `tokenHash` VARCHAR(191) NOT NULL,
    `allowedOrigin` VARCHAR(191) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `lastUsedAt` DATETIME(3) NULL,
    `revoked` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CareersApiKey_accountId_idx`(`accountId` ASC),
    UNIQUE INDEX `CareersApiKey_tokenHash_key`(`tokenHash` ASC),
    PRIMARY KEY (`id` ASC)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payrollbatch` (
    `id` VARCHAR(191) NOT NULL,
    `stationId` VARCHAR(191) NULL,
    `month` VARCHAR(191) NOT NULL,
    `scope` VARCHAR(191) NOT NULL DEFAULT 'All Employees',
    `status` VARCHAR(191) NOT NULL DEFAULT 'processed',
    `submittedBy` VARCHAR(191) NOT NULL,
    `submittedByName` VARCHAR(191) NOT NULL,
    `recordCount` INTEGER NOT NULL DEFAULT 0,
    `totalNetPay` DOUBLE NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `PayrollBatch_month_stationId_idx`(`month` ASC, `stationId` ASC),
    PRIMARY KEY (`id` ASC)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `Account_slug_key` ON `account`(`slug` ASC);

-- CreateIndex
CREATE INDEX `Payroll_batchId_idx` ON `payroll`(`batchId` ASC);

-- AddForeignKey
ALTER TABLE `careersapikey` ADD CONSTRAINT `CareersApiKey_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `account`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payroll` ADD CONSTRAINT `Payroll_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `payrollbatch`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

