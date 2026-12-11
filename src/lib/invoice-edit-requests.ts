export type InvoiceEditRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface InvoiceEditRequestAddonItem {
  description: string;
  qty: number;
  unit_price: number;
  total_price: number;
}

export interface InvoiceEditRequestRow {
  id: number;
  bubble_id: string;
  linked_invoice: string;
  invoice_number: string | null;
  linked_customer: string | null;
  customer_name: string | null;
  status: InvoiceEditRequestStatus;
  special_discount_type: 'fixed' | 'percent' | null;
  special_discount_value: number | null;
  special_discount_amount: number;
  special_discount_label: string | null;
  addon_items: InvoiceEditRequestAddonItem[];
  addon_items_total: number;
  net_amount_delta: number;
  invoice_total_before: number | null;
  estimated_total_after: number | null;
  reason: string;
  attachment_urls: string[];
  requested_by_user_id: string | null;
  requested_by_bubble_id: string | null;
  requested_by_name: string | null;
  requested_by_phone: string | null;
  requested_by_role: string | null;
  cancelled_at: string | null;
  cancelled_by_user_id: string | null;
  cancelled_by_name: string | null;
  reviewed_by_user_id: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  admin_remark: string | null;
  applied_at: string | null;
  applied_invoice_total_after: number | null;
  applied_item_bubble_ids: string[];
  created_at: string;
  updated_at: string;
  // Live fields joined from invoice
  invoice_id: number | null;
  live_invoice_number: string | null;
  live_total_amount: number | null;
  live_paid_amount: number | null;
  live_balance_due: number | null;
  live_percent_of_total_amount: number | null;
}

export interface InvoiceEditRequestCounts {
  pending: number;
  approved: number;
  rejected: number;
  cancelled: number;
  all: number;
}

export interface InvoiceLineItemSummary {
  id: number;
  bubble_id: string;
  description: string | null;
  qty: number | null;
  unit_price: number | null;
  amount: number | null;
  inv_item_type: string | null;
  is_a_package: boolean | null;
  sort: number | null;
}

export interface InvoiceEditRequestPreview {
  liveTotalAmount: number;
  livePaidAmount: number;
  liveBalanceDue: number;
  livePackageAmount: number;
  discountAmount: number;
  discountDescription: string | null;
  addonItemsTotal: number;
  liveNetDelta: number;
  hasActiveSst: boolean;
  currentSstAmount: number;
  projectedSstAmount: number;
  projectedTotalAfter: number;
  projectedBalanceDue: number;
  projectedPercentPaid: number;
}

export interface InvoiceEditRequestDetail {
  request: InvoiceEditRequestRow;
  items: InvoiceLineItemSummary[];
  preview: InvoiceEditRequestPreview;
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toNullableNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim());
  return Number.isFinite(num) ? num : null;
}

export function toNumber(raw: unknown, fallback = 0): number {
  const n = toNullableNumber(raw);
  return n === null ? fallback : n;
}

export function parseAddonItems(raw: unknown): InvoiceEditRequestAddonItem[] {
  let source = raw;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];

  const out: InvoiceEditRequestAddonItem[] = [];
  for (const entry of source) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const description = typeof obj.description === 'string' ? obj.description.trim() : String(obj.description ?? '').trim();
    const qty = toNumber(obj.qty, 1);
    const unitPrice = toNumber(obj.unit_price, 0);
    const rawTotal = toNullableNumber(obj.total_price);
    const totalPrice = rawTotal !== null ? round2(rawTotal) : round2(qty * unitPrice);
    if (!description && totalPrice === 0) continue;
    out.push({
      description: description || 'Addon Item',
      qty,
      unit_price: round2(unitPrice),
      total_price: totalPrice,
    });
  }
  return out;
}

export function parseStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v ?? '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '{}') return [];
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      return trimmed
        .slice(1, -1)
        .split(',')
        .map((s) => s.replace(/^"(.*)"$/, '$1').trim())
        .filter(Boolean);
    }
    return [trimmed];
  }
  return [];
}

export function formatCurrency(val: number | string | null | undefined): string {
  const num = toNullableNumber(val);
  if (num === null) return '—';
  const sign = num < 0 ? '-' : '';
  return `${sign}RM ${Math.abs(num).toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatSignedCurrency(val: number | string | null | undefined): string {
  const num = toNullableNumber(val);
  if (num === null) return '—';
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}RM ${Math.abs(num).toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function computeDiscountPreview(params: {
  specialDiscountType: 'fixed' | 'percent' | null;
  specialDiscountValue: number | null;
  specialDiscountAmount: number;
  specialDiscountLabel: string | null;
  livePackageAmount: number;
}): { amount: number; description: string | null; label: string } {
  const label = (params.specialDiscountLabel || 'Special Discount').trim() || 'Special Discount';
  const storedAmount = round2(Math.max(0, params.specialDiscountAmount || 0));
  const rawValue = params.specialDiscountValue !== null ? Number(params.specialDiscountValue) : null;

  let amount = 0;
  if (params.specialDiscountType === 'fixed') {
    amount = rawValue !== null && Number.isFinite(rawValue) && rawValue > 0 ? round2(rawValue) : storedAmount;
  } else if (params.specialDiscountType === 'percent') {
    if (params.livePackageAmount > 0 && rawValue !== null && Number.isFinite(rawValue) && rawValue > 0) {
      amount = round2((params.livePackageAmount * rawValue) / 100);
    } else {
      amount = storedAmount;
    }
  } else {
    amount = storedAmount;
  }

  if (amount <= 0) {
    return { amount: 0, description: null, label };
  }

  const description =
    params.specialDiscountType === 'percent' && rawValue !== null && Number.isFinite(rawValue)
      ? `${label} (${rawValue}%)`
      : `${label} (RM ${amount.toFixed(2)})`;

  return { amount, description, label };
}

export function computeApplyPreview(
  request: Pick<
    InvoiceEditRequestRow,
    | 'special_discount_type'
    | 'special_discount_value'
    | 'special_discount_amount'
    | 'special_discount_label'
    | 'addon_items'
    | 'addon_items_total'
  >,
  items: InvoiceLineItemSummary[],
  liveTotalAmount: number,
  livePaidAmount: number
): InvoiceEditRequestPreview {
  const livePackageAmount = round2(
    items
      .filter((it) => Boolean(it.is_a_package))
      .reduce((sum, it) => sum + (it.amount ?? 0), 0)
  );

  const discount = computeDiscountPreview({
    specialDiscountType: request.special_discount_type,
    specialDiscountValue: request.special_discount_value,
    specialDiscountAmount: request.special_discount_amount,
    specialDiscountLabel: request.special_discount_label,
    livePackageAmount,
  });

  const addonItemsTotal = round2(
    request.addon_items.length > 0
      ? request.addon_items.reduce((sum, it) => sum + it.total_price, 0)
      : request.addon_items_total
  );

  const activeSstItem = items.find(
    (it) => (it.inv_item_type || '').trim().toLowerCase() === 'sst' && (it.amount ?? 0) > 0
  );
  const hasActiveSst = Boolean(activeSstItem);
  const currentSstAmount = round2(activeSstItem?.amount ?? 0);

  const existingItemsSum =
    items.length > 0
      ? round2(items.reduce((sum, it) => sum + (it.amount ?? 0), 0))
      : round2(liveTotalAmount);

  const existingTaxableSubtotal = items
    .filter((it) => {
      const t = (it.inv_item_type || '').trim().toLowerCase();
      return t !== 'sst' && t !== 'epp_fee' && t !== 'notice';
    })
    .reduce((sum, it) => sum + (it.amount ?? 0), 0);

  const newTaxableSubtotal = existingTaxableSubtotal + addonItemsTotal - discount.amount;
  const projectedSstAmount = hasActiveSst ? round2(Math.max(0, newTaxableSubtotal) * 0.06) : 0;
  const sstDelta = hasActiveSst ? round2(projectedSstAmount - currentSstAmount) : 0;

  const liveNetDelta = round2(addonItemsTotal - discount.amount + sstDelta);
  const projectedTotalAfter = round2(existingItemsSum + liveNetDelta);
  const projectedBalanceDue = round2(projectedTotalAfter - livePaidAmount);
  const projectedPercentPaid =
    projectedTotalAfter > 0
      ? Math.max(0, Math.round((livePaidAmount / projectedTotalAfter) * 10000) / 100)
      : 0;

  return {
    liveTotalAmount: round2(liveTotalAmount),
    livePaidAmount: round2(livePaidAmount),
    liveBalanceDue: round2(liveTotalAmount - livePaidAmount),
    livePackageAmount,
    discountAmount: discount.amount,
    discountDescription: discount.description,
    addonItemsTotal,
    liveNetDelta,
    hasActiveSst,
    currentSstAmount,
    projectedSstAmount,
    projectedTotalAfter,
    projectedBalanceDue,
    projectedPercentPaid,
  };
}
