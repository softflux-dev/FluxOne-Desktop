import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

function getPageItems(current, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)

  // Shift the five-page window at the ends so nearby buttons stay visible.
  const start = Math.max(2, Math.min(current - 2, pages - 5))
  const end = start + 4
  const items = [1]

  if (start > 2) items.push(start === 3 ? 2 : 'start-gap')
  for (let n = start; n <= end; n += 1) items.push(n)
  if (end < pages - 1) items.push(end === pages - 2 ? pages - 1 : 'end-gap')

  return [...items, pages]
}

/** Shared pagination for invoices, activity logs, and items. */
export default function PaginationBar({
  page,
  pageCount,
  totalLabel,
  onPageChange,
  className,
  disabled = false,
}) {
  const { t } = useTranslation()
  const pages = Math.max(1, pageCount)
  const current = Math.min(Math.max(1, page), pages)
  const pageItems = getPageItems(current, pages)

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-sm text-muted-foreground',
        className,
      )}
    >
      <span>{totalLabel}</span>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || current <= 1}
          onClick={() => onPageChange(current - 1)}
        >
          {t('shared.paginationPrev')}
        </Button>

        {pageItems.map((item) =>
          typeof item === 'number' ? (
            <PageNum
              key={item}
              n={item}
              active={item === current}
              disabled={disabled}
              onClick={() => onPageChange(item)}
            />
          ) : (
            <span key={item} className="px-1 text-muted-foreground" aria-hidden>
              …
            </span>
          ),
        )}

        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || current >= pages}
          onClick={() => onPageChange(current + 1)}
        >
          {t('shared.paginationNext')}
        </Button>
      </div>
    </div>
  )
}

function PageNum({ n, active = false, disabled, onClick }) {
  return (
    <Button
      type="button"
      size="sm"
      variant={active ? 'default' : 'outline'}
      disabled={disabled}
      aria-current={active ? 'page' : undefined}
      className="min-w-8"
      onClick={onClick}
    >
      {n}
    </Button>
  )
}
