-- Conta acessória (conta/cartão de terceiros: só o que for categorizado conta pra família). Idempotente.
ALTER TABLE "bank_account" ADD COLUMN IF NOT EXISTS "is_accessory" boolean DEFAULT false NOT NULL;
