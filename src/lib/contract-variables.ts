import { ALL_CRM_FIELDS } from './dynamic-mapping'
import { formatValueForContract } from './contract-resolver'

/**
 * Fonte única das variáveis disponíveis nos modelos de documento:
 * menu de inserção, pré-visualização com valores de exemplo e testes de cobertura.
 * Toda variável listada é resolvida pelo gerador (contract-resolver) — o valor
 * de exemplo (mock) cobre 100% do catálogo, validado por teste automatizado.
 */

export interface ContractVariable {
  path: string
  label: string
  section: 'lead' | 'negotiation' | 'sizing' | 'financial' | 'company'
  example: string
}

/**
 * Valores de exemplo plausíveis para cada campo, usados na pré-visualização.
 * A prévia NUNCA usa dados reais de clientes — apenas estes exemplos.
 */
const MOCK_VALUES: Record<string, any> = {
  // Cliente
  'lead.name': 'Maria Souza Oliveira',
  'lead.document': '123.456.789-00',
  'lead.phone': '(41) 99988-7766',
  'lead.email': 'maria.souza@email.com',
  'lead.address': 'Rua das Palmeiras',
  'lead.city': 'Curitiba',
  'lead.state': 'PR',
  'lead.cep': '80010-010',
  'lead.neighborhood': 'Centro',
  'lead.number': '150',

  // Negociação
  'negotiation.title': 'Usina Fotovoltaica Residencial — Maria Souza',
  'negotiation.consultant_name': 'João Pereira',
  'negotiation.proposal_number': '#0060',
  'negotiation.proposal_date': new Date().toLocaleDateString('pt-BR'),
  'negotiation.validity_days': 15,
  'negotiation.validity': '15 dias',
  'negotiation.payment_terms': 'À vista ou Financiamento Bancário',
  'negotiation.defined_payment_method': 'Financiamento Bancário',
  'negotiation.accepted_payment_methods': 'À vista, Financiamento Bancário, Cartão de Crédito',
  'negotiation.installation_lead_time': '45 a 60 dias úteis',
  'negotiation.notes': 'Cliente prefere instalação aos sábados.',
  'negotiation.description': 'Sistema fotovoltaico conectado à rede para consumo residencial.',
  'negotiation.uc': '1234567890',
  'negotiation.commercial_conditions': [
    { item: 'Pagamento', condicao: 'À vista' },
    { item: 'Validade', condicao: '15 dias' },
    { item: 'Prazo de entrega', condicao: 'Até 45 dias úteis' },
  ],
  'negotiation.installation_warranty': 2,
  'negotiation.execution_stages': [
    { name: 'Vistoria técnica', deadline: 'Até 3 dias úteis' },
    { name: 'Homologação', deadline: 'Até 15 dias úteis' },
    { name: 'Instalação', deadline: 'Até 1 dia útil' },
  ],

  // Dimensionamento / Usina
  'sizing.kit_power_kwp': 8.05,
  'sizing.avg_consumption': 950,
  'sizing.estimated_monthly_generation': 930,
  'sizing.consumption_coverage_pct': 98,
  'sizing.occupied_area_m2': 42.5,
  'sizing.module_qty': 14,
  'sizing.consumer_category': 'Residencial',
  'sizing.concessionaire': 'Copel',
  'sizing.roof_type': 'Fibrocimento',
  'sizing.network_type': 'Bifásico',
  'sizing.tension': '220V',
  'sizing.installation_type': 'Residencial',
  'sizing.module_model': 'Módulo 575W Monocristalino Tier 1',
  'sizing.inverter_model': 'Inversor String 8 kW Homologado INMETRO',
  'sizing.simultaneity_factor': 30,
  'sizing.equipments': [
    { item: 'Módulo Fotovoltaico 575 W', specification: '14 unidades — garantia de 25 anos' },
    { item: 'Inversor String 8 kW', specification: '1 unidade — garantia de 10 anos' },
    { item: 'Estrutura de Fixação', specification: 'Perfil metálico para telhado de fibrocimento' },
  ],

  // Endereço da instalação
  'address_struct.street': 'Rua das Palmeiras',
  'address_struct.number': '150',
  'address_struct.city': 'Curitiba',
  'address_struct.state': 'PR',
  'address_struct.zip': '80010-010',

  // Financeiro
  'financial.total_investment': 38500,
  'financial.monthly_savings': 720,
  'financial.annual_savings': 8640,
  'financial.savings_25_years': 435000,
  'financial.annual_tariff_adjustment': 5,
  'financial.annual_degradation': 0.4,
  'financial.savings_projection': [
    { year: 'Hoje', value: 720, rawValue: 720 },
    { year: 'Ano 5', value: 920, rawValue: 920 },
    { year: 'Ano 10', value: 1180, rawValue: 1180 },
    { year: 'Ano 15', value: 1510, rawValue: 1510 },
    { year: 'Ano 20', value: 1930, rawValue: 1930 },
    { year: 'Ano 25', value: 2470, rawValue: 2470 },
  ],
  'financial.savings_projection_table': [
    { year: 1, generation: 11160, tariff: 0.99, savings: 8640 },
    { year: 5, generation: 10936, tariff: 1.2, savings: 11040 },
    { year: 10, generation: 10680, tariff: 1.55, savings: 14160 },
  ],
  'financial.investment_multiple': 11.3,
  'financial.tir_pct': 18.5,
  'financial.co2_avoided_ton': 1.6,
  'financial.payback_years': 3.8,
  'financial.payback_months': 46,
  'financial.tariff_rate': 0.95,
  'financial.subtotal': 40500,
  'financial.discount_amount': 2000,
  'tariff_details.te': 0.54,
  'tariff_details.tusd': 0.41,

  // Empresa
  'company.name': 'Sudoeste Solar',
  'company.cnpj': '12.345.678/0001-90',
  'company.logo': 'https://exemplo.com.br/logo-empresa.png',
  'company.phone': '(41) 3333-0000',
  'company.email': 'contato@sudoestesolar.com.br',
}

/** Contexto de exemplo (estrutura idêntica à da negociação real) para a pré-visualização. */
export function buildMockContractContext(): Record<string, any> {
  const ctx: Record<string, any> = {}
  for (const [path, value] of Object.entries(MOCK_VALUES)) {
    const parts = path.split('.')
    let curr = ctx
    for (let i = 0; i < parts.length - 1; i++) {
      if (!curr[parts[i]] || typeof curr[parts[i]] !== 'object') curr[parts[i]] = {}
      curr = curr[parts[i]]
    }
    curr[parts[parts.length - 1]] = value
  }
  return ctx
}

function mockExample(path: string, value: any): string {
  if (Array.isArray(value)) return `Tabela com ${value.length} itens de exemplo`
  return formatValueForContract(path, value) || String(value)
}

/** Catálogo completo exibido no menu de campos do editor. */
export const CONTRACT_VARIABLES: ContractVariable[] = ALL_CRM_FIELDS.filter(
  (f) => MOCK_VALUES[f.path] !== undefined,
).map((f) => ({
  path: f.path,
  label: f.label,
  section: f.section,
  example: mockExample(f.path, MOCK_VALUES[f.path]),
}))

export const VARIABLE_SECTION_LABELS: Record<ContractVariable['section'], string> = {
  lead: 'Cliente',
  negotiation: 'Negociação',
  sizing: 'Usina',
  financial: 'Financeiro',
  company: 'Empresa',
}
