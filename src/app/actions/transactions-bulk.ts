"use server";

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";

import { db } from "@/db";
import { categories, categoryRules, transactions } from "@/db/schema";
import { requireUserAndHousehold } from "@/lib/auth-helpers";
import { trashEntities } from "@/lib/trash";

/**
 * Aplica uma categoria a múltiplas transações de uma vez.
 * Opcionalmente cria regra `contains` por descrição pra cada uma.
 */
export async function bulkSetCategory(
  transactionIds: string[],
  categoryId: string | null,
  createRules: boolean
) {
  const { householdId } = await requireUserAndHousehold();
  if (transactionIds.length === 0) return;

  if (categoryId) {
    const cat = await db.query.categories.findFirst({
      where: eq(categories.id, categoryId),
    });
    if (!cat || cat.householdId !== householdId) {
      throw new Error("Categoria não encontrada");
    }
  }

  // Categorizar CONFIRMA (revisão implícita); descategorizar volta pra
  // pendente. Ignoradas ficam como estão (estado deliberado).
  await db
    .update(transactions)
    .set({
      categoryId,
      status: categoryId ? "confirmed" : "pending",
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(transactions.id, transactionIds),
        eq(transactions.householdId, householdId),
        ne(transactions.status, "ignored")
      )
    );
  // Ignoradas selecionadas junto: só a categoria muda, status preservado
  await db
    .update(transactions)
    .set({ categoryId, updatedAt: new Date() })
    .where(
      and(
        inArray(transactions.id, transactionIds),
        eq(transactions.householdId, householdId),
        eq(transactions.status, "ignored")
      )
    );

  // Conta acessória: categoria = "é da família" (confirma); sem categoria
  // volta pra fora dos totais. Sobrepõe as duas regras acima.
  await db
    .update(transactions)
    .set({ status: categoryId ? "confirmed" : "ignored", updatedAt: new Date() })
    .where(
      and(
        inArray(transactions.id, transactionIds),
        eq(transactions.householdId, householdId),
        sql`${transactions.bankAccountId} in (select id from bank_account where is_accessory = true)`
      )
    );

  if (categoryId && createRules) {
    // Cria regra `contains` pra cada descrição única (skip se já existe)
    const txs = await db.query.transactions.findMany({
      where: and(
        inArray(transactions.id, transactionIds),
        eq(transactions.householdId, householdId)
      ),
    });
    const uniqueDescs = [...new Set(txs.map((t) => t.description))];
    for (const desc of uniqueDescs) {
      const existing = await db.query.categoryRules.findFirst({
        where: and(
          eq(categoryRules.householdId, householdId),
          eq(categoryRules.pattern, desc)
        ),
      });
      if (!existing) {
        await db.insert(categoryRules).values({
          householdId,
          categoryId,
          pattern: desc,
          matchType: "contains",
        });
      }
    }
  }

  revalidatePath("/financeiro/transacoes");
}

export async function bulkSetStatus(
  transactionIds: string[],
  status: "pending" | "confirmed" | "ignored"
) {
  const { householdId } = await requireUserAndHousehold();
  if (transactionIds.length === 0) return;

  await db
    .update(transactions)
    .set({ status, updatedAt: new Date() })
    .where(
      and(
        inArray(transactions.id, transactionIds),
        eq(transactions.householdId, householdId)
      )
    );

  revalidatePath("/financeiro/transacoes");
}

export async function bulkDelete(transactionIds: string[]) {
  const { userId, householdId } = await requireUserAndHousehold();
  if (transactionIds.length === 0) return;
  await trashEntities(
    { userId, householdId, via: "app" },
    { transaction: transactionIds },
    `${transactionIds.length} transação(ões) excluída(s) em massa`
  );
  revalidatePath("/financeiro/transacoes");
  revalidatePath("/financeiro/lixeira");
}
