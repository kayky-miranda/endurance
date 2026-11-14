-- Número de fatura e de recibo únicos dentro da empresa.
--
-- Os dois saem de um `count()+1`, que é sujeito a corrida: duas emissões
-- simultâneas na mesma empresa contam a mesma coisa e pedem o mesmo número.
-- O índice é a garantia real; o código passou a repetir quando ele recusa.
--
-- Verificado antes de criar: nenhum duplicado existente em Invoice nem em
-- Receipt (0 grupos com contagem > 1). Se este script falhar em outro
-- ambiente, é porque há duplicados lá — resolva-os antes de aplicar.

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_organizationId_number_key" ON "Invoice"("organizationId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "Receipt_organizationId_number_key" ON "Receipt"("organizationId", "number");
