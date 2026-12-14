import { useState } from 'react'
import {
  Ban, ChevronDown, ChevronLeft, ChevronRight, Clock3, Eye, LockOpen, Mail,
  Monitor, MonitorOff, Pencil, Phone, Printer, RefreshCw, ScanLine, Search,
  UserCheck, UserX, Users, X,
} from 'lucide-react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import PageHeader from '@/components/shared/PageHeader'
import EditCashierDialog from '@/components/feature/admin/EditCashierDialog'
import { useAdminCashiers } from '@/hooks/useAdminCashiers'
import { useSync } from '@/hooks/useSync'
import { cn } from '@/lib/utils'

const PAGE_SIZES = [8, 16, 32]
const COLUMNS = [
  ['employee', 'min-w-40'],
  ['roleContact', 'min-w-40'],
  ['joiningDate', 'min-w-32'],
  ['workSchedule', 'min-w-44'],
  ['assignedHardware', 'min-w-40'],
  ['status', 'min-w-24'],
  ['actions', 'min-w-28'],
]

const joinedDateFormat = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric',
})
const joinedTimeFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit', hour12: true,
})
const weekDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const hardwareTypes = {
  computer: ['Computer', Monitor],
  printer: ['Printer', Printer],
  scanner: ['Scanner', ScanLine],
  telephone: ['Telephone', Phone],
}

function formatScheduleTime(time) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/.exec(time ?? '')
  if (!match) return null
  const hour = Number(match[1])
  return `${String(hour % 12 || 12).padStart(2, '0')}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`
}

function ScheduleRange({ start, end }) {
  const from = formatScheduleTime(start)
  const to = formatScheduleTime(end)
  if (!from && !to) return '—'
  return <span dir="ltr">{from || '—'} – {to || '—'}</span>
}

function JoiningDate({ value }) {
  const date = value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return '—'
  return (
    <time dateTime={date.toISOString()} className="block whitespace-nowrap">
      {joinedDateFormat.format(date)}
      <span className="block text-xs text-muted-foreground">{joinedTimeFormat.format(date).toUpperCase()}</span>
    </time>
  )
}

function WorkSchedule({ row, label }) {
  const days = weekDays.filter(day => row.workingDays.includes(day.toLowerCase()))
  const firstDay = weekDays.indexOf(days[0])
  const contiguous = days.length >= 3 && days.every((day, index) => weekDays[firstDay + index] === day)
  return (
    <div className="flex gap-1.5 text-xs">
      <Clock3 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="space-y-0.5 whitespace-normal">
        <ScheduleRange start={row.scheduleStart} end={row.scheduleEnd} />
        {(row.scheduleBreakStart || row.scheduleBreakEnd) && (
          <div className="text-muted-foreground">
            {label('break')} <ScheduleRange start={row.scheduleBreakStart} end={row.scheduleBreakEnd} />
          </div>
        )}
        {days.length > 0 && <div className="text-muted-foreground">{contiguous ? `${days[0]}–${days.at(-1)}` : days.join(', ')}</div>}
      </div>
    </div>
  )
}

function CashierIdentity({ cashier }) {
  return (
    <div className="flex items-center gap-2.5">
      <Avatar className="size-8">
        {cashier.pictureUrl && <AvatarImage src={cashier.pictureUrl} alt="" />}
        <AvatarFallback className="bg-primary text-xs font-semibold text-primary-foreground">
          {cashier.initials}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 space-y-0.5">
        <div className="truncate font-semibold text-foreground">{cashier.name}</div>
        <div className="truncate text-xs text-muted-foreground" title={cashier.displayId || undefined}>
          {cashier.displayId || '—'}
        </div>
      </div>
    </div>
  )
}

function hardwareType(type, fallback) {
  return hardwareTypes[type?.toLowerCase().replace(/s$/, '')] ?? [type || fallback, Monitor]
}

function Hardware({ row, label }) {
  const [open, setOpen] = useState(false)
  const devices = row.hardware
  if (!devices.length) return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <MonitorOff className="size-3.5" aria-hidden="true" />{label('notAssigned')}
    </span>
  )
  const types = [...new Map(devices.map(device => {
    const type = hardwareType(device.type, label('hardware'))
    return [type[0], type]
  })).values()]
  const deviceCount = new Set(devices.map(device => device.id)).size
  return (
    <ul className="space-y-0.5 text-xs">
      {types.slice(0, 2).map(([type, Icon], index) => (
        <li key={type} className="flex items-center gap-1">
          <Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {type}
          {index === 0 && (
            <Popover open={open} onOpenChange={setOpen}>
              <PopoverTrigger className="ms-0.5 inline-flex cursor-pointer items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium hover:bg-primary/10">
                {label('deviceCount', { count: deviceCount })}<ChevronDown className="size-3" aria-hidden="true" />
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[min(25rem,calc(100vw-2rem))] rounded-2xl p-3.5">
                <PopoverHeader className="relative pe-7">
                  <PopoverTitle>{label('hardwareDetails')}</PopoverTitle>
                  <PopoverDescription className="text-xs">{[row.name, row.displayId].filter(Boolean).join(' · ')}</PopoverDescription>
                  <Button type="button" size="icon-xs" variant="ghost" className="absolute end-0 top-0" aria-label={label('close')} onClick={() => setOpen(false)}>
                    <X />
                  </Button>
                </PopoverHeader>
                <div className="max-h-64 overflow-auto">
                  <table className="w-full text-start text-xs">
                    <thead className="border-b text-muted-foreground">
                      <tr>
                        <th scope="col" className="pb-1.5 text-start font-medium">{label('device')}</th>
                        <th scope="col" className="px-2 pb-1.5 text-start font-medium">{label('deviceType')}</th>
                        <th scope="col" className="pb-1.5 text-start font-medium">{label('timeSlot')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {devices.map((device, index) => (
                        <tr key={`${device.id}-${index}`} className="align-top">
                          <td className="py-2">
                            <div className="font-medium">{device.name || label('hardware')}</div>
                            <div className="text-muted-foreground">{device.displayId || '—'}</div>
                          </td>
                          <td className="px-2 py-2">{hardwareType(device.type, '—')[0]}</td>
                          <td className="py-2">
                            {device.allocationStart || device.allocationEnd
                              ? <ScheduleRange start={device.allocationStart} end={device.allocationEnd} />
                              : device.timeSlot || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </PopoverContent>
            </Popover>
          )}
        </li>
      ))}
    </ul>
  )
}

function StatCard({ icon: Icon, label, value, tone }) {
  return (
    <div className="flex items-center gap-3 rounded-2xl border border-border/70 bg-card p-4 shadow-xs">
      <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-xl', tone)}>
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
        <p className="text-xl font-bold leading-tight tabular-nums text-foreground">{value}</p>
      </div>
    </div>
  )
}

export default function CashiersPage() {
  const { t } = useTranslation()
  const { cashiers, branchStaff, isLoading, updateCashier, isUpdating, error, refetch } = useAdminCashiers()
  const { runSync, isLoading: syncing, isOnline } = useSync()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [type, setType] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0])
  const [viewId, setViewId] = useState(null)
  const [editId, setEditId] = useState(null)
  const [target, setTarget] = useState(null)

  const staff = branchStaff ?? cashiers
  const selected = staff.find(row => row.id === viewId)
  const editCashier = staff.find(row => row.canManage && row.id === editId)
  const types = [...new Set(staff.flatMap(row => row.hardware.map(device => device.type)).filter(Boolean))].sort()
  const search = query.trim().toLocaleLowerCase()
  const filtered = staff.filter(row => {
    const matchesStatus = !status || row.isActive === (status === 'active')
    const matchesType = !type || row.hardware.some(device => device.type === type)
    const values = [row.name, row.email, row.contactEmail, row.displayId, row.designation,
      ...row.hardware.flatMap(device => [device.name, device.displayId, device.code, device.id])]
    return matchesStatus && matchesType && values.some(value => value?.toLocaleLowerCase().includes(search))
  }).sort((a, b) => (Date.parse(b.joiningDate) || 0) - (Date.parse(a.joiningDate) || 0))
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const current = Math.min(page, pageCount)
  const start = (current - 1) * pageSize
  const end = Math.min(start + pageSize, filtered.length)

  const activeCount = cashiers.filter(row => row.isActive).length
  const inactiveCount = cashiers.length - activeCount
  const hasFilters = Boolean(query || status || type)

  const changeFilter = (setter) => (event) => {
    setter(event.target.value)
    setPage(1)
  }

  const clearFilters = () => {
    setQuery('')
    setStatus('')
    setType('')
    setPage(1)
  }

  async function changeAccess() {
    if (!target || isUpdating) return
    const result = await updateCashier(target.id, { isActive: !target.isActive })
    if (!result.success) {
      toast.error(result.error)
      return
    }
    setTarget(null)
    toast.success(t('cashiers.updatedToast', { name: target.name }))
  }

  const accessAction = target?.isActive ? 'block' : 'unblock'
  const label = (key, options) => t('cashierManagement.' + key, options)
  const statusBadge = (row) => (
    <Badge
      variant="outline"
      className={cn(
        'gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
        row.isActive
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'border-rose-500/25 bg-rose-500/10 text-rose-700 dark:text-rose-300',
      )}
    >
      <span className={cn('size-1.5 rounded-full', row.isActive ? 'bg-emerald-500' : 'bg-rose-500')} />
      {row.isActive ? t('cashiers.active') : label('inactive')}
    </Badge>
  )
  const fieldClass =
    'h-10 cursor-pointer rounded-xl border border-input bg-background px-3 text-sm outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-primary/20'

  return (
    <div className="flex flex-col gap-5 p-4 md:p-6">
      <PageHeader title={label('title')} />

      {/* Summary */}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          icon={Users}
          label={t('cashierManagement.totalCashiers', { defaultValue: 'Total cashiers' })}
          value={cashiers.length}
          tone="bg-[var(--brand-soft)] text-primary"
        />
        <StatCard
          icon={UserCheck}
          label={t('cashiers.active')}
          value={activeCount}
          tone="bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
        />
        <StatCard
          icon={UserX}
          label={label('inactive')}
          value={inactiveCount}
          tone="bg-slate-500/10 text-slate-600 dark:text-slate-300"
        />
      </div>

      <Card className="overflow-hidden rounded-2xl border-border/70 shadow-sm">
        <CardContent className="space-y-4 px-4 sm:px-6">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-56 flex-1 sm:max-w-sm">
              <Search className="pointer-events-none absolute start-3.5 top-3 size-4 text-muted-foreground" aria-hidden="true" />
              <Input
                className="h-10 rounded-xl bg-muted/30 ps-10 pe-9 focus-visible:bg-background"
                value={query}
                onChange={changeFilter(setQuery)}
                aria-label={label('search')}
                placeholder={label('search')}
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => { setQuery(''); setPage(1) }}
                  className="absolute end-3 top-3 cursor-pointer text-muted-foreground hover:text-foreground"
                  aria-label={t('shared.clear', { defaultValue: 'Clear' })}
                >
                  <X className="size-4" />
                </button>
              ) : null}
            </div>
            <select className={fieldClass} aria-label={label('status')} value={status} onChange={changeFilter(setStatus)}>
              <option value="">{label('allStatuses')}</option>
              <option value="active">{t('cashiers.active')}</option>
              <option value="inactive">{label('inactive')}</option>
            </select>
            <select className={fieldClass} aria-label={label('hardware')} value={type} onChange={changeFilter(setType)}>
              <option value="">{label('allHardware')}</option>
              {types.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
            {hasFilters ? (
              <Button type="button" variant="ghost" className="h-10 rounded-xl text-muted-foreground" onClick={clearFilters}>
                <X className="size-4" />
                {t('shared.clearFilters', { defaultValue: 'Clear filters' })}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="ms-auto h-10 rounded-xl border-primary/30 text-primary hover:bg-[var(--brand-soft)]"
              disabled={!isOnline || syncing}
              onClick={async () => {
                const result = await runSync()
                if (!result.success) toast.error(result.error)
              }}
            >
              <RefreshCw className={syncing ? 'animate-spin' : undefined} />
              {t('syncPage.syncNow')}
            </Button>
          </div>

          {/* Table */}
          <div>
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  {COLUMNS.map(([key, className]) => (
                    <TableHead key={key} className={cn('h-12 bg-slate-200 px-2 text-start text-xs font-medium uppercase text-slate-700 dark:bg-slate-800 dark:text-slate-200', className)}>
                      {label(key)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.slice(start, end).map(row => (
                  <TableRow key={row.id} className="h-[69px] border-border">
                    <TableCell className="whitespace-normal ps-4 py-3"><CashierIdentity cashier={row} /></TableCell>
                    <TableCell className="whitespace-normal py-3">
                      <div className="font-medium">{row.designation || (row.role === 'cashier' ? label('cashierRole') : '—')}</div>
                      <div className="mt-0.5 flex items-center gap-1.5 break-all text-xs text-muted-foreground">
                        <Mail className="size-3.5 shrink-0" aria-hidden="true" />{row.email === '—' ? row.contactEmail || '—' : row.email}
                      </div>
                    </TableCell>
                    <TableCell className="py-3"><JoiningDate value={row.joiningDate} /></TableCell>
                    <TableCell className="py-3"><WorkSchedule row={row} label={label} /></TableCell>
                    <TableCell className="py-3"><Hardware row={row} label={label} /></TableCell>
                    <TableCell className="py-3">{statusBadge(row)}</TableCell>
                    <TableCell className="py-3">
                      <div className="flex gap-2">
                        {row.canManage && (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="cursor-pointer text-sky-600 hover:text-sky-700 dark:text-sky-400"
                              aria-label={t('cashiers.editCashierAria', { name: row.name })}
                              title={t('cashiers.editCashierAria', { name: row.name })}
                              onClick={() => setEditId(row.id)}
                            >
                              <Pencil />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              disabled={isUpdating}
                              className={cn('cursor-pointer', row.isActive ? 'text-destructive' : 'text-emerald-600')}
                              aria-label={label(row.isActive ? 'block' : 'unblock', { name: row.name })}
                              title={label(row.isActive ? 'block' : 'unblock', { name: row.name })}
                              onClick={() => setTarget(row)}
                            >
                              {row.isActive ? <Ban /> : <LockOpen />}
                            </Button>
                          </>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="cursor-pointer text-muted-foreground"
                          aria-label={label('viewEmployee', { name: row.name })}
                          title={label('viewEmployee', { name: row.name })}
                          onClick={() => setViewId(row.id)}
                        >
                          <Eye />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {!filtered.length && (
                  <TableRow>
                    <TableCell colSpan={COLUMNS.length} className="py-12 text-center text-muted-foreground">
                      {isLoading ? label('loading') : error?.error || label('empty')}
                      {!isLoading && error?.error && (
                        <Button type="button" variant="ghost" className="ms-2" onClick={refetch}>{label('retry')}</Button>
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
            <label className="flex items-center gap-2">
              {label('rowsPerPage')}
              <select className="h-8 rounded-md border bg-muted/40 px-2 text-foreground" value={pageSize} onChange={event => {
                setPageSize(Number(event.target.value))
                setPage(1)
              }}>
                {PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
              </select>
            </label>
            <span className="ms-2">{label('pageRange', { start: end ? start + 1 : 0, end, total: filtered.length })}</span>
            <div className="ms-auto flex gap-1">
              <Button type="button" size="sm" variant="outline" disabled={current === 1} onClick={() => setPage(current - 1)}>
                <ChevronLeft className="rtl:rotate-180" />{label('previous')}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={current === pageCount} onClick={() => setPage(current + 1)}>
                {label('next')}<ChevronRight className="rtl:rotate-180" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(target)}
        onOpenChange={open => { if (!open && !isUpdating) setTarget(null) }}
        title={label(accessAction, { name: target?.name })}
        description={label(accessAction + 'Message', { name: target?.name })}
        busy={isUpdating}
        onConfirm={changeAccess}
      />

      <Dialog open={Boolean(selected)} onOpenChange={open => { if (!open) setViewId(null) }}>
        {selected && (
          <DialogContent className="gap-5 rounded-2xl sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{label('viewEmployee', { name: selected.name })}</DialogTitle>
              <DialogDescription>{selected.contactEmail || selected.email}</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl border border-border/70 bg-muted/30 p-3">
              <CashierIdentity cashier={selected} />
            </div>
            <dl className="grid grid-cols-[120px_1fr] items-center gap-x-4 gap-y-3.5 text-sm">
              <dt className="text-muted-foreground">{label('hardware')}</dt>
              <dd><Hardware row={selected} label={label} /></dd>
              <dt className="text-muted-foreground">{label('workingHours')}</dt>
              <dd><ScheduleRange start={selected.scheduleStart} end={selected.scheduleEnd} /></dd>
              {selected.workingDays.length > 0 && (
                <>
                  <dt className="text-muted-foreground">{label('workingDays')}</dt>
                  <dd className="flex flex-wrap gap-1">
                    {selected.workingDays.map(day => (
                      <span key={day} className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium">{day}</span>
                    ))}
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">{label('breakTime')}</dt>
              <dd><ScheduleRange start={selected.scheduleBreakStart} end={selected.scheduleBreakEnd} /></dd>
              <dt className="text-muted-foreground">{label('status')}</dt>
              <dd>{statusBadge(selected)}</dd>
            </dl>
            {selected.canManage && <Button
              type="button"
              variant="outline"
              className="justify-self-end rounded-xl"
              onClick={() => {
                setEditId(selected.id)
                setViewId(null)
              }}
            >
              {t('cashiers.editCashierTitle')}
            </Button>}
          </DialogContent>
        )}
      </Dialog>

      <EditCashierDialog
        open={Boolean(editCashier)}
        cashier={editCashier}
        saving={isUpdating}
        onClose={() => setEditId(null)}
        onSave={async (patch) => {
          const result = await updateCashier(editId, patch)
          if (result.success) {
            setEditId(null)
            toast.success(t('cashiers.updatedToast', { name: result.data.name }))
          }
          return result
        }}
      />
    </div>
  )
}
