import { useState, useDeferredValue } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, formatMoneyExact } from '@/lib/formatCurrency'
import { unitBreakdown } from '@/lib/cartMath'
import PageHeader from '@/components/shared/PageHeader'
import BundleProductThumbnail from '@/components/shared/BundleProductThumbnail'
import PaginationBar from '@/components/shared/Pagination'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import ItemFilters from '@/components/feature/admin/ItemFilters'
import ItemTable from '@/components/feature/admin/ItemTable'
import ItemEditDialog from '@/components/feature/admin/ItemEditDialog'
import VariantDetailsDialog from '@/components/feature/admin/VariantDetailsDialog'
import BundleDetailsDialog from '@/components/feature/admin/BundleDetailsDialog'
import { useAdminProducts } from '@/hooks/useAdminProducts'
import { ADMIN_ITEM_PAGE_SIZE } from '@/config/products'
import { cn } from '@/lib/utils'
import { useAppDispatch } from '@/rtk/hooks'
import { fetchAdminProductChildren } from '@/rtk/features/admin/adminSlice'

function SingleDetailsDialog({ product, open, onClose }) {
  const { t } = useTranslation()
  const pricing = product ? unitBreakdown(product) : null
  const dash = t('shared.emDash', { defaultValue: '—' })

  return (
    <Dialog open={open} onOpenChange={(value) => !value && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              {t('itemsRate.productTypes.single')}
            </Badge>
            <span className="font-mono text-xs text-muted-foreground">
              {product?.displayId || t('shared.productIdUnavailable')}
            </span>
          </div>
          <DialogTitle>
            {t('itemsRate.singleDetailsTitle', { name: product?.name || '' })}
          </DialogTitle>
          <DialogDescription>
            {t('itemsRate.singleDetailsDescription')}
          </DialogDescription>
        </DialogHeader>

        {product && pricing && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <BundleProductThumbnail
                src={product.imageUrl}
                alt={product.name}
              />
              <div className="text-sm text-muted-foreground">
                {product.category}
                {product.subCategory ? ` · ${product.subCategory}` : ''}
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border p-4 text-sm">
              <dt className="text-muted-foreground">
                {t('itemsRate.colSellingPrice')}
              </dt>
              <dd className="text-right font-medium">
                {formatMoneyExact(pricing.price)}
              </dd>
              <dt className="text-muted-foreground">
                {t('itemsRate.colDiscount')}
              </dt>
              <dd className="text-right">
                {pricing.discountPct > 0 ? `${pricing.discountPct}%` : dash}
              </dd>
              <dt className="text-muted-foreground">
                {t('itemsRate.colTax')}
              </dt>
              <dd className="text-right">
                <span className="block font-medium">
                  {formatMoneyExact(pricing.taxAmount)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {pricing.taxPct > 0
                    ? `${pricing.taxPct}%`
                    : t('itemsRate.taxExempt')}
                </span>
              </dd>
              <dt className="text-muted-foreground">
                {t('itemsRate.colFinalPrice')}
              </dt>
              <dd className="text-right font-semibold">
                {formatMoney(pricing.final)}
              </dd>
            </dl>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export default function ItemsRatePage() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const [filters, setFilters] = useState({
    query: '',
    categoryId: '',
    sub: '',
  })
  const deferredFilters = useDeferredValue(filters)
  const filtersPending =
    JSON.stringify(deferredFilters) !== JSON.stringify(filters)
  const [page, setPage] = useState(1)
  const [editTarget, setEditTarget] = useState(null)
  const [variantTarget, setVariantTarget] = useState(null)
  const [bundleTarget, setBundleTarget] = useState(null)
  const [singleTarget, setSingleTarget] = useState(null)

  const {
    products,
    total,
    pageCount,
    categories,
    isLoading,
    refetch,
  } = useAdminProducts({
    ...deferredFilters,
    page,
    pageSize: ADMIN_ITEM_PAGE_SIZE,
  })

  const safePage = Math.min(page, pageCount)

  // Handle filter change
  const handleFilterChange = (next) => {
    setFilters(next)
    setPage(1)
  }

  const handleRatesSaved = () => {
    refetch()
    if (variantTarget?.id) {
      dispatch(fetchAdminProductChildren(variantTarget.id))
    }
  }

  // Render
  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      {/* Page header */}
      <PageHeader
        title={t('itemsRate.title')}
        subtitle={t('itemsRate.subtitle')}
      />

      {/* Item filters */}
      <Card className="overflow-visible border-border shadow-sm">
        <CardContent className="space-y-4 overflow-visible p-4">
          <ItemFilters
            filters={filters}
            categories={categories}
            onChange={handleFilterChange}
          />
          {/* Item table */}
          {isLoading ? (
            <div className="space-y-2 py-2">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-10 animate-pulse rounded-lg bg-muted/70"
                />
              ))}
            </div>
          ) : (
            <div
              className={cn(
                'transition-opacity duration-200',
                filtersPending && 'opacity-60',
              )}
            >
              <ItemTable
                products={products}
                onOpen={setEditTarget}
                onView={setVariantTarget}
                onViewSingle={setSingleTarget}
                onViewBundle={setBundleTarget}
              />
            </div>
          )}
          {/* Pagination */}
          <PaginationBar
            page={safePage}
            pageCount={pageCount}
            totalLabel={t('itemsRate.totalLabel', { count: total })}
            onPageChange={setPage}
          />
        </CardContent>
      </Card>

      <VariantDetailsDialog
        parent={variantTarget}
        open={Boolean(variantTarget)}
        onClose={() => setVariantTarget(null)}
        onEdit={setEditTarget}
      />
      <BundleDetailsDialog
        bundle={bundleTarget}
        open={Boolean(bundleTarget)}
        onClose={() => setBundleTarget(null)}
      />
      <SingleDetailsDialog
        product={singleTarget}
        open={Boolean(singleTarget)}
        onClose={() => setSingleTarget(null)}
      />

      {/* Item edit dialog */}
      <ItemEditDialog
        product={editTarget}
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        onSaved={handleRatesSaved}
      />
    </div>
  )
}
