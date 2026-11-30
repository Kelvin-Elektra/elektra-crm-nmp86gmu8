import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Loader2, Plus, X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { previewTemplate } from '@/services/templates'
import { UserDiscountConfigModal } from '@/components/UserDiscountConfigModal'
import { TemplateFixedFieldsModal } from '@/components/proposal-settings/TemplateFixedFieldsModal'
import { EquipmentListPreviewPopover } from '@/components/proposal-settings/EquipmentListPreviewPopover'
import {
  EQUIPMENT_STYLE_OPTIONS,
  buildStyleExampleList,
} from '@/components/proposal-settings/equipment-list-samples'
import {
  fetchTemplatesWithSchema,
  getFixedFields,
  deepMerge,
} from '@/components/proposal-settings/templates-config'
import type { GeneratorTemplate } from '@/services/templates'

interface TemplateOption {
  id: string
  name: string
  tooltip?: string
}

interface PagesLayout {
  id: string
  elements: string[]
}

// Estilo da lista de equipamentos — rótulos autoexplicativos vindos do módulo
// compartilhado (sem jargão; cada opção diz o que envia). "none" (Não enviar
// lista) foi removido do seletor — companhias que ainda o têm gravado no banco
// caem no fallback "full" (helper + hook).

// Chaves fixas de elementos de página
const FIXED_ELEMENT_OPTIONS: { id: string; label: string }[] = [
  { id: 'cover', label: 'Capa' },
  { id: 'summary', label: 'Resumo' },
  { id: 'components', label: 'Componentes' },
  { id: 'financial', label: 'Financeiro' },
  { id: 'execution', label: 'Execução' },
  { id: 'investment', label: 'Investimento' },
  { id: 'quote', label: 'Orçamento' },
  { id: 'signature', label: 'Assinatura' },
]

export default function ProposalSettings() {
  const { user } = useAuth()
  const { toast } = useToast()
  const [searchParams] = useSearchParams()
  const companyId = user?.company_id || ''

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [settingsId, setSettingsId] = useState<string | null>(null)
  // Objeto pricing carregado do banco — base do MERGE (nunca substituir inteiro)
  const [loadedPricing, setLoadedPricing] = useState<Record<string, any>>({})

  const [activeTemplateId, setActiveTemplateId] = useState('')
  const [equipmentListStyle, setEquipmentListStyle] = useState('full')
  const [pagesLayout, setPagesLayout] = useState<PagesLayout[]>([])
  const [visiblePages, setVisiblePages] = useState<string[]>([])
  const [defaultValidityDays, setDefaultValidityDays] = useState(30)
  const [defaultLeadTimeDays, setDefaultLeadTimeDays] = useState(30)
  const [defaultLeadTimeText, setDefaultLeadTimeText] = useState('após assinatura do contrato')
  const [defaultTariffAdjustment, setDefaultTariffAdjustment] = useState(8)
  const [defaultPaymentMethods, setDefaultPaymentMethods] = useState<string[]>([])
  const [newPaymentMethod, setNewPaymentMethod] = useState('')

  // Garantia de instalação e mão de obra (anos) — variável FIXA por companhia
  const [installationWarrantyYears, setInstallationWarrantyYears] = useState(2)
  interface ExecutionStage {
    name: string
    deadline: string
  }
  const [executionStages, setExecutionStages] = useState<ExecutionStage[]>([])
  const [indicators, setIndicators] = useState<{ inflation: string; interest: string }>({
    inflation: '5',
    interest: '1',
  })
  const [activeTab, setActiveTab] = useState(searchParams.get('tab') || 'general')

  // Config de desconto (nível companhia, guardada dentro de pricing)
  const [discountEnabled, setDiscountEnabled] = useState(false)
  const [discountType, setDiscountType] = useState('percent')
  const [discountValue, setDiscountValue] = useState(0)
  const [allUsers, setAllUsers] = useState<any[]>([])
  const [userDiscountModalOpen, setUserDiscountModalOpen] = useState(false)
  const [selectedMember, setSelectedMember] = useState<any>(null)

  // Campos fixos por template (variable_schema do Gerador) — gravados em templates_config
  const [generatorTemplates, setGeneratorTemplates] = useState<GeneratorTemplate[]>([])
  const [loadedTemplatesConfig, setLoadedTemplatesConfig] = useState<Record<string, any>>({})
  const [fixedFieldsModalTpl, setFixedFieldsModalTpl] = useState<GeneratorTemplate | null>(null)
  const [previewingTplId, setPreviewingTplId] = useState<string | null>(null)
  const [activatingTplId, setActivatingTplId] = useState<string | null>(null)

  const isAdmin =
    user?.role === 'User_elektra' || user?.role_company === 'admin' || user?.role === 'User_owner'

  useEffect(() => {
    if (!companyId) return
    let cancelled = false
    ;(async () => {
      try {
        setLoading(true)
        const rec = await pb
          .collection('proposal_settings')
          .getFirstListItem(`company_id="${companyId}"`)
          .catch(() => null)
        if (cancelled) return
        if (rec) {
          setSettingsId(rec.id)
          const pricing =
            typeof rec.pricing === 'string' ? safeParse(rec.pricing) : rec.pricing || {}
          setLoadedPricing(pricing)
          setActiveTemplateId(rec.active_template_id || '')
          // "none" foi removido do seletor — companhia com 'none' gravado cai
          // em 'full' (fallback seguro, sem migração de dados)
          setEquipmentListStyle(
            pricing.equipment_list_style === 'compact' || pricing.equipment_list_style === 'generic'
              ? pricing.equipment_list_style
              : 'full',
          )
          setVisiblePages(Array.isArray(rec.visible_pages) ? rec.visible_pages : [])
          const layout =
            typeof rec.pages_layout === 'string' ? safeParse(rec.pages_layout) : rec.pages_layout
          setPagesLayout(
            Array.isArray(layout) && layout.length > 0
              ? layout
              : [{ id: 'page-1', elements: FIXED_ELEMENT_OPTIONS.map((e) => e.id) }],
          )
          setDefaultValidityDays(Number(rec.default_validity_days ?? 30))
          setDefaultLeadTimeDays(Number(rec.default_lead_time_days ?? 30))
          setDefaultLeadTimeText(rec.default_lead_time_text || 'após assinatura do contrato')
          setDefaultPaymentMethods(
            Array.isArray(rec.default_payment_methods) ? rec.default_payment_methods : [],
          )
          setDefaultTariffAdjustment(Number(rec.default_tariff_adjustment ?? 8))
          setInstallationWarrantyYears(Number(rec.installation_warranty_years ?? 2) || 2)
          const stages =
            typeof rec.execution_stages === 'string'
              ? safeParse(rec.execution_stages)
              : rec.execution_stages
          setExecutionStages(
            Array.isArray(stages)
              ? stages.map((s: any) => ({
                  name: String(s?.name ?? ''),
                  deadline: String(s?.deadline ?? ''),
                }))
              : [],
          )
          const ind =
            typeof rec.indicators === 'string' ? safeParse(rec.indicators) : rec.indicators || {}
          setIndicators({
            inflation: String(ind.inflation ?? '5'),
            interest: String(ind.interest ?? '1'),
          })
          setDiscountEnabled(pricing.discount_enabled === true)
          setDiscountType(pricing.discount_type || 'percent')
          setDiscountValue(Number(pricing.discount_value ?? 0))
          const tc =
            typeof rec.templates_config === 'string'
              ? safeParse(rec.templates_config)
              : rec.templates_config
          setLoadedTemplatesConfig(tc && typeof tc === 'object' ? tc : {})
        }
      } catch (err: any) {
        if (!cancelled)
          toast({
            variant: 'destructive',
            title: 'Erro',
            description: err?.message || 'Falha ao carregar configurações',
          })
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [companyId])

  // Templates do Gerador com variable_schema (mesma chamada usada pelo hook de preview)
  useEffect(() => {
    let cancelled = false
    fetchTemplatesWithSchema()
      .then((tpls) => {
        if (!cancelled) setGeneratorTemplates(tpls)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  // Equipe da companhia (para configuração de desconto por usuário)
  useEffect(() => {
    if (!companyId || !isAdmin) return
    let cancelled = false
    pb.collection('users')
      .getFullList({ filter: `company_id="${companyId}"`, sort: 'name' })
      .then((recs) => {
        if (!cancelled) setAllUsers(recs as any[])
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [companyId, isAdmin])

  const persist = async (data: Record<string, any>) => {
    if (settingsId) {
      await pb.collection('proposal_settings').update(settingsId, data)
    } else {
      const rec = await pb
        .collection('proposal_settings')
        .create({ company_id: companyId, ...data })
      setSettingsId(rec.id)
    }
  }

  // MERGE de pricing: preserva simultaneity_factors e demais chaves existentes
  const mergePricing = (updates: Record<string, any>) => {
    const next = { ...loadedPricing, ...updates }
    setLoadedPricing(next)
    return next
  }

  const handleSaveGeneral = async () => {
    setSaving(true)
    try {
      await persist({
        active_template_id: activeTemplateId,
        default_validity_days: Number(defaultValidityDays) || 0,
        default_lead_time_days: Number(defaultLeadTimeDays) || 0,
        default_lead_time_text: defaultLeadTimeText,
        default_payment_methods: defaultPaymentMethods,
        default_tariff_adjustment: Number(defaultTariffAdjustment) || 0,
        installation_warranty_years: Number(installationWarrantyYears) || 2,
        execution_stages: executionStages
          .filter((s) => s.name.trim() !== '' || s.deadline.trim() !== '')
          .map((s) => ({ name: s.name.trim(), deadline: s.deadline.trim() })),
      })
      toast({ title: 'Sucesso', description: 'Configurações gerais salvas.' })
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Erro',
        description: err?.message || 'Falha ao salvar',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleSaveDesign = async () => {
    setSaving(true)
    try {
      const pricing = mergePricing({ equipment_list_style: equipmentListStyle })
      await persist({
        pricing,
        visible_pages: visiblePages,
        pages_layout: pagesLayout,
      })
      toast({ title: 'Sucesso', description: 'Template e Design salvos.' })
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Erro',
        description: err?.message || 'Falha ao salvar',
      })
    } finally {
      setSaving(false)
    }
  }

  // Salva os campos fixos de UM template em templates_config[templateId] com MERGE
  // profundo (nunca substitui proposal_settings nem toca em pricing).
  const handleSaveTemplateFixedFields = async (templateId: string, values: Record<string, any>) => {
    setSaving(true)
    try {
      const nextConfig = deepMerge(loadedTemplatesConfig, {
        [templateId]: { ...loadedTemplatesConfig[templateId], ...values },
      })
      await persist({ templates_config: nextConfig })
      setLoadedTemplatesConfig(nextConfig)
      toast({ title: 'Sucesso', description: 'Campos fixos do template salvos.' })
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Erro',
        description: err?.message || 'Falha ao salvar campos fixos',
      })
    } finally {
      setSaving(false)
    }
  }

  // Preview mockado: reusa previewTemplate → hook templates_preview.js (devolve view_url).
  // O hook já aplica templates_config[templateId] da companhia por cima dos dados de exemplo.
  const handlePreviewTemplate = async (tpl: GeneratorTemplate) => {
    setPreviewingTplId(tpl.id)
    try {
      const sampleFixed: Record<string, any> = {}
      for (const f of getFixedFields(tpl)) {
        if (f.default !== undefined) sampleFixed[f.key] = f.default
      }
      const res = await previewTemplate(tpl.id, sampleFixed, companyId)
      const url = res?.view_url || res?.preview_url
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer')
      } else {
        toast({
          variant: 'destructive',
          title: 'Prévia indisponível',
          description: 'O Gerador não retornou a prévia deste template.',
        })
      }
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Erro na visualização',
        description: err?.message || 'Falha ao solicitar a prévia do template.',
      })
    } finally {
      setPreviewingTplId(null)
    }
  }

  // Ativa o template da companhia: mesmo save com MERGE da aba Geral —
  // grava SOMENTE active_template_id (nunca pricing, nunca templates_config).
  const handleActivateTemplate = async (templateId: string) => {
    setActivatingTplId(templateId)
    try {
      await persist({ active_template_id: templateId })
      setActiveTemplateId(templateId)
      toast({ title: 'Sucesso', description: 'Template ativado para a companhia.' })
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Erro',
        description: err?.message || 'Falha ao ativar template',
      })
    } finally {
      setActivatingTplId(null)
    }
  }

  const handleSaveIndicators = async () => {
    setSaving(true)
    try {
      await persist({ indicators })
      toast({ title: 'Sucesso', description: 'Indicadores salvos.' })
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Erro',
        description: err?.message || 'Falha ao salvar',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleSaveDiscounts = async () => {
    setSaving(true)
    try {
      const pricing = mergePricing({
        discount_enabled: discountEnabled,
        discount_type: discountType,
        discount_value: Number(discountValue) || 0,
      })
      await persist({ pricing })
      toast({ title: 'Sucesso', description: 'Configuração de desconto salva.' })
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Erro',
        description: err?.message || 'Falha ao salvar',
      })
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="p-8 flex justify-center items-center min-h-[400px]">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Configurações da Proposta</h2>
        <p className="text-muted-foreground">
          Padrões usados na geração das propostas comerciais desta companhia.
        </p>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid w-full grid-cols-4 max-w-2xl">
          <TabsTrigger value="general">Geral</TabsTrigger>
          <TabsTrigger value="design">Template e Design</TabsTrigger>
          <TabsTrigger value="indicators">Indicadores</TabsTrigger>
          {isAdmin && <TabsTrigger value="discounts">Descontos</TabsTrigger>}
        </TabsList>

        {/* ABA GERAL */}
        <TabsContent value="general" className="mt-4 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Padrões Gerais</CardTitle>
              <CardDescription>
                O template ativo é escolhido na aba Template e Design.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
                <div className="space-y-2">
                  <Label>Validade padrão (dias)</Label>
                  <Input
                    type="number"
                    min={0}
                    value={defaultValidityDays}
                    onChange={(e) => setDefaultValidityDays(Number(e.target.value))}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Prazo de entrega padrão (dias)</Label>
                  <Input
                    type="number"
                    min={0}
                    value={defaultLeadTimeDays}
                    onChange={(e) => setDefaultLeadTimeDays(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="space-y-2 max-w-md">
                <Label>Texto do prazo de entrega</Label>
                <Input
                  value={defaultLeadTimeText}
                  onChange={(e) => setDefaultLeadTimeText(e.target.value)}
                />
              </div>
              <div className="space-y-2 max-w-md">
                <Label>Reajuste tarifário anual padrão (%)</Label>
                <Input
                  type="number"
                  step="0.1"
                  min={0}
                  value={defaultTariffAdjustment}
                  onChange={(e) => setDefaultTariffAdjustment(Number(e.target.value))}
                />
              </div>
              <div className="space-y-2 max-w-md">
                <Label htmlFor="installation-warranty">
                  Garantia de instalação e mão de obra (anos)
                </Label>
                <Input
                  id="installation-warranty"
                  type="number"
                  min={0}
                  value={installationWarrantyYears}
                  onChange={(e) => setInstallationWarrantyYears(Number(e.target.value))}
                />
              </div>
              <div className="space-y-2 max-w-2xl">
                <Label>Etapas de execução</Label>
                <p className="text-xs text-muted-foreground">
                  Etapas exibidas nas propostas (ex.: Vistoria — Até 3 dias). Aplicadas a todas as
                  propostas da companhia.
                </p>
                <div className="space-y-2">
                  {executionStages.map((stage, idx) => (
                    <div key={idx} className="flex gap-2 items-center">
                      <Input
                        value={stage.name}
                        placeholder="Nome da etapa (ex.: Vistoria)"
                        onChange={(e) =>
                          setExecutionStages(
                            executionStages.map((s, i) =>
                              i === idx ? { ...s, name: e.target.value } : s,
                            ),
                          )
                        }
                      />
                      <Input
                        value={stage.deadline}
                        placeholder="Prazo (ex.: Até 3 dias)"
                        onChange={(e) =>
                          setExecutionStages(
                            executionStages.map((s, i) =>
                              i === idx ? { ...s, deadline: e.target.value } : s,
                            ),
                          )
                        }
                      />
                      <Button
                        variant="outline"
                        size="icon"
                        aria-label={`Remover etapa ${idx + 1}`}
                        onClick={() =>
                          setExecutionStages(executionStages.filter((_, i) => i !== idx))
                        }
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setExecutionStages([...executionStages, { name: '', deadline: '' }])
                  }
                >
                  <Plus className="mr-2 h-4 w-4" /> Adicionar etapa
                </Button>
              </div>
              <div className="space-y-2 max-w-md">
                <Label>Formas de pagamento padrão</Label>
                <div className="flex flex-wrap gap-2">
                  {defaultPaymentMethods.map((m) => (
                    <Badge key={m} variant="secondary" className="gap-1">
                      {m}
                      <button
                        type="button"
                        onClick={() =>
                          setDefaultPaymentMethods(defaultPaymentMethods.filter((x) => x !== m))
                        }
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Input
                    value={newPaymentMethod}
                    placeholder="Ex.: Pix, Cartão 12x"
                    onChange={(e) => setNewPaymentMethod(e.target.value)}
                  />
                  <Button
                    variant="outline"
                    onClick={() => {
                      const v = newPaymentMethod.trim()
                      if (v && !defaultPaymentMethods.includes(v)) {
                        setDefaultPaymentMethods([...defaultPaymentMethods, v])
                      }
                      setNewPaymentMethod('')
                    }}
                  >
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              <Button onClick={handleSaveGeneral} disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Salvar Geral
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ABA TEMPLATE E DESIGN */}
        <TabsContent value="design" className="mt-4 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Lista de Equipamentos</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2 max-w-md">
                <TooltipProvider delayDuration={200}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Label className="cursor-help border-b border-dotted border-muted-foreground/40 w-fit">
                        Lista de equipamentos na proposta
                      </Label>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xs text-xs">
                      Define como os equipamentos serão exibidos na proposta comercial.
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <Select value={equipmentListStyle} onValueChange={setEquipmentListStyle}>
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione o estilo" />
                  </SelectTrigger>
                  <SelectContent>
                    {EQUIPMENT_STYLE_OPTIONS.map((o) => (
                      <SelectItem key={o.id} value={o.id}>
                        {o.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2">
                <EquipmentListPreviewPopover
                  value={equipmentListStyle}
                  onSelect={setEquipmentListStyle}
                />
                <span className="text-xs text-muted-foreground">
                  Veja um exemplo de como a lista fica na proposta.
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                Escolha quais equipamentos aparecem na proposta enviada ao cliente — a lista do kit
                da negociação continua completa internamente.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Campos fixos por template</CardTitle>
              <CardDescription>
                Valores padrão de cada template, usados quando o campo não vem do cliente.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {generatorTemplates.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Não foi possível carregar os templates do Gerador.
                </p>
              )}
              {generatorTemplates.map((tpl) => {
                const isActive = activeTemplateId === tpl.id
                return (
                  <div
                    key={tpl.id}
                    className={`flex items-center justify-between border-b py-2 ${
                      isActive ? 'bg-primary/5 -mx-2 px-2 rounded' : ''
                    }`}
                  >
                    <div>
                      <p className="text-sm font-medium flex items-center gap-2">
                        {tpl.name || tpl.id}
                        {isActive && <Badge>Ativo</Badge>}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {getFixedFields(tpl).length} campo(s) fixo(s)
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={previewingTplId === tpl.id}
                        onClick={() => handlePreviewTemplate(tpl)}
                      >
                        {previewingTplId === tpl.id && (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        )}
                        Visualizar
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isActive || activatingTplId === tpl.id}
                        onClick={() => handleActivateTemplate(tpl.id)}
                      >
                        {activatingTplId === tpl.id && (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        )}
                        {isActive ? 'Ativo' : 'Ativar'}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setFixedFieldsModalTpl(tpl)}
                      >
                        Configurar
                      </Button>
                    </div>
                  </div>
                )
              })}
            </CardContent>
          </Card>

          <Button onClick={handleSaveDesign} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Salvar Template e Design
          </Button>
        </TabsContent>

        {/* ABA INDICADORES */}
        <TabsContent value="indicators" className="mt-4 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Indicadores Financeiros</CardTitle>
              <CardDescription>Usados na projeção da análise financeira.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-md">
                <div className="space-y-2">
                  <Label>Inflação anual (%)</Label>
                  <Input
                    value={indicators.inflation}
                    onChange={(e) => setIndicators({ ...indicators, inflation: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Taxa de juros anual (%)</Label>
                  <Input
                    value={indicators.interest}
                    onChange={(e) => setIndicators({ ...indicators, interest: e.target.value })}
                  />
                </div>
              </div>
              <Button onClick={handleSaveIndicators} disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Salvar Indicadores
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ABA DESCONTOS */}
        {isAdmin && (
          <TabsContent value="discounts" className="mt-4 space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Desconto Padrão da Companhia</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center gap-2">
                  <Switch
                    checked={discountEnabled}
                    onCheckedChange={setDiscountEnabled}
                    id="discount-enabled"
                  />
                  <Label htmlFor="discount-enabled">Permitir desconto nas propostas</Label>
                </div>
                {discountEnabled && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-md">
                    <div className="space-y-2">
                      <Label>Tipo</Label>
                      <Select value={discountType} onValueChange={setDiscountType}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="percent">Percentual (%)</SelectItem>
                          <SelectItem value="value">Valor (R$)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label>{discountType === 'percent' ? 'Desconto (%)' : 'Desconto (R$)'}</Label>
                      <Input
                        type="number"
                        min={0}
                        value={discountValue}
                        onChange={(e) => setDiscountValue(Number(e.target.value))}
                      />
                    </div>
                  </div>
                )}
                <Button onClick={handleSaveDiscounts} disabled={saving}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Salvar Descontos
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Desconto Máximo por Usuário</CardTitle>
                <CardDescription>Limite comercial de cada membro da equipe.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {allUsers.length === 0 && (
                  <p className="text-sm text-muted-foreground">Nenhum usuário encontrado.</p>
                )}
                {allUsers.map((u) => (
                  <div key={u.id} className="flex items-center justify-between border-b py-2">
                    <div>
                      <p className="text-sm font-medium">{u.name || u.email}</p>
                      <p className="text-xs text-muted-foreground">
                        Desconto máximo: {Number(u.max_discount ?? 0)}%
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSelectedMember(u)
                        setUserDiscountModalOpen(true)
                      }}
                    >
                      Configurar
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>

      <UserDiscountConfigModal
        open={userDiscountModalOpen}
        onOpenChange={setUserDiscountModalOpen}
        member={selectedMember}
      />

      <TemplateFixedFieldsModal
        open={!!fixedFieldsModalTpl}
        onOpenChange={(o) => {
          if (!o) setFixedFieldsModalTpl(null)
        }}
        templateName={fixedFieldsModalTpl?.name || fixedFieldsModalTpl?.id || ''}
        fields={getFixedFields(fixedFieldsModalTpl)}
        currentConfig={(fixedFieldsModalTpl && loadedTemplatesConfig[fixedFieldsModalTpl.id]) || {}}
        companyId={companyId}
        templateId={fixedFieldsModalTpl?.id || undefined}
        onSave={async (values) => {
          if (fixedFieldsModalTpl) {
            await handleSaveTemplateFixedFields(fixedFieldsModalTpl.id, values)
          }
        }}
      />
    </div>
  )
}

function safeParse(v: string): Record<string, any> {
  try {
    return JSON.parse(v)
  } catch (_) {
    return {}
  }
}
