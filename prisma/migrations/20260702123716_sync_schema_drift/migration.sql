-- AlterTable
ALTER TABLE `BizBusiness` ADD COLUMN `kraPin` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `Employee` ADD COLUMN `workModules` TEXT NULL;

-- CreateTable
CREATE TABLE `FuelPump` (
    `id` VARCHAR(191) NOT NULL,
    `stationId` VARCHAR(191) NOT NULL,
    `pumpNumber` INTEGER NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `tankId` VARCHAR(191) NULL,
    `nozzles` INTEGER NOT NULL DEFAULT 1,
    `status` VARCHAR(191) NOT NULL DEFAULT 'active',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `FuelPump_stationId_pumpNumber_key`(`stationId`, `pumpNumber`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
