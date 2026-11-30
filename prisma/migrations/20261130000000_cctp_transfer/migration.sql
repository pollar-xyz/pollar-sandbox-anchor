-- CreateTable
CREATE TABLE "CctpTransfer" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "stellar_account" TEXT NOT NULL,
    "solana_recipient" TEXT NOT NULL,
    "approve_hash" TEXT,
    "burn_hash" TEXT,
    "burn_valid_until" TIMESTAMP(3),
    "message" TEXT,
    "attestation" TEXT,
    "mint_signature" TEXT,
    "mint_valid_until" BIGINT,
    "error" TEXT,
    "actor" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CctpTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CctpTransfer_burn_hash_key" ON "CctpTransfer"("burn_hash");

-- CreateIndex
CREATE INDEX "CctpTransfer_status_idx" ON "CctpTransfer"("status");

