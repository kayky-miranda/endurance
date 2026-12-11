-- Compras (D65): campos da solicitação e do pedido pedidos na especificação.
-- ADITIVA: três colunas nulas. Pode ser aplicada antes do deploy.
-- Rollback: DROP COLUMN "neededBy", "suggestedSupplierId" (PurchaseRequisition)
--           e "deliveryLocationId" (PurchaseOrder).
ALTER TABLE endurance_main."PurchaseRequisition"
  ADD COLUMN IF NOT EXISTS "neededBy" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "suggestedSupplierId" TEXT;
ALTER TABLE endurance_main."PurchaseOrder"
  ADD COLUMN IF NOT EXISTS "deliveryLocationId" TEXT;
