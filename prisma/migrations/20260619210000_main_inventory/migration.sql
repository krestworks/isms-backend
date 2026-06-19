-- Supplier / vendor registry
CREATE TABLE `Supplier` (
  `id`           VARCHAR(191) NOT NULL,
  `stationId`    VARCHAR(191) NOT NULL,
  `accountId`    VARCHAR(191) NULL,
  `name`         VARCHAR(191) NOT NULL,
  `contactName`  VARCHAR(191) NULL,
  `phone`        VARCHAR(191) NULL,
  `email`        VARCHAR(191) NULL,
  `address`      TEXT NULL,
  `category`     VARCHAR(191) NULL,
  `taxPin`       VARCHAR(191) NULL,
  `bankDetails`  TEXT NULL,
  `paymentTerms` VARCHAR(191) NULL,
  `status`       VARCHAR(191) NOT NULL DEFAULT 'active',
  `notes`        TEXT NULL,
  `createdAt`    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`    DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Central product/item registry
CREATE TABLE `InventoryItem` (
  `id`           VARCHAR(191) NOT NULL,
  `stationId`    VARCHAR(191) NOT NULL,
  `accountId`    VARCHAR(191) NULL,
  `category`     VARCHAR(191) NOT NULL DEFAULT 'general',
  `name`         VARCHAR(191) NOT NULL,
  `sku`          VARCHAR(191) NULL,
  `barcode`      VARCHAR(191) NULL,
  `unit`         VARCHAR(191) NOT NULL DEFAULT 'units',
  `description`  TEXT NULL,
  `currentQty`   DOUBLE NOT NULL DEFAULT 0,
  `reservedQty`  DOUBLE NOT NULL DEFAULT 0,
  `reorderLevel` DOUBLE NOT NULL DEFAULT 0,
  `reorderQty`   DOUBLE NOT NULL DEFAULT 0,
  `costPrice`    DOUBLE NOT NULL DEFAULT 0,
  `sellingPrice` DOUBLE NOT NULL DEFAULT 0,
  `supplierId`   VARCHAR(191) NULL,
  `location`     VARCHAR(191) NULL,
  `expiryDate`   DATETIME(3) NULL,
  `status`       VARCHAR(191) NOT NULL DEFAULT 'active',
  `imageUrl`     LONGTEXT NULL,
  `createdAt`    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`    DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `InventoryItem_name_stationId_key` (`name`, `stationId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Purchase Order
CREATE TABLE `PurchaseOrder` (
  `id`            VARCHAR(191) NOT NULL,
  `stationId`     VARCHAR(191) NOT NULL,
  `accountId`     VARCHAR(191) NULL,
  `poNumber`      VARCHAR(191) NOT NULL,
  `supplierId`    VARCHAR(191) NULL,
  `supplierName`  VARCHAR(191) NULL,
  `status`        VARCHAR(191) NOT NULL DEFAULT 'draft',
  `orderDate`     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expectedDate`  DATETIME(3) NULL,
  `receivedDate`  DATETIME(3) NULL,
  `subtotal`      DOUBLE NOT NULL DEFAULT 0,
  `taxAmount`     DOUBLE NOT NULL DEFAULT 0,
  `totalAmount`   DOUBLE NOT NULL DEFAULT 0,
  `paidAmount`    DOUBLE NOT NULL DEFAULT 0,
  `paymentStatus` VARCHAR(191) NOT NULL DEFAULT 'unpaid',
  `notes`         TEXT NULL,
  `createdBy`     VARCHAR(191) NULL,
  `createdAt`     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`     DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `PurchaseOrder_poNumber_key` (`poNumber`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Purchase Order Items
CREATE TABLE `PurchaseOrderItem` (
  `id`          VARCHAR(191) NOT NULL,
  `poId`        VARCHAR(191) NOT NULL,
  `itemId`      VARCHAR(191) NULL,
  `itemName`    VARCHAR(191) NOT NULL,
  `category`    VARCHAR(191) NOT NULL DEFAULT 'general',
  `unit`        VARCHAR(191) NOT NULL DEFAULT 'units',
  `orderedQty`  DOUBLE NOT NULL,
  `receivedQty` DOUBLE NOT NULL DEFAULT 0,
  `unitCost`    DOUBLE NOT NULL,
  `totalCost`   DOUBLE NOT NULL,
  `notes`       VARCHAR(191) NULL,
  `createdAt`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`   DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Goods Receipt Note
CREATE TABLE `GoodsReceipt` (
  `id`           VARCHAR(191) NOT NULL,
  `stationId`    VARCHAR(191) NOT NULL,
  `accountId`    VARCHAR(191) NULL,
  `grnNumber`    VARCHAR(191) NOT NULL,
  `poId`         VARCHAR(191) NULL,
  `supplierName` VARCHAR(191) NULL,
  `receiptDate`  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `status`       VARCHAR(191) NOT NULL DEFAULT 'pending',
  `subtotal`     DOUBLE NOT NULL DEFAULT 0,
  `totalAmount`  DOUBLE NOT NULL DEFAULT 0,
  `notes`        TEXT NULL,
  `receivedBy`   VARCHAR(191) NULL,
  `verifiedBy`   VARCHAR(191) NULL,
  `postedAt`     DATETIME(3) NULL,
  `createdAt`    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`    DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `GoodsReceipt_grnNumber_key` (`grnNumber`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Goods Receipt Items
CREATE TABLE `GoodsReceiptItem` (
  `id`          VARCHAR(191) NOT NULL,
  `grnId`       VARCHAR(191) NOT NULL,
  `itemId`      VARCHAR(191) NULL,
  `itemName`    VARCHAR(191) NOT NULL,
  `category`    VARCHAR(191) NOT NULL DEFAULT 'general',
  `unit`        VARCHAR(191) NOT NULL DEFAULT 'units',
  `expectedQty` DOUBLE NOT NULL DEFAULT 0,
  `receivedQty` DOUBLE NOT NULL,
  `unitCost`    DOUBLE NOT NULL DEFAULT 0,
  `totalCost`   DOUBLE NOT NULL DEFAULT 0,
  `notes`       VARCHAR(191) NULL,
  `createdAt`   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt`   DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Stock Movements ledger
CREATE TABLE `StockMovement` (
  `id`            VARCHAR(191) NOT NULL,
  `stationId`     VARCHAR(191) NOT NULL,
  `accountId`     VARCHAR(191) NULL,
  `itemId`        VARCHAR(191) NULL,
  `itemName`      VARCHAR(191) NOT NULL,
  `movementType`  VARCHAR(191) NOT NULL,
  `qty`           DOUBLE NOT NULL,
  `balanceBefore` DOUBLE NOT NULL DEFAULT 0,
  `balanceAfter`  DOUBLE NOT NULL DEFAULT 0,
  `reference`     VARCHAR(191) NULL,
  `notes`         TEXT NULL,
  `createdBy`     VARCHAR(191) NULL,
  `createdAt`     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Foreign key constraints
ALTER TABLE `PurchaseOrder` ADD CONSTRAINT `PurchaseOrder_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE SET NULL;
ALTER TABLE `PurchaseOrderItem` ADD CONSTRAINT `PurchaseOrderItem_poId_fkey` FOREIGN KEY (`poId`) REFERENCES `PurchaseOrder`(`id`) ON DELETE CASCADE;
ALTER TABLE `PurchaseOrderItem` ADD CONSTRAINT `PurchaseOrderItem_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `InventoryItem`(`id`) ON DELETE SET NULL;
ALTER TABLE `GoodsReceipt` ADD CONSTRAINT `GoodsReceipt_poId_fkey` FOREIGN KEY (`poId`) REFERENCES `PurchaseOrder`(`id`) ON DELETE SET NULL;
ALTER TABLE `GoodsReceiptItem` ADD CONSTRAINT `GoodsReceiptItem_grnId_fkey` FOREIGN KEY (`grnId`) REFERENCES `GoodsReceipt`(`id`) ON DELETE CASCADE;
ALTER TABLE `GoodsReceiptItem` ADD CONSTRAINT `GoodsReceiptItem_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `InventoryItem`(`id`) ON DELETE SET NULL;
ALTER TABLE `StockMovement` ADD CONSTRAINT `StockMovement_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `InventoryItem`(`id`) ON DELETE SET NULL;
