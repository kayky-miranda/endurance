/**
 * Data/hora de emissão no formato que a SEFAZ espera (dhEmi):
 * `AAAA-MM-DDThh:mm:ss-03:00`, com o RELÓGIO DE BRASÍLIA.
 *
 * O erro que esta função existe para impedir: pegar `toISOString()` (que é UTC)
 * e só trocar o `Z` por `-03:00`. O texto fica com cara de horário de Brasília,
 * mas o instante descrito é 3 horas no futuro — e a SEFAZ recusa nota com
 * emissão posterior ao recebimento (rejeição 703). Toda nota real seria
 * rejeitada, e a simulação nunca mostraria, porque ela não fala com a SEFAZ.
 *
 * Brasília não tem horário de verão desde 2019, então o deslocamento é fixo.
 * Os estados em outro fuso (AM, AC...) recebem o mesmo instante correto
 * escrito em -03:00, o que a SEFAZ aceita: o que ela compara é o instante.
 */
const OFFSET_MS = 3 * 60 * 60 * 1000;

export function dhEmiBrasilia(d: Date): string {
  return (
    new Date(d.getTime() - OFFSET_MS).toISOString().replace(/\.\d{3}Z$/, "") +
    "-03:00"
  );
}
