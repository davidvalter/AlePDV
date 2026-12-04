/**
 * Vocabulário de status do ALENFE e a tradução para o nosso domínio.
 *
 * ⚠️ `PROCESSADO` é o status FINAL de uma nota autorizada. O pipeline do ALENFE
 * grava `AUTORIZADA` no send service e o worker sobrescreve com `PROCESSADO`
 * logo depois (src/modules/fiscal/nfce/jobs/nfce-worker.ts). Tratar só
 * `AUTORIZADA` como sucesso faz toda nota autorizada cair no timeout de
 * polling e travar o caixa.
 */

/** Nota emitida e válida. */
const AUTORIZADA = new Set(['AUTORIZADA', 'PROCESSADO']);

/** Nota encerrada sem autorização. */
const NAO_AUTORIZADA = new Set(['REJEITADA', 'CANCELADA', 'ERRO']);

/** Nota auxiliar: imprimível, mas exige regularização. */
const CONTINGENCIA = new Set(['CONTINGENCIA']);

/** Ainda em processamento — continua consultando. */
const EM_ANDAMENTO = new Set([
  'PENDENTE',
  'PROCESSANDO',
  'XML_GERADO',
  'ASSINADA',
  'ENVIADA',
]);

export type Desfecho = 'autorizada' | 'nao_autorizada' | 'contingencia' | 'em_andamento';

export function classificarStatus(statusAlenfe: string | null | undefined): Desfecho {
  const s = String(statusAlenfe ?? '').toUpperCase().trim();
  if (AUTORIZADA.has(s)) return 'autorizada';
  if (CONTINGENCIA.has(s)) return 'contingencia';
  if (NAO_AUTORIZADA.has(s)) return 'nao_autorizada';
  // Status desconhecido não pode ser tratado como final: seria perder a nota.
  return 'em_andamento';
}

/** Status que gravamos em VendasNFCE.Status (enum do schema do ALESYS). */
export function statusVendasNfce(statusAlenfe: string): 'PENDENTE' | 'ENVIADA' | 'AUTORIZADA' | 'CONTINGENCIA' | 'REJEITADA' | 'CANCELADA' | 'ERRO' {
  switch (classificarStatus(statusAlenfe)) {
    case 'autorizada':
      return 'AUTORIZADA';
    case 'contingencia':
      return 'CONTINGENCIA';
    case 'nao_autorizada': {
      const s = String(statusAlenfe).toUpperCase();
      if (s === 'CANCELADA') return 'CANCELADA';
      if (s === 'REJEITADA') return 'REJEITADA';
      return 'ERRO';
    }
    default:
      return String(statusAlenfe).toUpperCase() === 'PENDENTE' ? 'PENDENTE' : 'ENVIADA';
  }
}

/** Status do ALENFE → StatusNFe do Pedidos (enum: pendente|emitindo|emitida|erro). */
export function statusParaPedido(statusAlenfe: string): 'pendente' | 'emitindo' | 'emitida' | 'erro' {
  switch (classificarStatus(statusAlenfe)) {
    case 'autorizada':
    case 'contingencia':
      return 'emitida';
    case 'nao_autorizada':
      return 'erro';
    default:
      return String(statusAlenfe).toUpperCase() === 'PENDENTE' ? 'pendente' : 'emitindo';
  }
}
