-- Categoria pontual: fora da média da previsão de fluxo de caixa. Idempotente.
ALTER TABLE "category" ADD COLUMN IF NOT EXISTS "exclude_from_forecast" boolean DEFAULT false NOT NULL;
