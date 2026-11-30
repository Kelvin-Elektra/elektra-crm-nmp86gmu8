import { useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import {
  CONTRACT_VARIABLES,
  VARIABLE_SECTION_LABELS,
  type ContractVariable,
} from '@/lib/contract-variables'

interface VariableMenuProps {
  /** Chamado com o caminho da variável escolhida (ex.: lead.name). */
  onSelect: (path: string) => void
  className?: string
}

const ORDERED_SECTIONS = ['lead', 'negotiation', 'sizing', 'financial', 'company'] as const

/**
 * Lista pesquisável das variáveis que o gerador de documentos substitui no texto.
 * Mostra nome amigável e exemplo de valor; clicar (ou Enter) insere no modelo.
 */
export function VariableMenu({ onSelect, className }: VariableMenuProps) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase()
    const matches = CONTRACT_VARIABLES.filter(
      (v) => !q || v.label.toLowerCase().includes(q) || v.path.toLowerCase().includes(q),
    )
    return ORDERED_SECTIONS.map((section) => ({
      section,
      label: VARIABLE_SECTION_LABELS[section],
      variables: matches.filter((v) => v.section === section),
    })).filter((g) => g.variables.length > 0)
  }, [query])

  const flatMatches = grouped.flatMap((g) => g.variables)
  const activeIndex = 0 // Enter sempre insere o primeiro resultado da busca

  return (
    <div className={cn('flex flex-col overflow-hidden', className)}>
      <div className="border-b p-2">
        <div className="relative">
          <Search
            className="text-muted-foreground pointer-events-none absolute left-2.5 top-2.5 h-4 w-4"
            aria-hidden
          />
          <Input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && flatMatches[activeIndex]) {
                e.preventDefault()
                onSelect(flatMatches[activeIndex].path)
              }
            }}
            placeholder="Buscar variável…"
            aria-label="Buscar variável"
            className="h-8 pl-8 text-sm"
          />
        </div>
      </div>
      <div className="max-h-72 overflow-y-auto" role="listbox" aria-label="Variáveis disponíveis">
        {grouped.length === 0 && (
          <p className="text-muted-foreground p-3 text-sm">Nenhuma variável encontrada.</p>
        )}
        {grouped.map((group) => (
          <div key={group.section}>
            <p className="bg-muted/60 text-muted-foreground sticky top-0 px-3 py-1.5 text-xs font-medium uppercase tracking-wide">
              {group.label}
            </p>
            {group.variables.map((v) => (
              <VariableRow key={v.path} variable={v} onSelect={onSelect} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function VariableRow({
  variable,
  onSelect,
}: {
  variable: ContractVariable
  onSelect: (path: string) => void
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected="false"
      onClick={() => onSelect(variable.path)}
      className="hover:bg-accent flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="text-sm font-medium">{variable.label}</span>
      <span className="text-muted-foreground text-xs">
        {variable.example} <span className="text-muted-foreground/70">· {variable.path}</span>
      </span>
    </button>
  )
}
