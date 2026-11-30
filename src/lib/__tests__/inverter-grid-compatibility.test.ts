import { describe, it, expect } from 'vitest'
import {
  getInverterPhase,
  normalizeNetworkTypeForMatch,
  checkInverterGridTypeMatch,
} from '../inverter-grid-compatibility'

describe('getInverterPhase', () => {
  it('classifica tipos comuns do catálogo', () => {
    expect(getInverterPhase('monofásico')).toBe('monofásico')
    expect(getInverterPhase('Trifásico')).toBe('trifásico')
    expect(getInverterPhase('TRI')).toBe('trifásico')
    expect(getInverterPhase('')).toBe(null)
    expect(getInverterPhase(null)).toBe(null)
  })
})

describe('normalizeNetworkTypeForMatch', () => {
  it('agrupa variações do tipo de rede', () => {
    expect(normalizeNetworkTypeForMatch('Monofásico')).toBe('monofásico')
    expect(normalizeNetworkTypeForMatch('Bifásico')).toBe('bifásico')
    expect(normalizeNetworkTypeForMatch('Monofásico Rural')).toBe('monofásico rural')
    expect(normalizeNetworkTypeForMatch('Trifásico')).toBe('trifásico')
  })
})

describe('checkInverterGridTypeMatch', () => {
  it('inversor monofásico é recomendado em redes mono, bi e rural', () => {
    for (const net of ['Monofásico', 'Bifásico', 'Monofásico Rural']) {
      expect(checkInverterGridTypeMatch('monofásico', net).isRecommended).toBe(true)
    }
  })

  it('inversor monofásico NÃO é recomendado em rede trifásica (selecionável, mas sinalizado)', () => {
    const r = checkInverterGridTypeMatch('monofásico', 'Trifásico')
    expect(r.isRecommended).toBe(false)
    expect(r.isClassified).toBe(true)
    expect(r.label).toBe('Não recomendado para esta rede')
  })

  it('inversor trifásico casa APENAS com rede trifásica', () => {
    expect(checkInverterGridTypeMatch('trifásico', 'Trifásico').isRecommended).toBe(true)
    for (const net of ['Monofásico', 'Bifásico', 'Monofásico Rural']) {
      expect(checkInverterGridTypeMatch('trifásico', net).isRecommended).toBe(false)
    }
  })

  it('não classifica quando falta dado (sem penalizar inversores sem tipo)', () => {
    expect(checkInverterGridTypeMatch(null, 'Trifásico').isClassified).toBe(false)
    expect(checkInverterGridTypeMatch('monofásico', '').isClassified).toBe(false)
    expect(checkInverterGridTypeMatch('monofásico', 'Outros').isClassified).toBe(false)
  })
})
