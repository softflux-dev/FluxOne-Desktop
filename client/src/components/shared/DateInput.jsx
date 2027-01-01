import { useState } from 'react'
import { addDays, addMonths, format, parseISO, startOfMonth, startOfWeek } from 'date-fns'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

/** Shared select look for invoice / log / item filter bars. */
export const FILTER_SELECT_CLASS =
  'h-10 cursor-pointer rounded-lg border border-border bg-background px-2 text-sm text-foreground disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-50'

function CalendarPicker({ label, value, min, max, onSelect }) {
  const { i18n } = useTranslation()
  const urdu = i18n.language.startsWith('ur')
  const [open, setOpen] = useState(false)
  const [month, setMonth] = useState(() => startOfMonth(new Date()))
  const today = format(new Date(), 'yyyy-MM-dd')
  const first = startOfWeek(month)
  const allowed = date => (!min || date >= min) && (!max || date <= max)
  const select = date => {
    onSelect(date)
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={next => {
      if (next) setMonth(startOfMonth(parseISO(value || (allowed(today) ? today : min || max))))
      setOpen(next)
    }}>
      <PopoverTrigger type="button" aria-label={label} className="cursor-pointer">
        <CalendarDays className="size-4" />
      </PopoverTrigger>
      <PopoverContent dir="ltr" aria-label={label}>
        <div className="flex items-center justify-between">
          <strong aria-live="polite">{month.toLocaleString(urdu ? 'ur-PK' : 'en', { month: 'long', year: 'numeric' })}</strong>
          {[-1, 1].map(step => (
            <button key={step} type="button" className="rounded p-1 hover:bg-muted"
              aria-label={format(addMonths(month, step), 'MMMM yyyy')}
              onClick={() => setMonth(addMonths(month, step))}>
              {step < 0 ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-7 text-center">
          {Array.from({ length: 7 }, (_, i) => (
            <span key={i} className="py-1 text-xs text-muted-foreground">
              {addDays(first, i).toLocaleDateString(urdu ? 'ur-PK' : 'en', { weekday: 'short' })}
            </span>
          ))}
          {Array.from({ length: 42 }, (_, i) => {
            const day = addDays(first, i)
            const date = format(day, 'yyyy-MM-dd')
            return (
              <button key={date} type="button" aria-label={date} aria-pressed={date === value}
                aria-current={date === today ? 'date' : undefined}
                disabled={!allowed(date)} onClick={() => select(date)}
                className={`h-9 rounded-sm border-2 focus-visible:outline-2 focus-visible:outline-black disabled:opacity-30 ${
                  date === value ? 'border-black bg-[#0078ff] font-bold text-white'
                    : 'border-transparent enabled:hover:bg-muted'
                } ${date !== value && day.getMonth() !== month.getMonth() ? 'text-muted-foreground' : ''}`}>
                {day.getDate()}
              </button>
            )
          })}
        </div>
        <div className="flex justify-between text-primary">
          <button type="button" onClick={() => select('')}>{urdu ? 'صاف کریں' : 'Clear'}</button>
          <button type="button" disabled={!allowed(today)} className="disabled:opacity-40"
            onClick={() => select(today)}>{urdu ? 'آج' : 'Today'}</button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export default function DateRangeInput({ from, to, onChange }) {
  const { t } = useTranslation()
  return (
    <div className="flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-border bg-background px-3 shadow-sm focus-within:ring-2 focus-within:ring-primary/30">
      <CalendarDays aria-hidden="true" className="size-4 text-primary" />
      {['from', 'to'].map((key) => (
        <div key={key} className="flex h-10 items-center gap-1.5 text-sm">
          {key === 'from' ? t('shared.dateFrom') : t('shared.dateTo')}
          <input
            type="date"
            aria-label={key === 'from' ? t('shared.dateFrom') : t('shared.dateTo')}
            className="bg-transparent font-medium text-foreground focus-visible:outline-black [&::-webkit-calendar-picker-indicator]:hidden"
            value={key === 'from' ? from : to}
            min={key === 'to' && from ? from : undefined}
            max={key === 'from' && to ? to : undefined}
            onChange={(event) => {
              const input = event.currentTarget
              if (!input.value || input.validity.valid) onChange(key, input.value)
            }}
          />
          <CalendarPicker
            label={key === 'from' ? t('shared.dateFrom') : t('shared.dateTo')}
            value={key === 'from' ? from : to}
            min={key === 'to' ? from : ''}
            max={key === 'from' ? to : ''}
            onSelect={date => onChange(key, date)}
          />
        </div>
      ))}
    </div>
  )
}
