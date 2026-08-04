-- AlterTable
ALTER TABLE `LeaveBalance` ADD COLUMN `lastAccrualDate` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `LpgOrder` ADD COLUMN `saleId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `WaterOrder` ADD COLUMN `saleId` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `LpgOrder_saleId_key` ON `LpgOrder`(`saleId`);

-- CreateIndex
CREATE UNIQUE INDEX `PublicHoliday_name_date_stationId_key` ON `PublicHoliday`(`name`, `date`, `stationId`);

-- CreateIndex
CREATE UNIQUE INDEX `WaterOrder_saleId_key` ON `WaterOrder`(`saleId`);
