import { useTranslation } from 'react-i18next'
import { Input } from '@/components/ui/input'
import DateRangeInput, { FILTER_SELECT_CLASS } from '@/components/shared/DateInput'
import ClearFiltersButton from '@/components/shared/ClearFiltersButton'

const EMPTY_FILTERS = {
  q: '',
  from: '',
  to: '',
  type: '',
}

export default function InvoiceFilters({ filters, onChange, onSubmitReference }) {
  const { t } = useTranslation()
  const set = (key, value) => onChange({ ...filters, [key]: value })
  const hasFilters = Object.values(filters).some(Boolean)

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-border bg-muted/30 p-3">
        <Input
          value={filters.q}
          onChange={(e) => set('q', e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            onSubmitReference(e.currentTarget.value)
          }}
          aria-label={t('invoices.searchPlaceholder')}
          placeholder={t('invoices.searchPlaceholder')}
          className="h-10 min-w-[200px] flex-1 bg-background"
        />
        <DateRangeInput from={filters.from} to={filters.to} onChange={set} />
        <select
          aria-label={t('invoices.typeFilterAria')}
          value={filters.type}
          onChange={(e) => set('type', e.target.value)}
          className={FILTER_SELECT_CLASS}
        >
          <option value="">{t('invoices.allTypes')}</option>
          <option value="Sale">{t('invoices.typeSale')}</option>
          <option value="Return">{t('invoices.typeReturn')}</option>
          <option value="Exchange">{t('invoices.typeExchange')}</option>
        </select>
        <ClearFiltersButton
          disabled={!hasFilters}
          onClick={() => onChange({ ...EMPTY_FILTERS })}
        />
      </div>
      <p className="text-xs text-muted-foreground">{t('invoices.filtersHint')}</p>
    </div>
  )
}
