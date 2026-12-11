"use server";

import { randomBytes } from "crypto";
import { revalidatePath } from "next/cache";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  invoices,
  invoice_items,
  invoice_audit_log,
  invoice_edit_requests,
  type InvoiceEditRequestStatus,
} from "@/db/schema";
import { getUser } from "@/lib/auth";
import { resolveActor } from "@/lib/invoice-edit-logger";
import { logActivity } from "@/lib/activity-log";
import {
  computeApplyPreview,
  computeDiscountPreview,
  parseAddonItems,
  parseStringArray,
  round2,
  toNullableNumber,
  toNumber,
  type InvoiceEditRequestCounts,
  type InvoiceEditRequestDetail,
  type InvoiceEditRequestRow,
  type InvoiceLineItemSummary,
} from "@/lib/invoice-edit-requests";

async function requireEditRequestAccess() {
  const user = await getUser();
  if (!user) {
    throw new Error("Unauthorized: Please sign in.");
  }
  const hasAccess =
    user.role === "owner" ||
    user.isAdmin === true ||
    (user.tags || []).some((t) => ["admin", "finance"].includes(t.toLowerCase()));
  if (!hasAccess) {
    throw new Error("Forbidden: Admin or Finance access required.");
  }
  return user;
}

function toIsoString(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  const d = new Date(String(val));
  return Number.isNaN(d.getTime()) ? String(val) : d.toISOString();
}

function mapRawRow(raw: Record<string, unknown>): InvoiceEditRequestRow {
  const discountType =
    raw.special_discount_type === "fixed" || raw.special_discount_type === "percent"
      ? raw.special_discount_type
      : null;

  const statusRaw = String(raw.status || "pending");
  const status: InvoiceEditRequestStatus =
    statusRaw === "approved" || statusRaw === "rejected" || statusRaw === "cancelled"
      ? statusRaw
      : "pending";

  return {
    id: Number(raw.id),
    bubble_id: String(raw.bubble_id),
    linked_invoice: String(raw.linked_invoice),
    invoice_number: raw.invoice_number ? String(raw.invoice_number) : null,
    linked_customer: raw.linked_customer ? String(raw.linked_customer) : null,
    customer_name: raw.customer_name ? String(raw.customer_name) : null,
    status,
    special_discount_type: discountType,
    special_discount_value: toNullableNumber(raw.special_discount_value),
    special_discount_amount: toNumber(raw.special_discount_amount, 0),
    special_discount_label: raw.special_discount_label ? String(raw.special_discount_label) : null,
    addon_items: parseAddonItems(raw.addon_items),
    addon_items_total: toNumber(raw.addon_items_total, 0),
    net_amount_delta: toNumber(raw.net_amount_delta, 0),
    invoice_total_before: toNullableNumber(raw.invoice_total_before),
    estimated_total_after: toNullableNumber(raw.estimated_total_after),
    reason: String(raw.reason ?? ""),
    attachment_urls: parseStringArray(raw.attachment_urls),
    requested_by_user_id: raw.requested_by_user_id ? String(raw.requested_by_user_id) : null,
    requested_by_bubble_id: raw.requested_by_bubble_id ? String(raw.requested_by_bubble_id) : null,
    requested_by_name: raw.requested_by_name ? String(raw.requested_by_name) : null,
    requested_by_phone: raw.requested_by_phone ? String(raw.requested_by_phone) : null,
    requested_by_role: raw.requested_by_role ? String(raw.requested_by_role) : null,
    cancelled_at: toIsoString(raw.cancelled_at),
    cancelled_by_user_id: raw.cancelled_by_user_id ? String(raw.cancelled_by_user_id) : null,
    cancelled_by_name: raw.cancelled_by_name ? String(raw.cancelled_by_name) : null,
    reviewed_by_user_id: raw.reviewed_by_user_id ? String(raw.reviewed_by_user_id) : null,
    reviewed_by_name: raw.reviewed_by_name ? String(raw.reviewed_by_name) : null,
    reviewed_at: toIsoString(raw.reviewed_at),
    admin_remark: raw.admin_remark ? String(raw.admin_remark) : null,
    applied_at: toIsoString(raw.applied_at),
    applied_invoice_total_after: toNullableNumber(raw.applied_invoice_total_after),
    applied_item_bubble_ids: parseStringArray(raw.applied_item_bubble_ids),
    created_at: toIsoString(raw.created_at) ?? new Date().toISOString(),
    updated_at: toIsoString(raw.updated_at) ?? new Date().toISOString(),
    invoice_id: toNullableNumber(raw.invoice_id),
    live_invoice_number: raw.live_invoice_number ? String(raw.live_invoice_number) : null,
    live_total_amount: toNullableNumber(raw.live_total_amount),
    live_paid_amount: toNullableNumber(raw.live_paid_amount),
    live_balance_due: toNullableNumber(raw.live_balance_due),
    live_percent_of_total_amount: toNullableNumber(raw.live_percent_of_total_amount),
  };
}

export async function getPendingInvoiceEditRequestsCount(): Promise<number> {
  try {
    await requireEditRequestAccess();
    const res = await db.execute(
      sql`SELECT COUNT(*)::int AS cnt FROM invoice_edit_request WHERE status = 'pending'`
    );
    return Number(res.rows[0]?.cnt ?? 0) || 0;
  } catch {
    return 0;
  }
}

export async function getInvoiceEditRequests(params?: {
  status?: InvoiceEditRequestStatus | "all";
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<{
  success: boolean;
  rows: InvoiceEditRequestRow[];
  counts: InvoiceEditRequestCounts;
  total: number;
  page: number;
  pageSize: number;
  error?: string;
}> {
  const statusFilter = params?.status ?? "pending";
  const page = Math.max(1, params?.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params?.pageSize ?? 30));
  const offset = (page - 1) * pageSize;
  const searchTerm = (params?.search ?? "").trim();

  const emptyCounts: InvoiceEditRequestCounts = {
    pending: 0,
    approved: 0,
    rejected: 0,
    cancelled: 0,
    all: 0,
  };

  try {
    await requireEditRequestAccess();

    const countsRes = await db.execute(sql`
      SELECT status, COUNT(*)::int AS cnt
      FROM invoice_edit_request
      GROUP BY status
    `);

    const counts: InvoiceEditRequestCounts = { ...emptyCounts };
    for (const row of countsRes.rows as Array<{ status: string; cnt: number }>) {
      const cnt = Number(row.cnt ?? 0) || 0;
      counts.all += cnt;
      if (row.status === "pending") counts.pending = cnt;
      else if (row.status === "approved") counts.approved = cnt;
      else if (row.status === "rejected") counts.rejected = cnt;
      else if (row.status === "cancelled") counts.cancelled = cnt;
    }

    const conditions = [];
    if (statusFilter !== "all") {
      conditions.push(sql`r.status = ${statusFilter}`);
    }
    if (searchTerm) {
      const pattern = `%${searchTerm}%`;
      conditions.push(sql`(
        COALESCE(r.invoice_number, '') ILIKE ${pattern}
        OR COALESCE(i.invoice_number, '') ILIKE ${pattern}
        OR COALESCE(r.customer_name, '') ILIKE ${pattern}
        OR COALESCE(r.requested_by_name, '') ILIKE ${pattern}
        OR COALESCE(r.requested_by_phone, '') ILIKE ${pattern}
        OR COALESCE(r.reason, '') ILIKE ${pattern}
        OR COALESCE(r.bubble_id, '') ILIKE ${pattern}
        OR COALESCE(r.special_discount_label, '') ILIKE ${pattern}
      )`);
    }

    const whereClause =
      conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

    const totalRes = await db.execute(sql`
      SELECT COUNT(*)::int AS total
      FROM invoice_edit_request r
      LEFT JOIN invoice i ON i.bubble_id = r.linked_invoice
      ${whereClause}
    `);
    const total = Number(totalRes.rows[0]?.total ?? 0) || 0;

    const rowsRes = await db.execute(sql`
      SELECT
        r.*,
        i.id AS invoice_id,
        i.invoice_number AS live_invoice_number,
        i.total_amount AS live_total_amount,
        i.paid_amount AS live_paid_amount,
        i.balance_due AS live_balance_due,
        i.percent_of_total_amount AS live_percent_of_total_amount
      FROM invoice_edit_request r
      LEFT JOIN invoice i ON i.bubble_id = r.linked_invoice
      ${whereClause}
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT ${pageSize}
      OFFSET ${offset}
    `);

    const rows = (rowsRes.rows as Array<Record<string, unknown>>).map(mapRawRow);

    return {
      success: true,
      rows,
      counts,
      total,
      page,
      pageSize,
    };
  } catch (error) {
    console.error("Error loading invoice edit requests:", error);
    return {
      success: false,
      rows: [],
      counts: emptyCounts,
      total: 0,
      page,
      pageSize,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getInvoiceEditRequestsByInvoice(linkedInvoiceBubbleId: string): Promise<{
  success: boolean;
  rows: InvoiceEditRequestRow[];
  error?: string;
}> {
  try {
    await requireEditRequestAccess();
    if (!linkedInvoiceBubbleId) {
      return { success: true, rows: [] };
    }

    const res = await db.execute(sql`
      SELECT
        r.*,
        i.id AS invoice_id,
        i.invoice_number AS live_invoice_number,
        i.total_amount AS live_total_amount,
        i.paid_amount AS live_paid_amount,
        i.balance_due AS live_balance_due,
        i.percent_of_total_amount AS live_percent_of_total_amount
      FROM invoice_edit_request r
      LEFT JOIN invoice i ON i.bubble_id = r.linked_invoice
      WHERE r.linked_invoice = ${linkedInvoiceBubbleId}
      ORDER BY r.created_at DESC, r.id DESC
    `);

    return {
      success: true,
      rows: (res.rows as Array<Record<string, unknown>>).map(mapRawRow),
    };
  } catch (error) {
    console.error("Error loading edit requests for invoice:", error);
    return {
      success: false,
      rows: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getInvoiceEditRequestDetail(requestBubbleId: string): Promise<{
  success: boolean;
  detail?: InvoiceEditRequestDetail;
  error?: string;
}> {
  try {
    await requireEditRequestAccess();

    const reqRes = await db.execute(sql`
      SELECT
        r.*,
        i.id AS invoice_id,
        i.invoice_number AS live_invoice_number,
        i.total_amount AS live_total_amount,
        i.paid_amount AS live_paid_amount,
        i.balance_due AS live_balance_due,
        i.percent_of_total_amount AS live_percent_of_total_amount
      FROM invoice_edit_request r
      LEFT JOIN invoice i ON i.bubble_id = r.linked_invoice
      WHERE r.bubble_id = ${requestBubbleId}
      LIMIT 1
    `);

    if (reqRes.rows.length === 0) {
      return { success: false, error: "Edit request not found." };
    }

    const request = mapRawRow(reqRes.rows[0] as Record<string, unknown>);

    const itemsRes = await db.execute(sql`
      SELECT id, bubble_id, description, qty, unit_price, amount, inv_item_type, is_a_package, sort
      FROM invoice_item
      WHERE linked_invoice = ${request.linked_invoice}
      ORDER BY sort ASC NULLS LAST, id ASC
    `);

    const items: InvoiceLineItemSummary[] = (itemsRes.rows as Array<Record<string, unknown>>).map(
      (it) => ({
        id: Number(it.id),
        bubble_id: String(it.bubble_id),
        description: it.description ? String(it.description) : null,
        qty: toNullableNumber(it.qty),
        unit_price: toNullableNumber(it.unit_price),
        amount: toNullableNumber(it.amount),
        inv_item_type: it.inv_item_type ? String(it.inv_item_type) : null,
        is_a_package: it.is_a_package === null || it.is_a_package === undefined ? null : Boolean(it.is_a_package),
        sort: toNullableNumber(it.sort),
      })
    );

    const liveTotalAmount =
      request.live_total_amount ??
      round2(items.reduce((sum, it) => sum + (it.amount ?? 0), 0));
    const livePaidAmount = request.live_paid_amount ?? 0;

    const preview = computeApplyPreview(request, items, liveTotalAmount, livePaidAmount);

    return {
      success: true,
      detail: {
        request,
        items,
        preview,
      },
    };
  } catch (error) {
    console.error("Error loading invoice edit request detail:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function approveAndApplyInvoiceEditRequest(
  requestBubbleId: string,
  adminRemark?: string
): Promise<{
  success: boolean;
  newTotal?: number;
  appliedItemBubbleIds?: string[];
  error?: string;
}> {
  let actor: { name: string; phone: string; userId: string; role: string } | null = null;
  const cleanedRemark = adminRemark?.trim() || null;

  try {
    await requireEditRequestAccess();
    actor = await resolveActor();

    const outcome = await db.transaction(async (tx) => {
      const now = new Date();
      await tx.execute(sql`SET LOCAL lock_timeout = '10s'`);

      // Set transaction-local audit context so DB triggers on invoice / invoice_item record the admin actor
      await tx.execute(sql`
        SELECT
          set_config('application_name', 'admin-os', true),
          set_config('app.user_name', ${actor!.name}, true),
          set_config('app.user_id', ${actor!.userId}, true),
          set_config('app.user_phone', ${actor!.phone}, true),
          set_config('app.user_role', ${actor!.role}, true),
          set_config('app.source_app', 'admin-os', true)
      `);

      // 1. Lock edit request row and verify pending + unapplied
      const reqRes = await tx.execute(sql`
        SELECT *
        FROM invoice_edit_request
        WHERE bubble_id = ${requestBubbleId}
        FOR UPDATE
      `);

      if (reqRes.rows.length === 0) {
        throw new Error("Invoice edit request not found.");
      }

      const rawReq = reqRes.rows[0] as Record<string, unknown>;
      if (rawReq.status !== "pending" || rawReq.applied_at !== null) {
        throw new Error(
          `Request cannot be approved because its status is '${String(rawReq.status)}'.`
        );
      }

      const linkedInvoice = String(rawReq.linked_invoice);

      // 2. Lock target invoice row
      const invRes = await tx.execute(sql`
        SELECT
          id,
          bubble_id,
          invoice_number,
          total_amount,
          paid_amount,
          full_payment_date,
          last_payment_date,
          linked_package,
          linked_invoice_item
        FROM invoice
        WHERE bubble_id = ${linkedInvoice}
        FOR UPDATE
      `);

      if (invRes.rows.length === 0) {
        throw new Error(`Target invoice (${linkedInvoice}) not found.`);
      }

      const rawInv = invRes.rows[0] as Record<string, unknown>;
      const invId = Number(rawInv.id);
      const invNumber = rawInv.invoice_number
        ? String(rawInv.invoice_number)
        : rawReq.invoice_number
          ? String(rawReq.invoice_number)
          : `INV-${invId}`;
      const oldTotal = round2(toNumber(rawInv.total_amount, 0));
      const paidAmount = round2(toNumber(rawInv.paid_amount, 0));

      // 3. Determine current max sort
      const sortRes = await tx.execute(sql`
        SELECT COALESCE(MAX(sort), 100) AS max_sort
        FROM invoice_item
        WHERE linked_invoice = ${linkedInvoice}
      `);
      let nextSort = Math.floor(toNumber(sortRes.rows[0]?.max_sort, 100));

      // 4. Insert addon_items and special_discount
      const appliedItemBubbleIds: string[] = [];
      const addonItems = parseAddonItems(rawReq.addon_items);
      let addonItemsTotal = 0;

      for (const addon of addonItems) {
        if (
          !Number.isFinite(addon.qty) ||
          !Number.isFinite(addon.unit_price) ||
          !Number.isFinite(addon.total_price)
        ) {
          throw new Error(`Invalid numeric value in addon item "${addon.description}".`);
        }

        const itemBubbleId = `item_${randomBytes(8).toString("hex")}`;
        nextSort += 1;

        await tx.insert(invoice_items).values({
          bubble_id: itemBubbleId,
          linked_invoice: linkedInvoice,
          description: addon.description,
          qty: String(addon.qty),
          unit_price: addon.unit_price.toFixed(2),
          amount: addon.total_price.toFixed(2),
          inv_item_type: "extra",
          sort: String(nextSort),
          created_at: now,
          updated_at: now,
          is_a_package: false,
        });

        appliedItemBubbleIds.push(itemBubbleId);
        addonItemsTotal = round2(addonItemsTotal + addon.total_price);
      }

      const discountType =
        rawReq.special_discount_type === "fixed" || rawReq.special_discount_type === "percent"
          ? rawReq.special_discount_type
          : null;
      const discountValue = toNullableNumber(rawReq.special_discount_value);
      const storedDiscountAmount = toNumber(rawReq.special_discount_amount, 0);
      const discountLabel = rawReq.special_discount_label
        ? String(rawReq.special_discount_label)
        : null;

      let livePackageAmount = 0;
      if (discountType === "percent") {
        const pkgRes = await tx.execute(sql`
          SELECT COALESCE(SUM(amount), 0) AS pkg_amount
          FROM invoice_item
          WHERE linked_invoice = ${linkedInvoice}
            AND is_a_package = TRUE
        `);
        livePackageAmount = round2(toNumber(pkgRes.rows[0]?.pkg_amount, 0));
      }

      const discount = computeDiscountPreview({
        specialDiscountType: discountType,
        specialDiscountValue: discountValue,
        specialDiscountAmount: storedDiscountAmount,
        specialDiscountLabel: discountLabel,
        livePackageAmount,
      });

      if (discount.amount > 0 && discount.description) {
        const discountBubbleId = `item_${randomBytes(8).toString("hex")}`;
        nextSort += 1;

        await tx.insert(invoice_items).values({
          bubble_id: discountBubbleId,
          linked_invoice: linkedInvoice,
          description: discount.description,
          qty: "1",
          unit_price: (-discount.amount).toFixed(2),
          amount: (-discount.amount).toFixed(2),
          inv_item_type: "discount",
          sort: String(nextSort),
          created_at: now,
          updated_at: now,
          is_a_package: false,
        });

        appliedItemBubbleIds.push(discountBubbleId);
      }

      if (appliedItemBubbleIds.length === 0) {
        throw new Error("Edit request contains no addon items or positive discount to apply.");
      }

      // 5. Recalculate SST if an active sst line item exists
      const sstRes = await tx.execute(sql`
        SELECT bubble_id, amount
        FROM invoice_item
        WHERE linked_invoice = ${linkedInvoice}
          AND LOWER(COALESCE(inv_item_type, '')) = 'sst'
          AND COALESCE(amount, 0) > 0
        ORDER BY id ASC
        LIMIT 1
      `);

      let sstRecalcInfo: { before: string; after: string } | null = null;
      if (sstRes.rows.length > 0) {
        const sstRow = sstRes.rows[0] as { bubble_id: string; amount: unknown };
        const oldSst = round2(toNumber(sstRow.amount, 0));

        const taxableRes = await tx.execute(sql`
          SELECT COALESCE(SUM(amount), 0) AS taxable_subtotal
          FROM invoice_item
          WHERE linked_invoice = ${linkedInvoice}
            AND LOWER(COALESCE(inv_item_type, '')) NOT IN ('sst', 'epp_fee', 'notice')
        `);
        const taxableSubtotal = toNumber(taxableRes.rows[0]?.taxable_subtotal, 0);
        const newSst = round2(Math.max(0, taxableSubtotal) * 0.06);

        await tx
          .update(invoice_items)
          .set({
            unit_price: newSst.toFixed(2),
            amount: newSst.toFixed(2),
            updated_at: now,
          })
          .where(eq(invoice_items.bubble_id, sstRow.bubble_id));

        sstRecalcInfo = { before: oldSst.toFixed(2), after: newSst.toFixed(2) };
      }

      // 6. Recompute invoice totals & linked_invoice_item
      const totalRes = await tx.execute(sql`
        SELECT
          COALESCE(SUM(amount), 0) AS new_total,
          COALESCE(ARRAY_AGG(bubble_id ORDER BY sort ASC NULLS LAST, id ASC), ARRAY[]::text[]) AS item_ids
        FROM invoice_item
        WHERE linked_invoice = ${linkedInvoice}
      `);

      const newTotal = round2(toNumber(totalRes.rows[0]?.new_total, 0));
      const itemIds = parseStringArray(totalRes.rows[0]?.item_ids);

      if (!Number.isFinite(newTotal) || newTotal <= 0) {
        throw new Error(
          `Cannot approve: resulting invoice total (RM ${newTotal.toFixed(2)}) must be greater than RM 0.00.`
        );
      }

      const balanceDue = round2(newTotal - paidAmount);
      const percent = Math.max(0, Math.round((paidAmount / newTotal) * 10000) / 100);
      const isPaid = (newTotal > 0 && paidAmount >= newTotal) || percent >= 99.9;
      const existingFullPaymentDate = rawInv.full_payment_date
        ? new Date(String(rawInv.full_payment_date))
        : null;
      const existingLastPaymentDate = rawInv.last_payment_date
        ? new Date(String(rawInv.last_payment_date))
        : null;
      const fullPaymentDate = isPaid
        ? existingFullPaymentDate || existingLastPaymentDate || now
        : null;

      await tx
        .update(invoices)
        .set({
          total_amount: newTotal.toFixed(2),
          balance_due: balanceDue.toFixed(2),
          linked_invoice_item: itemIds,
          percent_of_total_amount: percent.toFixed(2),
          paid: isPaid,
          full_payment_date: fullPaymentDate,
          updated_at: now,
        })
        .where(eq(invoices.bubble_id, linkedInvoice));

      // 7. Mark request as approved & applied
      await tx
        .update(invoice_edit_requests)
        .set({
          status: "approved",
          reviewed_by_user_id: actor!.userId,
          reviewed_by_name: actor!.name,
          reviewed_at: now,
          admin_remark: cleanedRemark,
          applied_at: now,
          applied_invoice_total_after: newTotal.toFixed(2),
          applied_item_bubble_ids: appliedItemBubbleIds,
          updated_at: now,
        })
        .where(eq(invoice_edit_requests.bubble_id, requestBubbleId));

      // 8. Write audit log entry
      const changes: Array<{ field: string; before: string | null; after: string | null }> = [
        { field: "status", before: "pending", after: "approved" },
        { field: "total_amount", before: oldTotal.toFixed(2), after: newTotal.toFixed(2) },
      ];
      if (discount.amount > 0 && discount.description) {
        changes.push({
          field: "special_discount",
          before: null,
          after: `${discount.description} (-RM ${discount.amount.toFixed(2)})`,
        });
      }
      if (addonItems.length > 0) {
        changes.push({
          field: "addon_items",
          before: null,
          after: `${addonItems.length} item(s) (+RM ${addonItemsTotal.toFixed(2)})`,
        });
      }
      if (sstRecalcInfo) {
        changes.push({
          field: "sst",
          before: sstRecalcInfo.before,
          after: sstRecalcInfo.after,
        });
      }
      if (cleanedRemark) {
        changes.push({ field: "admin_remark", before: null, after: cleanedRemark });
      }

      await tx.insert(invoice_audit_log).values({
        invoice_id: invId,
        invoice_number: invNumber,
        entity_type: "invoice_edit_request",
        entity_id: requestBubbleId,
        action_type: "approved",
        changes,
        actor_user_id: actor!.userId,
        actor_phone: actor!.phone,
        actor_name: actor!.name,
        actor_role: actor!.role,
        source_app: "admin-os",
        application_name: "admin-os",
        edited_at: now,
      });

      return {
        invId,
        invNumber,
        linkedInvoice,
        oldTotal,
        newTotal,
        appliedItemBubbleIds,
      };
    });

    await logActivity({
      action: "approve",
      entityType: "invoice_edit_request",
      entityId: requestBubbleId,
      entityLabel: outcome.invNumber,
      description: `Approved & applied edit request ${requestBubbleId} on ${outcome.invNumber} (RM ${outcome.oldTotal.toFixed(2)} -> RM ${outcome.newTotal.toFixed(2)})`,
      fields: ["status", "total_amount", "balance_due", "linked_invoice_item"],
      metadata: {
        invoice_id: outcome.invId,
        invoice_bubble_id: outcome.linkedInvoice,
        old_total: outcome.oldTotal,
        new_total: outcome.newTotal,
        applied_item_bubble_ids: outcome.appliedItemBubbleIds,
        admin_remark: cleanedRemark,
      },
    });

    revalidatePath("/invoice-edit-requests");
    revalidatePath("/invoices");
    revalidatePath("/", "layout");

    return {
      success: true,
      newTotal: outcome.newTotal,
      appliedItemBubbleIds: outcome.appliedItemBubbleIds,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Error approving invoice edit request:", error);

    await logActivity({
      action: "approve",
      entityType: "invoice_edit_request",
      entityId: requestBubbleId,
      status: "failed",
      errorMessage: message,
      metadata: { admin_remark: cleanedRemark, actor_name: actor?.name },
    });

    return { success: false, error: message };
  }
}

export async function rejectInvoiceEditRequest(
  requestBubbleId: string,
  adminRemark: string
): Promise<{ success: boolean; error?: string }> {
  const cleanedRemark = adminRemark?.trim() || "";
  if (!cleanedRemark) {
    return { success: false, error: "Rejection reason (admin remark) is required." };
  }

  try {
    await requireEditRequestAccess();
    const actor = await resolveActor();
    const now = new Date();

    const updated = await db
      .update(invoice_edit_requests)
      .set({
        status: "rejected",
        reviewed_by_user_id: actor.userId,
        reviewed_by_name: actor.name,
        reviewed_at: now,
        admin_remark: cleanedRemark,
        updated_at: now,
      })
      .where(
        and(
          eq(invoice_edit_requests.bubble_id, requestBubbleId),
          eq(invoice_edit_requests.status, "pending")
        )
      )
      .returning();

    if (updated.length === 0) {
      return {
        success: false,
        error:
          "Request could not be rejected because it is no longer pending (already reviewed or cancelled).",
      };
    }

    const row = updated[0];
    let invId: number | null = null;
    let invNumber: string | null = row.invoice_number;

    try {
      const inv = await db.query.invoices.findFirst({
        where: eq(invoices.bubble_id, row.linked_invoice),
        columns: { id: true, invoice_number: true },
      });
      if (inv) {
        invId = inv.id;
        invNumber = inv.invoice_number ?? invNumber;
      }

      await db.insert(invoice_audit_log).values({
        invoice_id: invId,
        invoice_number: invNumber,
        entity_type: "invoice_edit_request",
        entity_id: requestBubbleId,
        action_type: "rejected",
        changes: [
          { field: "status", before: "pending", after: "rejected" },
          { field: "admin_remark", before: null, after: cleanedRemark },
        ],
        actor_user_id: actor.userId,
        actor_phone: actor.phone,
        actor_name: actor.name,
        actor_role: actor.role,
        source_app: "admin-os",
        application_name: "admin-os",
        edited_at: now,
      });
    } catch (auditErr) {
      console.error("Failed to write invoice_audit_log for rejection:", auditErr);
    }

    await logActivity({
      action: "reject",
      entityType: "invoice_edit_request",
      entityId: requestBubbleId,
      entityLabel: invNumber ?? row.linked_invoice,
      description: `Rejected edit request ${requestBubbleId} on ${invNumber ?? row.linked_invoice}: ${cleanedRemark}`,
      fields: ["status", "admin_remark"],
      metadata: {
        invoice_id: invId,
        invoice_bubble_id: row.linked_invoice,
        admin_remark: cleanedRemark,
      },
    });

    revalidatePath("/invoice-edit-requests");
    revalidatePath("/invoices");
    revalidatePath("/", "layout");

    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Error rejecting invoice edit request:", error);

    await logActivity({
      action: "reject",
      entityType: "invoice_edit_request",
      entityId: requestBubbleId,
      status: "failed",
      errorMessage: message,
      metadata: { admin_remark: cleanedRemark },
    });

    return { success: false, error: message };
  }
}
