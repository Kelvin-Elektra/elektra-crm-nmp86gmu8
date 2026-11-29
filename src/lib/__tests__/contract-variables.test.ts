import { describe, expect, it } from 'vitest';
import {
  buildMockContractContext,
  CONTRACT_VARIABLES,
  VARIABLE_SECTION_LABELS,
} from '../contract-variables';

const mockContext = buildMockContractContext();

function valueAtPath(path: string): unknown {
  const parts = path.split('.');
  let curr: unknown = mockContext;
  for (const p of parts) {
    if (curr === null || typeof curr !== 'object') return undefined;
    curr = (curr as Record<string, unknown>)[p];
  }
  return curr;
}

describe('Catálogo de variáveis dos documentos', () => {
  it('tem rótulo, exemplo e valor de mock preenchidos para cada variável', () => {
    for (const v of CONTRACT_VARIABLES) {
      expect(v.path.trim(), `caminho de ${v.path}`).not.toBe('');
      expect(v.label.trim(), `rótulo de ${v.path}`).not.toBe('');
      expect(v.example.trim(), `exemplo de ${v.path}`).not.toBe('');
      const val = valueAtPath(v.path);
      const filled =
        typeof val === 'string' ? val.trim() !== '' : val !== null && val !== undefined;
      expect(filled, `mock de ${v.path}`).toBe(true);
    }
  });

  it('não tem caminhos repetidos no catálogo', () => {
    const paths = CONTRACT_VARIABLES.map((v) => v.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('toda seção do catálogo tem rótulo amigável', () => {
    const sections = new Set(CONTRACT_VARIABLES.map((v) => v.section));
    for (const s of sections) {
      expect(VARIABLE_SECTION_LABELS[s]?.trim() ?? '', `rótulo de ${s}`).not.toBe('');
    }
  });

  it('o rótulo amigável não usa termos técnicos', () => {
    const forbidden = /assinafy|placeholder|payload/i;
    for (const v of CONTRACT_VARIABLES) {
      expect(forbidden.test(v.label), `termo técnico em ${v.path}: ${v.label}`).toBe(false);
      expect(forbidden.test(VARIABLE_SECTION_LABELS[v.section])).toBe(false);
    }
  });
});
