/**
 * Exchange checkout orchestration — sale checkout delegates here when
 * tab.mode === exchange. Keep sale/return controllers thin; juniors look here
 * for the full exchange write path.
 */
import { v4 as uuid } from 'uuid';
import { moneyText } from '../../lib/currencyText.js';
import {
  ACTIVITY_ACTION,
  CASH_MOVEMENT_TYPE,
  ERROR_CODE,
  INVOICE_TYPE,
  NOTIFICATION_AUDIENCE,
  NOTIFICATION_SOURCE,
  PAYMENT_STATUS,
} from '../../config/constants.js';
import { success, error } from '../../shared/utils/response.js';
import { money } from '../../shared/utils/money.util.js';
import { publicTab } from '../../shared/utils/sale.util.js';
import { printPayload, publicInvoiceDetail, publicItem } from '../../shared/utils/invoice.util.js';
import { lineFingerprint } from '../../shared/utils/fingerprint.js';
import { snapshotLine } from '../../shared/utils/exchange.util.js';
import * as invoiceModel from '../../models/invoice.model.js';
import * as exchangeModel from '../../models/exchange.model.js';
import * as saleModel from '../../models/sale.model.js';
import * as activityModel from '../../models/activity.model.js';
import * as notificationModel from '../../models/notification.model.js';
import * as outboxHooks from '../sync/outboxHooks.js';
import * as posCounterModel from '../../models/posCounter.model.js';

export function checkoutExchange(req, res, { drawer, tab }) {
  try {
    const cartItems = saleModel.listItems(tab.id).filter((i) => Number(i.qty) > 0);
    if (!cartItems.length) {
      return error(res, 'Cart is empty', 400, ERROR_CODE.EMPTY_CART);
    }

    const replacementFingerprint = lineFingerprint(cartItems);
    if (replacementFingerprint === tab.exchangedFingerprint) {
      return error(
        res,
        'Replacement is the same as the original.',
        400,
        ERROR_CODE.SAME_REPLACEMENT
      );
    }

    let exchangedItemIds = [];
    try {
      exchangedItemIds = JSON.parse(tab.exchangedItemIds || '[]');
    } catch {
      exchangedItemIds = [];
    }
    if (!exchangedItemIds.length || !tab.exchangeInvoiceId) {
      return error(res, 'Exchange tab is missing original invoice lines', 400);
    }

    const scope = invoiceModel.cashierInvoiceScope(req.auth.employeeId);
    const invoice = invoiceModel.findById(tab.exchangeInvoiceId, scope);
    if (!invoice) return error(res, 'Invoice not found', 404);
    if (invoice.type === INVOICE_TYPE.RETURN) return error(res, 'Cannot exchange a returned invoice', 400);

    const originalItems = invoiceModel.listItems(invoice.id, scope);
    const exchangedLines = originalItems.filter((i) => exchangedItemIds.includes(i.id) && !i.isReturned);
    if (exchangedLines.length !== exchangedItemIds.length) {
      return error(res, 'Original exchange lines are no longer on the invoice', 400);
    }

    const bill = saleModel.computeTotals(cartItems);
    // Recompute exchanged credit from the remaining given lines — never trust a stored or client-sent value
    const exchangedCredit = money(
      exchangedLines.reduce((s, line) => s + Number(line.lineTotal || 0), 0),
    );
    const netDue = money(bill.total - exchangedCredit);

    const tendered = money(req.body.tendered);
    if (netDue > 0 && tendered < netDue) {
      return error(res, 'Tendered amount is less than net due', 400, ERROR_CODE.INSUFFICIENT_TENDER);
    }

    const cashIn = netDue > 0 ? netDue : 0;
    const cashOut = netDue < 0 ? money(Math.abs(netDue)) : 0;
    const changeDue = netDue > 0 ? money(tendered - netDue) : cashOut;
    const paymentStatus = netDue === 0 ? PAYMENT_STATUS.PAID : PAYMENT_STATUS.ADJUST;

    const result = invoiceModel.runTx(() => {
      const currentTab = saleModel.findOpenTab(tab.id, req.auth.employeeId);
      if (!currentTab || currentTab.exchangedItemIds !== tab.exchangedItemIds) {
        throw Object.assign(new Error('Exchange tab is closed or has changed'), { statusCode: 409 });
      }
      const eligible = new Set(invoiceModel.listItems(invoice.id, scope).filter((line) => !line.isReturned).map((line) => line.id));
      if (exchangedLines.some((line) => !eligible.has(line.id))) {
        throw Object.assign(new Error('Original exchange lines are no longer available'), { statusCode: 409 });
      }

      const counter = posCounterModel.resolveCounterForSync();
      const child = invoiceModel.insertInvoice({
        cashDrawerId: drawer.id,
        employeeId: req.auth.employeeId,
        counterId: counter?.id ?? null,
        type: INVOICE_TYPE.EXCHANGE,
        paymentStatus,
        originalInvoiceId: invoice.id,
        parentInvoiceUid: invoice.parentInvoiceUid ?? invoice.invoiceUid,
        itemCount: bill.lineDetails.length,
        subtotal: bill.afterDiscount,
        discount: bill.discountTotal,
        tax: bill.taxTotal,
        total: bill.total,
        tendered: netDue > 0 ? tendered : 0,
        changeDue,
        netDue,
      });
      const invoiceId = child.id;
      const givenItems = exchangedLines.map((line) => {
        const item = { ...line, id: uuid(), invoiceId, originalItemId: line.id, isReturned: 1 };
        invoiceModel.insertItem(item);
        saleModel.incrementStock(line.productId, line.qty);
        saleModel.insertSaleInventory({
          id: uuid(),
          productId: line.productId,
          qtyDelta: line.qty,
          reason: 'exchange',
          invoiceId,
        });
        return item;
      });

      for (const line of bill.lineDetails) {
        saleModel.assertAndDecrementStock(line.productId, line.qty);
        saleModel.insertSaleInventory({
          id: uuid(),
          productId: line.productId,
          qtyDelta: -line.qty,
          reason: 'exchange',
          invoiceId,
        });
      }

      const receivedItems = [];
      for (const line of bill.lineDetails) {
        const item = {
          id: uuid(),
          invoiceId,
          productId: line.productId,
          sku: line.sku,
          productDisplayId: line.productDisplayId,
          name: line.name,
          variantLabel: line.variantLabel || null,
          qty: line.qty,
          unitPrice: line.unitPrice,
          discount: line.discount || 0,
          tax: line.lineTax,
          lineTotal: line.lineTotal,
        };
        receivedItems.push(item);
        invoiceModel.insertItem(item);
      }

      for (const tax of bill.taxes) {
        invoiceModel.insertTax({
          id: uuid(),
          invoiceId,
          taxRuleId: tax.id,
          name: tax.name,
          rate: tax.rate,
          amount: tax.amount,
        });
      }

      if (cashIn > 0) {
        saleModel.insertSaleCashMovement({
          id: uuid(),
          cashDrawerId: drawer.id,
          type: CASH_MOVEMENT_TYPE.SALE_IN,
          amount: cashIn,
          invoiceId,
        });
      }
      if (cashOut > 0) {
        saleModel.insertSaleCashMovement({
          id: uuid(),
          cashDrawerId: drawer.id,
          type: CASH_MOVEMENT_TYPE.REFUND_OUT,
          amount: cashOut,
          invoiceId,
        });
      }

      exchangeModel.insertEvent({
        id: uuid(),
        invoiceId,
        tabId: tab.id,
        exchangedFingerprint: tab.exchangedFingerprint,
        replacementFingerprint,
        exchangedCredit,
        replacementTotal: bill.total,
        netDue,
        itemsJson: JSON.stringify({
          given: exchangedLines.map(snapshotLine),
          received: receivedItems.map(publicItem),
        }),
      });

      invoiceModel.insertHistory({
        id: uuid(),
        invoiceId,
        actorId: req.auth.employeeId,
        text: `Exchange: credit ${moneyText(exchangedCredit)} → replacement ${moneyText(bill.total)}; net ${moneyText(netDue)}`,
      });

      saleModel.markTabCheckedOut(tab.id);
      const newTab = saleModel.createTab({
        id: uuid(),
        cashDrawerId: drawer.id,
        employeeId: req.auth.employeeId,
        authSessionId: req.auth.sessionId,
      });

      // Single writer for activity_logs — used by auth, sale, cash drawer, sync
      activityModel.insertActivity({
        id: uuid(),
        employeeId: req.auth.employeeId,
        action: ACTIVITY_ACTION.EXCHANGE,
        entityType: 'invoice',
        entityId: invoiceId,
        details: JSON.stringify({
          exchangedCredit,
          replacementTotal: bill.total,
          netDue,
          tendered,
          changeDue,
        }),
      });

      // Audience-aware notification insert (legacy per-model writers removed)
      notificationModel.insert({
        id: uuid(),
        employeeId: req.auth.employeeId,
        source: NOTIFICATION_SOURCE.SYSTEM,
        audience: NOTIFICATION_AUDIENCE.CASHIER,
        title: 'Exchange completed',
        body: `Invoice ${child.invoiceUid} — net ${moneyText(netDue)}`,
      });

      outboxHooks.queueExchangeEvent({
        invoice: child,
        exchangedLines: givenItems,
        receivedLines: receivedItems,
        exchangedCredit,
        taxes: bill.taxes,
        employee: { id: req.auth.employeeId },
        counter,
      });

      const bundle = invoiceModel.getBundle(invoiceId, scope);
      return {
        invoice: publicInvoiceDetail(bundle.invoice),
        items: bundle.items.map(publicItem),
        taxes: bundle.taxes,
        store: bundle.store,
        history: bundle.history,
        exchangedCredit,
        replacementTotal: bill.total,
        netDue,
        tendered: netDue > 0 ? tendered : 0,
        changeDue,
        print: printPayload(bundle, {
          slipType: 'exchange',
          exchangedCredit,
          replacementTotal: bill.total,
          netDue,
          given: exchangedLines.map(snapshotLine),
          received: receivedItems.map(publicItem),
        }),
        closedTabId: tab.id,
        newTab: publicTab(newTab, []),
      };
    });

    return success(res, result, 201);
  } catch (err) {
    return error(
      res,
      err.message || 'Exchange checkout failed',
      err.statusCode || 500,
      err.code || null
    );
  }
}
