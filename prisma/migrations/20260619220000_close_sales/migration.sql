-- DropForeignKey
ALTER TABLE `GoodsReceipt` DROP FOREIGN KEY `GoodsReceipt_poId_fkey`;

-- DropForeignKey
ALTER TABLE `GoodsReceiptItem` DROP FOREIGN KEY `GoodsReceiptItem_grnId_fkey`;

-- DropForeignKey
ALTER TABLE `GoodsReceiptItem` DROP FOREIGN KEY `GoodsReceiptItem_itemId_fkey`;

-- DropForeignKey
ALTER TABLE `PurchaseOrder` DROP FOREIGN KEY `PurchaseOrder_supplierId_fkey`;

-- DropForeignKey
ALTER TABLE `PurchaseOrderItem` DROP FOREIGN KEY `PurchaseOrderItem_itemId_fkey`;

-- DropForeignKey
ALTER TABLE `PurchaseOrderItem` DROP FOREIGN KEY `PurchaseOrderItem_poId_fkey`;

-- DropForeignKey
ALTER TABLE `StockMovement` DROP FOREIGN KEY `StockMovement_itemId_fkey`;

-- DropIndex
DROP INDEX `GoodsReceipt_poId_fkey` ON `GoodsReceipt`;

-- DropIndex
DROP INDEX `GoodsReceiptItem_grnId_fkey` ON `GoodsReceiptItem`;

-- DropIndex
DROP INDEX `GoodsReceiptItem_itemId_fkey` ON `GoodsReceiptItem`;

-- DropIndex
DROP INDEX `PurchaseOrder_supplierId_fkey` ON `PurchaseOrder`;

-- DropIndex
DROP INDEX `PurchaseOrderItem_itemId_fkey` ON `PurchaseOrderItem`;

-- DropIndex
DROP INDEX `PurchaseOrderItem_poId_fkey` ON `PurchaseOrderItem`;

-- DropIndex
DROP INDEX `StockMovement_itemId_fkey` ON `StockMovement`;

-- AddForeignKey
ALTER TABLE `PurchaseOrder` ADD CONSTRAINT `PurchaseOrder_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PurchaseOrderItem` ADD CONSTRAINT `PurchaseOrderItem_poId_fkey` FOREIGN KEY (`poId`) REFERENCES `PurchaseOrder`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PurchaseOrderItem` ADD CONSTRAINT `PurchaseOrderItem_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `InventoryItem`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GoodsReceipt` ADD CONSTRAINT `GoodsReceipt_poId_fkey` FOREIGN KEY (`poId`) REFERENCES `PurchaseOrder`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GoodsReceiptItem` ADD CONSTRAINT `GoodsReceiptItem_grnId_fkey` FOREIGN KEY (`grnId`) REFERENCES `GoodsReceipt`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GoodsReceiptItem` ADD CONSTRAINT `GoodsReceiptItem_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `InventoryItem`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `StockMovement` ADD CONSTRAINT `StockMovement_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `InventoryItem`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
