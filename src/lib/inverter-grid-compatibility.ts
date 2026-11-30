/**
 * Regra de "casamento" entre a fase do inversor e o tipo de rede da negociação.
 *
 * Camada de APRESENTAÇÃO apenas: não bloqueia seleção — ordena compatíveis
 * primeiro e sinaliza os incompatíveis como "não recomendado para esta rede".
 *
 * Regra do usuário:
 * - Inversor MONOFÁSICO casa com redes Monofásica, Bifásica e Monofásica Rural
 *   (não casa com Trifásica — "até dá, mas não é indicado").
 * - Inversor TRIFÁSICO casa apenas com rede Trifásica.
 */

export type InverterPhase = 'monofásico' | 'trifásico' | null

/**
 * Deriva a fase do inversor a partir do campo `type` do catálogo.
 * Aceita variações ("Trifásico", "TRI 380V", "mono" etc.). Sem campo → null.
 */
export function getInverterPhase(invType: unknown): InverterPhase {
  const t = String(invType || '')
    .trim()
    .toLowerCase()
  if (!t) return null
  if (t.startsWith('tri')) return 'trifásico'
  if (t.startsWith('mono')) return 'monofásico'
  return null
}

/**
 * Tipos de rede com os quais a fase do inversor é recomendada.
 * Retorna null quando não há como classificar (sem tipo no inversor ou
 * rede não reconhecida) — nesse caso o inversor não recebe sinalização.
 */
export function getInverterRecommendedNetworks(phase: InverterPhase): readonly string[] | null {
  if (phase === 'monofásico') {
    return ['monofásico', 'bifásico', 'monofásico rural'] as const
  }
  if (phase === 'trifásico') {
    return ['trifásico'] as const
  }
  return null
}

/**
 * Normaliza o tipo de rede da negociação para comparação
 * (reaproveita a semântica de normalizeNetworkTypeKey, mas em minúsculas).
 */
export function normalizeNetworkTypeForMatch(networkType: unknown): string {
  const t = String(networkType || '')
    .trim()
    .toLowerCase()
  if (t.includes('rural')) return 'monofásico rural'
  if (t.startsWith('mono')) return 'monofásico'
  if (t.startsWith('bi')) return 'bifásico'
  if (t.startsWith('tri')) return 'trifásico'
  return t
}

export interface GridTypeMatch {
  /** true quando fase do inversor casa com o tipo de rede (ou quando não dá para classificar) */
  isRecommended: boolean
  /** false apenas quando houve classificação e o casamento falhou */
  isClassified: boolean
  /** Texto amigável, sem jargão, para exibir na sinalização */
  label: string
}

/**
 * Regra da sacada extra (item 3): além do match de tensão, verifica se a
 * fase do inversor é indicada para o tipo de rede escolhido.
 * Não classifica (isRecommended=true) quando falta dado — não penaliza
 * inversores sem tipo cadastrado nem redes "Outros".
 */
export function checkInverterGridTypeMatch(
  inverterType: unknown,
  networkType: unknown,
): GridTypeMatch {
  const phase = getInverterPhase(inverterType)
  const recommended = getInverterRecommendedNetworks(phase)

  if (!recommended) {
    return { isRecommended: true, isClassified: false, label: '' }
  }

  const net = normalizeNetworkTypeForMatch(networkType)
  if (!net) {
    return { isRecommended: true, isClassified: false, label: '' }
  }

  if (recommended.includes(net)) {
    return { isRecommended: true, isClassified: true, label: 'Compatível com esta rede' }
  }

  return {
    isRecommended: false,
    isClassified: true,
    label: 'Não recomendado para esta rede',
  }
}
