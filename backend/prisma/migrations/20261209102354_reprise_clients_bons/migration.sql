-- AlterTable
ALTER TABLE `invoices` ADD COLUMN `voucher` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `leads` ADD COLUMN `vatExempt` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `service_orders` MODIFY `invoiceId` VARCHAR(191) NULL;
