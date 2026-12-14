CREATE TABLE `Hotel` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(200) NOT NULL,
    `normalizedName` VARCHAR(200) NOT NULL,
    `city` VARCHAR(80) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Hotel_city_normalizedName_key`(`city`, `normalizedName`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;

CREATE TABLE `SupplierOffer` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `hotelId` INTEGER NOT NULL,
    `supplier` ENUM('A', 'B') NOT NULL,
    `supplierHotelId` VARCHAR(100) NOT NULL,
    `price` DECIMAL(12, 2) NOT NULL,
    `commissionPct` DECIMAL(5, 2) NOT NULL,
    `isAvailable` BOOLEAN NOT NULL DEFAULT true,
    `lastFetchedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `SupplierOffer_supplier_isAvailable_hotelId_idx`(`supplier`, `isAvailable`, `hotelId`),
    UNIQUE INDEX `SupplierOffer_hotelId_supplier_supplierHotelId_key`(`hotelId`, `supplier`, `supplierHotelId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;

CREATE TABLE `BestHotelOffer` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `hotelId` INTEGER NOT NULL,
    `supplierOfferId` INTEGER NOT NULL,
    `price` DECIMAL(12, 2) NOT NULL,
    `commissionPct` DECIMAL(5, 2) NOT NULL,
    `aggregatedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `BestHotelOffer_hotelId_key`(`hotelId`),
    UNIQUE INDEX `BestHotelOffer_supplierOfferId_key`(`supplierOfferId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;

CREATE TABLE `AggregationRun` (
    `id` VARCHAR(36) NOT NULL,
    `workflowId` VARCHAR(120) NOT NULL,
    `city` VARCHAR(80) NOT NULL,
    `status` ENUM('SUCCESS', 'PARTIAL', 'FAILED') NOT NULL,
    `supplierAStatus` ENUM('SUCCESS', 'FAILED') NOT NULL,
    `supplierBStatus` ENUM('SUCCESS', 'FAILED') NOT NULL,
    `hotelCount` INTEGER NOT NULL,
    `startedAt` DATETIME(3) NOT NULL,
    `completedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `errorMessage` VARCHAR(255) NULL,

    INDEX `AggregationRun_city_startedAt_id_idx`(`city`, `startedAt`, `id`),
    INDEX `AggregationRun_workflowId_idx`(`workflowId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_bin;

ALTER TABLE `SupplierOffer` ADD CONSTRAINT `SupplierOffer_hotelId_fkey`
FOREIGN KEY (`hotelId`) REFERENCES `Hotel`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `BestHotelOffer` ADD CONSTRAINT `BestHotelOffer_hotelId_fkey`
FOREIGN KEY (`hotelId`) REFERENCES `Hotel`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE `BestHotelOffer` ADD CONSTRAINT `BestHotelOffer_supplierOfferId_fkey`
FOREIGN KEY (`supplierOfferId`) REFERENCES `SupplierOffer`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
