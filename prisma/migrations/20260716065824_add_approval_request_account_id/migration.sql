-- AlterTable
ALTER TABLE `approvalrequest` ADD COLUMN `accountId` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `ApprovalRequest_accountId_entityType_status_idx` ON `ApprovalRequest`(`accountId`, `entityType`, `status`);
