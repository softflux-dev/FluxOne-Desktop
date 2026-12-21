import { v4 as uuid } from 'uuid';
import { moneyText } from '../lib/currencyText.js';
import {
  ACTIVITY_ACTION,
  CASH_MOVEMENT_TYPE,
  ERROR_CODE,
  INVOICE_TYPE,
  NOTIFICATION_AUDIENCE,
  NOTIFICATION_SOURCE,
  PAYMENT_STATUS,
  TAB_MODE,
} from '../config/constants.js';
import { success, error } from '../shared/utils/response.js';
import { money } from '../shared/utils/money.util.js';
import {
  assertCartQtyAllowed,
  publicTab,
  requireDrawer,
  stockLowMessage,
} from '../shared/utils/sale.util.js';
import * as saleModel from '../models/sale.model.js';
import * as activityModel from '../models/activity.model.js';
import * as notificationModel from '../models/notification.model.js';
import * as catalogModel from '../models/catalog.model.js';
import * as invoiceModel from '../models/invoice.model.js';
import { snapshotLine } from '../shared/utils/exchange.util.js';
import { checkoutExchange } from '../modules/pos/checkoutExchange.js';
import { printPayload, publicInvoiceDetail, publicItem } from '../shared/utils/invoice.util.js';
import * as outboxHooks from '../modules/sync/outboxHooks.js';
import * as posCounterModel from '../models/posCounter.model.js';

function canViewTab(tab, scope) {
  return !tab.exchangeInvoiceId || Boolean(invoiceModel.findById(tab.exchangeInvoiceId, scope));
}

function givenForExchangeTab(tab, scope) {
  if (tab.mode !== TAB_MODE.EXCHANGE || !tab.exchangeInvoiceId) return [];
  let ids = [];
  try {
    ids = JSON.parse(tab.exchangedItemIds || '[]');
  } catch {
    ids = [];
  }
  if (!ids.length) return [];
  const idSet = new Set(ids);
  return invoiceModel
    .listItems(tab.exchangeInvoiceId, scope)
    .filter((line) => idSet.has(line.id) && !line.isReturned)
    .map(snapshotLine);
}

// List open sale tabs (+ items)
export function listTabs(req, res) {
  try {
    const { employeeId } = req.auth;
    const drawer = requireDrawer(employeeId);
    const scope = invoiceModel.cashierInvoiceScope(employeeId);
    const tabs = saleModel.listOpenTabs(employeeId, drawer.id)
      .filter((tab) => canViewTab(tab, scope))
      .map((tab) => publicTab(tab, saleModel.listItems(tab.id), { given: givenForExchangeTab(tab, scope) }));
    return success(res, { tabs, cashDrawerId: drawer.id });
  } catch (err) {
    return error(res, err.message || 'Failed to list tabs', err.statusCode || 500, err.code || null);
  }
}

// New tab (+)
export function createTab(req, res) {
  try {
    const drawer = requireDrawer(req.auth.employeeId);
    const tab = saleModel.runTx(() =>
      saleModel.createTab({
        id: uuid(),
        cashDrawerId: drawer.id,
        employeeId: req.auth.employeeId,
        authSessionId: req.auth.sessionId,
      })
    );
    return success(res, { tab: publicTab(tab, []) }, 201);
  } catch (err) {
    return error(res, err.message || 'Failed to create tab', err.statusCode || 500, err.code || null);
  }
}

// Delete / void tab
export function deleteTab(req, res) {
  try {
    const drawer = requireDrawer(req.auth.employeeId);
    const tab = saleModel.findOpenTab(req.params.id, req.auth.employeeId);
    if (!tab || tab.cashDrawerId !== drawer.id) return error(res, 'Sale tab not found', 404);
    const openCount = saleModel.countOpenTabs(req.auth.employeeId, drawer.id);
    if (openCount <= 1) return error(res, 'At least one sale tab must remain open', 400);
    saleModel.runTx(() => {
      saleModel.voidTab(tab.id, req.auth.employeeId);
    });
    return success(res, { deleted: true, id: tab.id });
  } catch (err) {
    return error(res, err.message || 'Failed to delete tab', err.statusCode || 500, err.code || null);
  }
}

// Add item by sku or productId
export function addItem(req, res) {
  try {
    const drawer = requireDrawer(req.auth.employeeId);
    const tab = saleModel.findOpenTab(req.params.id, req.auth.employeeId);
    if (!tab || tab.cashDrawerId !== drawer.id) return error(res, 'Sale tab not found', 404);

    const product = req.body.productId
      ? catalogModel.findProductById(req.body.productId)
      : catalogModel.findBySkuOrBarcode(req.body.sku);
    if (!product) return error(res, 'Product not found', 404);
    // Never sell variant parent rows — cart must use child / single / bundle ids
    if (product.isVariantParent || product.productType === 'variant') {
      return error(res, 'Select a variant option before adding to cart', 400);
    }

    const qty = req.body.qty ?? 1;
    const existing = saleModel.findItemByProduct(tab.id, product.id);
    const nextQty = (existing?.qty || 0) + qty;
    const stockCheck = assertCartQtyAllowed(product, nextQty);

    const line = saleModel.runTx(() => {
      if (existing) {
        return saleModel.updateItemQty(existing.id, tab.id, nextQty);
      }
      return saleModel.addItem({
        id: uuid(),
        tabId: tab.id,
        productId: product.id,
        sku: product.sku,
        name: product.name,
        qty,
        unitPrice: product.price,
        // sale_tab_items.discount is a per-unit amount; product.discount is a percent
        discount: (Number(product.price) * (Number(product.discount) || 0)) / 100,
      });
    });

    return success(
      res,
      {
        item: line,
        stock: stockCheck.stock,
        lowStock: stockCheck.lowStock,
        warning: stockCheck.lowStock ? stockLowMessage(stockCheck.stock) : null,
      },
      201
    );
  } catch (err) {
    return error(res, err.message || 'Failed to add item', err.statusCode || 500, err.code || null);
  }
}

// Update line qty
export function updateItem(req, res) {
  try {
    const drawer = requireDrawer(req.auth.employeeId);
    const tab = saleModel.findOpenTab(req.params.id, req.auth.employeeId);
    if (!tab || tab.cashDrawerId !== drawer.id) return error(res, 'Sale tab not found', 404);
    const existing = saleModel.findItem(req.params.lineId, tab.id);
    if (!existing) return error(res, 'Cart line not found', 404);

    const qty = req.body.qty;
    if (qty > 0) {
      const product = catalogModel.findProductById(existing.productId);
      if (!product) return error(res, 'Product not found', 404);
      assertCartQtyAllowed(product, qty);
    }

    const item = saleModel.updateItemQty(existing.id, tab.id, qty);
    return success(res, { item });
  } catch (err) {
    return error(res, err.message || 'Failed to update item', err.statusCode || 500, err.code || null);
  }
}

// Remove line
export function removeItem(req, res) {
  try {
    const drawer = requireDrawer(req.auth.employeeId);
    const tab = saleModel.findOpenTab(req.params.id, req.auth.employeeId);
    if (!tab || tab.cashDrawerId !== drawer.id) return error(res, 'Sale tab not found', 404);
    const ok = saleModel.removeItem(req.params.lineId, tab.id);
    if (!ok) return error(res, 'Cart line not found', 404);
    return success(res, { deleted: true, id: req.params.lineId });
  } catch (err) {
    return error(res, err.message || 'Failed to remove item', err.statusCode || 500, err.code || null);
  }
}

// Bill totals — actual, after discount, N taxes, total
export function totals(req, res) {
  try {
    const drawer = requireDrawer(req.auth.employeeId);
    const tab = saleModel.findOpenTab(req.params.id, req.auth.employeeId);
    if (!tab || tab.cashDrawerId !== drawer.id) return error(res, 'Sale tab not found', 404);
    const scope = invoiceModel.cashierInvoiceScope(req.auth.employeeId);
    if (!canViewTab(tab, scope)) return error(res, 'Sale tab not found', 404);
    const items = saleModel.listItems(tab.id);
    const bill = saleModel.computeTotals(items);
    // Recompute exchanged credit from remaining given lines — never trust a stored value
    const givenLines = givenForExchangeTab(tab, scope);
    const exchangedCredit = money(
      givenLines.reduce((s, line) => s + Number(line.lineTotal || 0), 0),
    );
    const netDue =
      tab.mode === TAB_MODE.EXCHANGE ? money(bill.total - exchangedCredit) : bill.total;
    return success(res, {
      tabId: tab.id,
      mode: tab.mode,
      actual: bill.actual,
      afterDiscount: bill.afterDiscount,
      taxes: bill.taxes,
      taxTotal: bill.taxTotal,
      total: bill.total,
      exchangedCredit: tab.mode === TAB_MODE.EXCHANGE ? exchangedCredit : 0,
      netDue,
    });
  } catch (err) {
    return error(res, err.message || 'Failed to compute totals', err.statusCode || 500, err.code || null);
  }
}

// Checkout (cash only) — exchange mode is handled here (not only exchange.routes).
export function checkout(req, res) {
  try {
    const drawer = requireDrawer(req.auth.employeeId);
    const tab = saleModel.findOpenTab(req.params.id, req.auth.employeeId);
    if (!tab || tab.cashDrawerId !== drawer.id) return error(res, 'Sale tab not found', 404);
    if (tab.mode === TAB_MODE.EXCHANGE) {
      // Exchange checkout: shared handler used when tab.mode === exchange
      return checkoutExchange(req, res, { drawer, tab });
    }

    const cartItems = saleModel.listItems(tab.id).filter((i) => Number(i.qty) > 0);
    if (!cartItems.length) {
      return error(res, 'Cart is empty', 400, ERROR_CODE.EMPTY_CART);
    }

    const bill = saleModel.computeTotals(cartItems);
    const tendered = money(req.body.tendered);
    if (tendered < bill.total) {
      return error(res, 'Tendered amount is less than total', 400, ERROR_CODE.INSUFFICIENT_TENDER);
    }
    const changeDue = money(tendered - bill.total);

    const result = invoiceModel.runTx(() => {
      if (!saleModel.findOpenTab(tab.id, req.auth.employeeId)) {
        throw Object.assign(new Error('Sale tab is closed'), { statusCode: 409 });
      }
      for (const line of bill.lineDetails) {
        saleModel.assertAndDecrementStock(line.productId, line.qty);
      }
      const counter = posCounterModel.resolveCounterForSync();
      const invoice = invoiceModel.insertInvoice({
        cashDrawerId: drawer.id,
        employeeId: req.auth.employeeId,
        counterId: counter?.id ?? null,
        type: INVOICE_TYPE.SALE,
        paymentStatus: PAYMENT_STATUS.PAID,
        itemCount: bill.lineDetails.length,
        subtotal: bill.afterDiscount,
        discount: bill.discountTotal,
        tax: bill.taxTotal,
        total: bill.total,
        tendered,
        changeDue,
        netDue: 0,
      });
      const invoiceId = invoice.id;

      const saleItems = [];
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
        invoiceModel.insertItem(item);
        saleItems.push(item);
        saleModel.insertSaleInventory({
          id: uuid(),
          productId: line.productId,
          qtyDelta: -line.qty,
          reason: 'sale',
          invoiceId,
        });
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

      saleModel.insertSaleCashMovement({
        id: uuid(),
        cashDrawerId: drawer.id,
        type: CASH_MOVEMENT_TYPE.SALE_IN,
        amount: bill.total,
        invoiceId,
      });

      saleModel.markTabCheckedOut(tab.id);
      const newTab = saleModel.createTab({
        id: uuid(),
        cashDrawerId: drawer.id,
        employeeId: req.auth.employeeId,
        authSessionId: req.auth.sessionId,
      });

      activityModel.insertActivity({
        id: uuid(),
        employeeId: req.auth.employeeId,
        action: ACTIVITY_ACTION.SALE,
        entityType: 'invoice',
        entityId: invoiceId,
        details: JSON.stringify({ total: bill.total, tendered, changeDue }),
      });

      notificationModel.insert({
        id: uuid(),
        employeeId: req.auth.employeeId,
        source: NOTIFICATION_SOURCE.SYSTEM,
        audience: NOTIFICATION_AUDIENCE.CASHIER,
        title: 'Sale completed',
        body: `Invoice ${invoice.invoiceUid} — ${moneyText(bill.total)}`,
      });

      outboxHooks.queueSaleEvent({
        invoice,
        items: saleItems,
        taxes: bill.taxes,
        employee: { id: req.auth.employeeId },
        counter,
      });

      const bundle = invoiceModel.getBundle(invoiceId);
      return {
        invoice: publicInvoiceDetail(invoice),
        items: bundle.items.map(publicItem),
        taxes: bundle.taxes,
        store: bundle.store,
        print: printPayload(bundle),
        closedTabId: tab.id,
        newTab: publicTab(newTab, []),
      };
    });

    return success(res, result, 201);
  } catch (err) {
    return error(res, err.message || 'Checkout failed', err.statusCode || 500, err.code || null);
  }
}
