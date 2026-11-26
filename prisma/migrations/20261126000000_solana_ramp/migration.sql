-- CreateEnum
CREATE TYPE "RampDirection" AS ENUM ('onramp', 'offramp');

-- CreateTable
CREATE TABLE "SolanaAccount" (
    "id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "secret_enc" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SolanaAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RampOrder" (
    "id" TEXT NOT NULL,
    "client" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "direction" "RampDirection" NOT NULL,
    "status" TEXT NOT NULL,
    "fiat_code" TEXT NOT NULL,
    "fiat_amount" DECIMAL(20,2) NOT NULL,
    "usdc_amount" DECIMAL(20,6) NOT NULL,
    "fee_fiat" DECIMAL(20,2) NOT NULL,
    "rate" DECIMAL(20,7) NOT NULL,
    "wallet" TEXT NOT NULL,
    "payee" JSONB,
    "deposit_address" TEXT,
    "memo" TEXT,
    "tx_signature" TEXT,
    "pending_signature" TEXT,
    "pending_valid_until" BIGINT,
    "refund_signature" TEXT,
    "forced_outcome" TEXT,
    "message" TEXT,
    "expires_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RampOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RampOrderEvent" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RampOrderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FaucetDrip" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FaucetDrip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SolanaAccount_public_key_key" ON "SolanaAccount"("public_key");

-- CreateIndex
CREATE UNIQUE INDEX "RampOrder_memo_key" ON "RampOrder"("memo");

-- CreateIndex
CREATE UNIQUE INDEX "RampOrder_tx_signature_key" ON "RampOrder"("tx_signature");

-- CreateIndex
CREATE INDEX "RampOrder_status_idx" ON "RampOrder"("status");

-- CreateIndex
CREATE INDEX "RampOrder_wallet_created_at_idx" ON "RampOrder"("wallet", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "RampOrder_client_idempotency_key_key" ON "RampOrder"("client", "idempotency_key");

-- CreateIndex
CREATE INDEX "RampOrderEvent_order_id_created_at_idx" ON "RampOrderEvent"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "FaucetDrip_account_id_created_at_idx" ON "FaucetDrip"("account_id", "created_at");

-- AddForeignKey
ALTER TABLE "RampOrderEvent" ADD CONSTRAINT "RampOrderEvent_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "RampOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FaucetDrip" ADD CONSTRAINT "FaucetDrip_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "SolanaAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

