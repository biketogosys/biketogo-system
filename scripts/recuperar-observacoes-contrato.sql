-- ─── Recuperar observações digitadas ao CRIAR o contrato (2026-12-07) ───────
--
-- Até a correção desta data, o texto de "Observações" da tela de novo contrato
-- era gravado em rentals.notes, e a tela do contrato lê
-- contracts."observacoesInternas". O texto não se perdeu.
--
-- Fica de fora o que não é observação de criação: aluguel com condição de
-- devolução (descrição de dano) e aluguel cancelado (motivo da recusa).
-- Contrato que já tem observação não é tocado. É idempotente.
--
-- Rodar no SQL Editor do Supabase.
--
-- 1) CONFERIR ANTES (só leitura): leia os textos antes de rodar o passo 2.
--
--    SELECT c.id AS contrato, r.notes AS texto
--    FROM contracts c
--    JOIN LATERAL (
--      SELECT notes FROM rentals
--      WHERE "contractId" = c.id AND coalesce(trim(notes), '') <> ''
--        AND "returnCondition" IS NULL AND status <> 'cancelled'
--      ORDER BY id DESC LIMIT 1
--    ) r ON true
--    WHERE c."observacoesInternas" IS NULL
--    ORDER BY c.id;
--
-- 2) CORRIGIR:

UPDATE contracts c
SET "observacoesInternas" = (
  SELECT trim(notes) FROM rentals
  WHERE "contractId" = c.id AND coalesce(trim(notes), '') <> ''
    AND "returnCondition" IS NULL AND status <> 'cancelled'
  ORDER BY id DESC LIMIT 1
)
WHERE c."observacoesInternas" IS NULL
  AND EXISTS (
    SELECT 1 FROM rentals
    WHERE "contractId" = c.id AND coalesce(trim(notes), '') <> ''
      AND "returnCondition" IS NULL AND status <> 'cancelled'
  );
