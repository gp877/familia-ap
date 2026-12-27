/**
 * GET /api/agent/contas — contas e cartões, com saldo do último extrato
 * (contas) e faturas não pagas (cartões). Ver lib/agent-api.
 * POST cria conta/cartão (ver abaixo).
 */
import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { bankAccounts } from "@/db/schema";
import { AgentInputError, AgentNotFoundError, agentJson, agentRoute, readJson, uuidValue } from "@/lib/agent-api";
import { getAccountsWithBalances } from "@/lib/agent-queries";

export const runtime = "nodejs";

export const GET = agentRoute(async ({ householdId }) => getAccountsWithBalances(householdId));

const TIPOS = {
  conta_corrente: "checking",
  poupanca: "savings",
  cartao_credito: "credit_card",
  investimento: "investment",
  outro: "other",
} as const;

/**
 * POST /api/agent/contas — cria conta ou cartão:
 *   { "nome", "tipo"?: conta_corrente|poupanca|cartao_credito|investimento|outro,
 *     "instituicao"?, "final"?: 4 dígitos, "conta_pagadora_id"? (só cartão),
 *     "acessoria"?: true — conta de terceiros: lançamentos entram fora dos
 *     totais e só contam pra família quando ganham categoria }
 * Nome igual devolve a existente (200) em vez de duplicar.
 */
export const POST = agentRoute(
  async ({ householdId, req }) => {
    const body = await readJson(req);
    const nome = typeof body.nome === "string" ? body.nome.trim().slice(0, 60) : "";
    if (!nome) throw new AgentInputError('"nome" é obrigatório');
    const tipoIn = typeof body.tipo === "string" ? body.tipo : "conta_corrente";
    if (!(tipoIn in TIPOS)) throw new AgentInputError(`"tipo" inválido: use ${Object.keys(TIPOS).join(", ")}`);
    const type = TIPOS[tipoIn as keyof typeof TIPOS];
    const final = typeof body.final === "string" && /^\d{4}$/.test(body.final) ? body.final : null;
    const instituicao = typeof body.instituicao === "string" ? body.instituicao.trim().slice(0, 60) || null : null;
    let parentAccountId: string | null = null;
    if (type === "credit_card" && body.conta_pagadora_id != null) {
      parentAccountId = uuidValue(body.conta_pagadora_id, "conta_pagadora_id");
      const pai = await db.query.bankAccounts.findFirst({
        where: and(eq(bankAccounts.id, parentAccountId), eq(bankAccounts.householdId, householdId)),
      });
      if (!pai) throw new AgentNotFoundError("Conta pagadora não encontrada");
    }
    const existentes = await db.query.bankAccounts.findMany({ where: eq(bankAccounts.householdId, householdId) });
    const igual = existentes.find((a) => a.name.trim().toLowerCase() === nome.toLowerCase());
    if (igual) return { ok: true, id: igual.id, nome: igual.name, acessoria: igual.isAccessory, ja_existia: true };
    const [criada] = await db
      .insert(bankAccounts)
      .values({
        householdId,
        name: nome,
        type,
        institution: instituicao,
        lastFour: final,
        parentAccountId,
        isAccessory: body.acessoria === true,
      })
      .returning();
    return agentJson({ ok: true, id: criada.id, nome: criada.name, acessoria: criada.isAccessory }, 201);
  },
  { rateLimit: 20 }
);
