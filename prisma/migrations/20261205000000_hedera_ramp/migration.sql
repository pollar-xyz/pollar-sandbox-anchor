-- CreateTable
CREATE TABLE "HederaAccount" (
    "id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "evm_address" TEXT NOT NULL,
    "account_id" TEXT,
    "token_id" TEXT,
    "secret_enc" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HederaAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HederaAccount_public_key_key" ON "HederaAccount"("public_key");

-- CreateIndex
CREATE UNIQUE INDEX "HederaAccount_evm_address_key" ON "HederaAccount"("evm_address");

-- CreateIndex
CREATE UNIQUE INDEX "HederaAccount_account_id_key" ON "HederaAccount"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "HederaAccount_token_id_key" ON "HederaAccount"("token_id");

-- AlterTable: the rename keeps every existing order, and the defaults make them the Solana USDC orders they are.
ALTER TABLE "RampOrder" RENAME COLUMN "usdc_amount" TO "crypto_amount";
ALTER TABLE "RampOrder" ADD COLUMN "chain" TEXT NOT NULL DEFAULT 'solana',
ADD COLUMN "asset" TEXT NOT NULL DEFAULT 'USDC';
