ALTER TABLE `SupplierOffer` ADD UNIQUE INDEX `SupplierOffer_id_hotelId_key`(`id`, `hotelId`);
ALTER TABLE `BestHotelOffer`
    ADD UNIQUE INDEX `BestHotelOffer_supplierOfferId_hotelId_key`(`supplierOfferId`, `hotelId`),
    DROP FOREIGN KEY `BestHotelOffer_supplierOfferId_fkey`,
    DROP INDEX `BestHotelOffer_supplierOfferId_key`,
    ADD CONSTRAINT `BestHotelOffer_supplierOfferId_hotelId_fkey`
        FOREIGN KEY (`supplierOfferId`, `hotelId`) REFERENCES `SupplierOffer`(`id`, `hotelId`)
        ON DELETE RESTRICT ON UPDATE CASCADE;
