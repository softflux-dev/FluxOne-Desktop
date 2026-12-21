import { success, error } from '../shared/utils/response.js';
import {
  publicItem,
  publicInvoiceRow,
  publicInvoiceDetail,
  printPayload,
} from '../shared/utils/invoice.util.js';
import * as invoiceModel from '../models/invoice.model.js';

// Re-export for any older imports that expected printPayload on the controller
export { printPayload };

// List — date + time-to-time + invoice ID search
export function list(req, res) {
  try {
    const q = req.validatedQuery || {};
    const scope = invoiceModel.cashierInvoiceScope(req.auth.employeeId);
    const documents = invoiceModel.listInvoices(q, { ...scope, includeHistory: true });
    const latestBySale = new Map();
    const invoices = [];
    for (const document of documents) {
      const rootUid = document.visibleParentInvoiceUid ?? document.invoiceUid;
      const row = publicInvoiceRow(document);
      if (!latestBySale.has(rootUid)) latestBySale.set(rootUid, row);
      if (document.matchesFilters) invoices.push(row);
    }
    return success(res, { invoices, count: invoices.length, latestInvoices: [...latestBySale.values()] });
  } catch (err) {
    return error(res, err.message || 'Failed to list invoices', err.statusCode || 500, err.code || null);
  }
}

// Detail
export function getById(req, res) {
  try {
    const scope = invoiceModel.cashierInvoiceScope(req.auth.employeeId);
    const bundle = invoiceModel.getBundleByUid(req.params.id, scope);
    if (!bundle) return error(res, 'Invoice not found', 404);
    const parent = bundle.invoice.visibleParentInvoiceUid
      ? invoiceModel.findByUid(bundle.invoice.visibleParentInvoiceUid, scope)
      : null;
    return success(res, {
      invoice: publicInvoiceDetail(bundle.invoice),
      parentInvoice: parent ? publicInvoiceRow(parent) : null,
      childInvoices: invoiceModel.listChildInvoices(bundle.invoice, scope).map(publicInvoiceRow),
      items: bundle.items.map(publicItem),
      taxes: bundle.taxes,
      store: bundle.store,
      history: bundle.history,
    });
  } catch (err) {
    return error(res, err.message || 'Failed to load invoice', err.statusCode || 500, err.code || null);
  }
}

// Print / reprint slip
export function print(req, res) {
  try {
    const scope = invoiceModel.cashierInvoiceScope(req.auth.employeeId);
    const bundle = invoiceModel.getBundleByUid(req.params.id, { ...scope, includeAllocations: false });
    if (!bundle) return error(res, 'Invoice not found', 404);
    return success(res, {
      print: printPayload(bundle),
      invoice: publicInvoiceRow(bundle.invoice),
      items: bundle.items.map(publicItem),
      taxes: bundle.taxes,
      store: bundle.store,
    });
  } catch (err) {
    return error(res, err.message || 'Failed to load print payload', err.statusCode || 500, err.code || null);
  }
}
