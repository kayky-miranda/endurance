-- Ponteiro para a cópia legal do XML no provedor.
--
-- ADITIVA: uma coluna com default. Não apaga, não reescreve, não move dado.
--
-- Por que ela existe: a captura do XML na emissão é best-effort, e tem de ser
-- (a nota já está autorizada na SEFAZ quando o download roda). O problema era
-- o que vinha depois: o endereço do XML no provedor era usado uma vez e
-- descartado junto com a resposta. Um documento que falhasse o download ficava
-- sem cópia E sem como buscá-la — e guardar o XML é obrigação de 5 anos.
--
-- Documentos já emitidos ficam com '' e aparecem como "sem endereço" em
-- scripts/recapturar-xml-fiscal.mts, que é o correto: para eles o endereço
-- realmente não existe mais, e dizer isso é melhor que inventar um.
ALTER TABLE endurance_main."FiscalDocument"
  ADD COLUMN IF NOT EXISTS "xmlUrlProvider" TEXT NOT NULL DEFAULT '';
