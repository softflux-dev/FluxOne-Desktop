import { v4 as uuid } from 'uuid';
import { moneyText } from '../lib/currencyText.js';
import {
  ACTIVITY_ACTION,
  CASH_MOVEMENT_TYPE,
  INVOICE_TYPE,
  NOTIFICATION_AUDIENCE,
  NOTIFICATION_SOURCE,
  PAYMENT_STATUS,
} from '../config/constants.js';
import { success, error } from '../shared/utils/response.js';
import { money } from '../shared/utils/money.util.js';
import { requireDrawer } from '../shared/utils/sale.util.js';
import { printPayload, publicInvoiceDetail, publicItem, sumInvoiceLineTotals } from '../shared/utils/invoice.util.js';
import * as invoiceModel from '../models/invoice.model.js';
import * as returnModel from '../models/return.model.js';
import * as saleModel from '../models/sale.model.js';
import * as activityModel from '../models/activity.model.js';
import * as notificationModel from '../models/notification.model.js';
import * as outboxHooks from '../modules/sync/outboxHooks.js';
import * as posCounterModel from '../models/posCounter.model.js';

// Return selected invoice lines (itemIds = invoice_items.id)
export function create(req, res) {
  try {
    const scope = invoiceModel.cashierInvoiceScope(req.auth.employeeId);
    const invoice = invoiceModel.findByUid(req.params.id, scope);
    if (!invoice) return error(res, 'Invoice not found', 404);
    const drawer = requireDrawer(
      req.auth.employeeId,
      'Open cash drawer before processing a return'
    );
    if (invoice.type === INVOICE_TYPE.RETURN) return error(res, 'Invoice has already been returned', 400);

    const result = invoiceModel.runTx(() => {
      if (returnModel.findOpenExchangeTab(invoice.id)) {
        throw Object.assign(new Error('Finish or void the open exchange tab before returning'), { statusCode: 409 });
      }

      const byId = new Map(invoiceModel.listItems(invoice.id, scope).map((line) => [line.id, line]));
      const selected = [...new Set(req.body.itemIds)].map((id) => {
        const line = byId.get(id);
        if (!line || line.isReturned) {
          const message = line ? `Line already returned: ${id}` : `Invoice line not found: ${id}`;
          throw Object.assign(new Error(message), { statusCode: 400 });
        }
        return line;
      });
      const refundAmount = money(selected.reduce((s, line) => s + Number(line.lineTotal), 0));
      const counter = posCounterModel.resolveCounterForSync(invoice.counterId);
      const child = invoiceModel.insertInvoice({
        cashDrawerId: drawer.id,
        employeeId: req.auth.employeeId,
        counterId: counter?.id ?? null,
        type: INVOICE_TYPE.RETURN,
        paymentStatus: PAYMENT_STATUS.RETURN,
        originalInvoiceId: invoice.id,
        parentInvoiceUid: invoice.parentInvoiceUid ?? invoice.invoiceUid,
        itemCount: selected.length,
        ...sumInvoiceLineTotals(selected),
        total: refundAmount,
        tendered: 0,
        changeDue: 0,
        netDue: 0,
      });
      const invoiceId = child.id;
      const returnedItems = selected.map((line) => {
        const item = { ...line, id: uuid(), invoiceId, originalItemId: line.id, isReturned: 1 };
        invoiceModel.insertItem(item);
        // Shared stock writer — same as exchange checkout
        saleModel.incrementStock(line.productId, line.qty);
        saleModel.insertSaleInventory({
          id: uuid(),
          productId: line.productId,
          qtyDelta: line.qty,
          reason: 'return',
          invoiceId,
        });
        return item;
      });

      saleModel.insertSaleCashMovement({
        id: uuid(),
        cashDrawerId: drawer.id,
        type: CASH_MOVEMENT_TYPE.REFUND_OUT,
        amount: refundAmount,
        invoiceId,
      });

      invoiceModel.insertHistory({
        id: uuid(),
        invoiceId,
        actorId: req.auth.employeeId,
        text: `Returned ${selected.length} line(s); refund ${moneyText(refundAmount)}`,
      });

      activityModel.insertActivity({
        id: uuid(),
        employeeId: req.auth.employeeId,
        action: ACTIVITY_ACTION.RETURN,
        entityType: 'invoice',
        entityId: invoiceId,
        details: JSON.stringify({
          itemIds: selected.map((i) => i.id),
          refundAmount,
        }),
      });

      notificationModel.insert({
        id: uuid(),
        employeeId: req.auth.employeeId,
        source: NOTIFICATION_SOURCE.SYSTEM,
        audience: NOTIFICATION_AUDIENCE.CASHIER,
        title: 'Return completed',
        body: `Invoice ${child.invoiceUid} — refund ${moneyText(refundAmount)}`,
      });

      outboxHooks.queueRefundEvent({
        invoice: child,
        returnedItems,
        refundAmount,
        employee: { id: req.auth.employeeId },
        counter,
      });

      const bundle = invoiceModel.getBundle(invoiceId, scope);
      const stocks = selected.map((line) => ({
        productId: line.productId,
        sku: line.sku,
        productDisplayId: line.productDisplayId,
        stock: returnModel.getStock(line.productId)?.stock ?? null,
      }));

      return {
        invoice: publicInvoiceDetail(bundle.invoice),
        items: bundle.items.map(publicItem),
        taxes: bundle.taxes,
        store: bundle.store,
        history: bundle.history,
        refundAmount,
        returnedItems: returnedItems.map(publicItem),
        stocks,
        print: printPayload(bundle, {
          slipType: 'return',
          refundAmount,
          returnedItems,
        }),
      };
    });

    return success(res, result);
  } catch (err) {
    return error(res, err.message || 'Return failed', err.statusCode || 500, err.code || null);
  }
}
