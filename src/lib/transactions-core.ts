/**
 * Regras de escrita de transações, sem autenticação nem revalidatePath.
 * Compartilhado pelas server actions (sessão do Google) e pela API de
 * agentes (/api/agent/*). Quem chama garante o household/usuário.
 */
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import { db } from "@/db";
import { bankAccounts, categories, categoryRules, transactions } from "@/db/schema";
import { extractMatchPattern } from "@/lib/categorization";

/** `via: "agent"` = chamada da API de IA: marca createdVia/agentUpdatedAt. */
export type TxActor = { userId: string; householdId: string; via?: "app" | "agent" };

/** Campos extras de update quando quem mexe é o assistente de IA. */
const agentStamp = (actor: TxActor) => (actor.via === "agent" ? { agentUpdatedAt: new Date() } : {});

/** Conta acessória? (ver `bankAccounts.isAccessory`) */
async function isAccessoryAccount(bankAccountId: string | null): Promise<boolean> {
  if (!bankAccountId) return false;
  const acc = await db.query.bankAccounts.findFirst({
    where: eq(bankAccounts.id, bankAccountId),
    columns: { isAccessory: true },
  });
  return acc?.isAccessory ?? false;
}

/** Garante que todas as categorias são do household (id forjado = erro). */
async function assertCategoriesOwned(householdId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const found = await db.query.categories.findMany({
    where: and(eq(categories.householdId, householdId), inArray(categories.id, unique)),
    columns: { id: true },
  });
  if (found.length !== unique.length) throw new Error("Categoria não encontrada");
}

export async function setTransactionCategoryCore(
  actor: TxActor,
  transactionId: string,
  categoryId: string | null,
  createRule: boolean
): Promise<{ ruleCreated: boolean; appliedToOthers: number }> {
  const { householdId } = actor;

  const tx = await db.query.transactions.findFirst({
    where: eq(transactions.id, transactionId),
  });
  if (!tx || tx.householdId !== householdId) {
    throw new Error("Transação não encontrada");
  }
  if (categoryId) await assertCategoriesOwned(householdId, [categoryId]);

  // Categorizar CONFIRMA a transação (revisão implícita: se o usuário deu
  // categoria, ele olhou pra ela). Descategorizar volta pra pendente.
  // Ignored é estado deliberado — não mexemos. EXCEÇÃO: conta acessória,
  // onde categorizar = "é da família" (confirma) e tirar a categoria
  // devolve pra fora dos totais (ignored).
  const accessory = await isAccessoryAccount(tx.bankAccountId);
  const nextStatus = accessory
    ? categoryId
      ? ("confirmed" as const)
      : ("ignored" as const)
    : tx.status === "ignored"
      ? undefined
      : categoryId
        ? ("confirmed" as const)
        : ("pending" as const);
  await db
    .update(transactions)
    .set({
      categoryId,
      ...(nextStatus ? { status: nextStatus } : {}),
      updatedAt: new Date(),
      ...agentStamp(actor),
    })
    .where(eq(transactions.id, transactionId));

  let ruleCreated = false;
  let appliedToOthers = 0;

  // Se categoryId informado E createRule:
  // 1. Cria regra "contains" pra futuros uploads (já existia)
  // 2. APLICA RETROATIVAMENTE em tx similares JÁ NO BANCO (extrato E faturas)
  //    que estão sem categoria. Match exato de descrição = decisão óbvia.
  //    Respeitamos: tx não-internas, status != ignored, sem categoria ainda.
  if (categoryId && createRule) {
    // Pattern inteligente: tira o prefixo variável dos bancos e fica só com
    // o trecho distintivo (nome do destinatário num PIX, etc). Pra faturas
    // de cartão a descrição já é estável → pattern = descrição inteira.
    const smartPattern = extractMatchPattern(tx.description);
    const patternLower = smartPattern.toLowerCase();

    const existing = await db.query.categoryRules.findFirst({
      where: and(
        eq(categoryRules.householdId, householdId),
        eq(categoryRules.pattern, smartPattern)
      ),
    });
    if (!existing) {
      await db.insert(categoryRules).values({
        householdId,
        categoryId,
        pattern: smartPattern,
        matchType: "contains",
        lastAppliedAt: new Date(),
      });
      ruleCreated = true;
    } else {
      // Regra já existia — marca como usada agora.
      await db
        .update(categoryRules)
        .set({ lastAppliedAt: new Date() })
        .where(eq(categoryRules.id, existing.id));
    }

    // Busca em description E rawDescription (extratos PIX colocam o nome em
    // raw com formato diferente do description). Aplica em tx do extrato E
    // de faturas — TransactionsMultiSelect é compartilhado entre as duas
    // telas, então essa action serve as duas.
    //
    // Guardas: padrão < 4 chars não propaga (curto demais casa coisa errada);
    // % e _ são escapados senão viram coringa no LIKE ("50%" casaria tudo).
    const likeSafe = patternLower.replace(/[\\%_]/g, (c) => "\\" + c);
    if (patternLower.length >= 4) {
      const others = await db.query.transactions.findMany({
        where: and(
          eq(transactions.householdId, householdId),
          sql`(LOWER(${transactions.description}) LIKE ${"%" + likeSafe + "%"} OR LOWER(${transactions.rawDescription}) LIKE ${"%" + likeSafe + "%"})`,
          isNull(transactions.categoryId),
          eq(transactions.isInternalTransfer, false),
          ne(transactions.status, "ignored"),
          ne(transactions.id, transactionId)
        ),
        columns: { id: true },
      });
      if (others.length > 0) {
        // Aplicação retroativa também confirma — categorizada = revisada.
        await db
          .update(transactions)
          .set({ categoryId, status: "confirmed", updatedAt: new Date(), ...agentStamp(actor) })
          .where(
            inArray(
              transactions.id,
              others.map((o) => o.id)
            )
          );
        appliedToOthers = others.length;
      }
    }
  }

  return { ruleCreated, appliedToOthers };
}

/**
 * Cria uma transação manualmente (sem upload de PDF). Usada quando o usuário
 * nota uma linha faltante. Aplica auto-categorização das regras se nenhuma cat
 * for informada.
 */
export async function createManualTransactionCore(
  actor: TxActor,
  input: {
    bankAccountId: string;
    occurredOn: string; // YYYY-MM-DD
    description: string;
    amount: string; // "1234.56"
    kind: "debit" | "credit";
    categoryId?: string | null;
    notes?: string;
  }
) {
  const { userId, householdId } = actor;
  if (!input.bankAccountId) throw new Error("Conta obrigatória");
  if (!input.description.trim()) throw new Error("Descrição obrigatória");
  if (!input.amount || isNaN(parseFloat(input.amount))) {
    throw new Error("Valor inválido");
  }

  // Posse: conta e categoria precisam ser DESTE household. Sem isso, um id
  // forjado criaria tx em conta alheia ou com categoria de outro household.
  const acc = await db.query.bankAccounts.findFirst({
    where: and(
      eq(bankAccounts.id, input.bankAccountId),
      eq(bankAccounts.householdId, householdId)
    ),
  });
  if (!acc) throw new Error("Conta não encontrada");
  if (input.categoryId) {
    const cat = await db.query.categories.findFirst({
      where: and(
        eq(categories.id, input.categoryId),
        eq(categories.householdId, householdId)
      ),
    });
    if (!cat) throw new Error("Categoria não encontrada");
  }

  let categoryId: string | null = input.categoryId ?? null;
  // Conta acessória: sem categoria explícita, fica fora dos totais.
  if (!categoryId && !acc.isAccessory) {
    const { applyAutoCategorization } = await import("@/lib/categorization");
    categoryId = await applyAutoCategorization(householdId, input.description);
  }

  const [created] = await db
    .insert(transactions)
    .values({
      householdId,
      bankAccountId: input.bankAccountId,
      uploadId: null,
      invoiceId: null,
      categoryId,
      createdById: userId,
      occurredOn: new Date(input.occurredOn),
      amount: input.amount,
      kind: input.kind,
      description: input.description.trim(),
      rawDescription: input.notes?.trim()
        ? `[manual] ${input.description.trim()} — ${input.notes.trim()}`
        : `[manual] ${input.description.trim()}`,
      status: acc.isAccessory && !categoryId ? "ignored" : "confirmed",
      createdVia: actor.via ?? "app",
    })
    .returning();

  return created;
}

/**
 * Define os splits de categoria de uma transação. Valida que a sum bate com
 * o valor (tolerância 1 centavo). Splits vazios → remove split (volta a
 * usar só a categoria principal). Mantém categoryId apontando pra primeira
 * categoria do split (pra retrocompatibilidade com listagens simples).
 */
export async function setTransactionSplitsCore(
  actor: TxActor,
  transactionId: string,
  splits: Array<{ categoryId: string; amount: string; note?: string }>
) {
  const { householdId } = actor;
  const tx = await db.query.transactions.findFirst({
    where: eq(transactions.id, transactionId),
  });
  if (!tx || tx.householdId !== householdId) {
    throw new Error("Transação não encontrada");
  }

  if (splits.length === 0) {
    await db
      .update(transactions)
      .set({ splits: null, updatedAt: new Date(), ...agentStamp(actor) })
      .where(eq(transactions.id, transactionId));
    return;
  }

  await assertCategoriesOwned(
    householdId,
    splits.map((p) => p.categoryId)
  );

  // Soma em CENTAVOS (inteiros) — somar floats acumula erro de arredondamento
  // (10 × R$ 1,11 = 11.099999... e falharia na tolerância).
  const toCents = (v: string) => Math.round(parseFloat(v) * 100);
  const expectedCents = toCents(tx.amount);
  const sumCents = splits.reduce((s, p) => s + toCents(p.amount), 0);
  if (Math.abs(sumCents - expectedCents) > 1) {
    throw new Error(
      `Soma dos splits (R$ ${(sumCents / 100).toFixed(2)}) não bate com o total (R$ ${(expectedCents / 100).toFixed(2)})`
    );
  }

  await db
    .update(transactions)
    .set({
      splits,
      categoryId: splits[0].categoryId, // categoria principal = primeiro split
      updatedAt: new Date(),
      ...agentStamp(actor),
    })
    .where(eq(transactions.id, transactionId));
}

export async function setTransactionStatusCore(
  actor: TxActor,
  transactionId: string,
  status: "pending" | "confirmed" | "ignored"
) {
  const { householdId } = actor;
  const tx = await db.query.transactions.findFirst({
    where: eq(transactions.id, transactionId),
  });
  if (!tx || tx.householdId !== householdId) {
    throw new Error("Transação não encontrada");
  }
  await db
    .update(transactions)
    .set({ status, updatedAt: new Date(), ...agentStamp(actor) })
    .where(eq(transactions.id, transactionId));
}
