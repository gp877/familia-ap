/**
 * DELETE /api/agent/uploads/{id} — manda pra Lixeira um PDF enviado e os
 * lançamentos dele, igual ao botão Excluir de Documentos: extrato leva o
 * upload + lançamentos; fatura leva a fatura inteira (PDFs + lançamentos).
 * Restaurável em /api/agent/lixeira.
 */
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { db } from "@/db";
import { uploads } from "@/db/schema";
import { AgentInputError, AgentNotFoundError, agentRoute, coreCall, readJson, uuidValue } from "@/lib/agent-api";
import { trashInvoiceCascade, trashStatementUpload } from "@/lib/trash";

export const runtime = "nodejs";

export const DELETE = agentRoute(
  async ({ householdId, userId, params }) => {
    const id = uuidValue(params.id, "id");
    const up = await db.query.uploads.findFirst({
      columns: { id: true, invoiceId: true },
      where: and(eq(uploads.id, id), eq(uploads.householdId, householdId)),
    });
    if (!up) throw new AgentNotFoundError("Upload não encontrado");

    const actor = { householdId, userId, via: "agent" as const };
    const r = up.invoiceId
      ? await coreCall(trashInvoiceCascade(actor, up.invoiceId))
      : await coreCall(trashStatementUpload(actor, id));

    revalidatePath("/financeiro/documentos");
    revalidatePath("/financeiro/transacoes");
    revalidatePath("/financeiro/lixeira");
    return {
      ok: true,
      id,
      escopo: up.invoiceId ? "fatura inteira" : "extrato",
      lancamentos_na_lixeira: r.removedTransactions,
      lote_lixeira: r.batchId,
    };
  },
  { rateLimit: 10 }
);

/**
 * PATCH /api/agent/uploads/{id} — corrige o saldo lido do PDF de um extrato:
 *   { "saldo_final"?: 1234.56, "saldo_inicial"?: 1000.00 }
 * (o saldo em conta do app vem do "saldo final" do extrato mais recente).
 */
export const PATCH = agentRoute(
  async ({ householdId, params, req }) => {
    const id = uuidValue(params.id, "id");
    const up = await db.query.uploads.findFirst({
      columns: { id: true, sourceType: true },
      where: and(eq(uploads.id, id), eq(uploads.householdId, householdId)),
    });
    if (!up) throw new AgentNotFoundError("Upload não encontrado");
    if (up.sourceType !== "bank_statement") throw new AgentInputError("Só extrato bancário tem saldo");
    const body = await readJson(req);
    const valor = (v: unknown, campo: string) => {
      if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1e9) {
        throw new AgentInputError(`"${campo}" deve ser um número`);
      }
      return v.toFixed(2);
    };
    const patch: { closingBalance?: string; openingBalance?: string } = {};
    if (body.saldo_final != null) patch.closingBalance = valor(body.saldo_final, "saldo_final");
    if (body.saldo_inicial != null) patch.openingBalance = valor(body.saldo_inicial, "saldo_inicial");
    if (Object.keys(patch).length === 0) throw new AgentInputError("Informe saldo_final e/ou saldo_inicial");
    await db.update(uploads).set(patch).where(eq(uploads.id, id));
    revalidatePath("/financeiro");
    revalidatePath("/financeiro/documentos");
    revalidatePath("/financeiro/fluxo");
    return { ok: true, id, ...patch };
  },
  { rateLimit: 20 }
);
