export function friendlyFailure(t, row) {
  const code = row?.lastErrorCode || 'default'
  return t(`syncErrors.${code}`, {
    defaultValue: t('syncErrors.default'),
    invoice: row?.invoiceUid || row?.saleNumber || '',
  })
}
