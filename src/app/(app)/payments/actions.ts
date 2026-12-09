"use server";

import { db } from "@/lib/db";
import { payments, submitted_payments, customers, invoices, invoice_templates, users, invoice_items, vouchers, invoice_audit_log } from "@/db/schema";
import { ilike, or, asc, desc, eq, and, sql, inArray, isNull, isNotNull, gte, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/**
 * The assigned agent on an invoice/payment is a `user`, resolved by bubble_id.
 * Aliased because these queries already join `users` for `created_by`.
 * The `agent` table is retired and must not be joined here.
 */
const agentUser = alias(users, "agent_user");
import { revalidatePath } from "next/cache";
import { syncPaymentsFromBubble } from "@/lib/bubble";
import { calculateEppCost, getEppRate } from "@/lib/epp-rates";
import { getUser } from "@/lib/auth";
import { logActivity } from "@/lib/activity-log";
import { appendPaymentLink, LINK_MAX_ATTEMPTS } from "@/lib/invoice-payment-links";

/**
 * Log a payment event into invoice_audit_log, linked to the invoice.
 * linked_invoice can be bubble_id (text) or numeric string — both handled.
 */
async function logPaymentAudit({
  linkedInvoice,
  paymentBubbleId,
  actionType,
  changes,
  actorName,
  actorPhone,
  actorUserId,
  actorRole,
}: {
  linkedInvoice: string | null | undefined;
  paymentBubbleId: string | null | undefined;
  actionType: string;
  changes: Array<{ field: string; before: any; after: any }>;
  actorName?: string;
  actorPhone?: string;
  actorUserId?: string;
  actorRole?: string;
}) {
  if (!linkedInvoice || changes.length === 0) return;
  try {
    const invoice = await db.query.invoices.findFirst({
      where: eq(invoices.bubble_id, linkedInvoice),
      columns: { id: true, invoice_number: true },
    });
    if (!invoice) return;
    await db.insert(invoice_audit_log).values({
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number,
      entity_type: 'payment',
      entity_id: paymentBubbleId ?? null,
      action_type: actionType,
      changes: changes,
      actor_name: actorName ?? null,
      actor_phone: actorPhone ?? null,
      actor_user_id: actorUserId ?? null,
      actor_role: actorRole ?? null,
      source_app: 'ee-admin',
      edited_at: new Date(),
    });
  } catch (e) {
    console.error('Failed to write payment audit log:', e);
  }
}

export async function triggerPaymentSync() {
  const result = await syncPaymentsFromBubble();
  if (result.success) {
    revalidatePath("/payments");
  }
  await logActivity({
    action: "sync",
    entityType: "payment",
    description: "Payment sync run",
    status: result.success ? "success" : "failed",
    errorMessage: result.success ? undefined : String((result as any).error ?? ""),
  });
  return result;
}

export async function getSubmittedPayments(search?: string, status: string = 'pending') {
  try {
    // Business rule: deleted submitted payments must not be listed.
    if (status === 'deleted') {
      return [];
    }

    const searchFilters = search
      ? or(
        ilike(submitted_payments.remark, `%${search}%`),
        ilike(submitted_payments.payment_method, `%${search}%`),
        ilike(submitted_payments.payment_method_v2, `%${search}%`),
        ilike(users.name, `%${search}%`),
        ilike(users.email, `%${search}%`),
        ilike(agentUser.name, `%${search}%`),
        ilike(customers.name, `%${search}%`),
        sql`CAST(${submitted_payments.created_by} AS TEXT) ILIKE ${`%${search}%`}`
      )
      : undefined;

    const whereClause = searchFilters
      ? and(eq(submitted_payments.status, status), searchFilters)
      : eq(submitted_payments.status, status);

    const data = await db
      .select({
        id: submitted_payments.id,
        bubble_id: submitted_payments.bubble_id,
        amount: submitted_payments.amount,
        payment_date: submitted_payments.payment_date,
        payment_method: submitted_payments.payment_method,
        payment_method_v2: submitted_payments.payment_method_v2,
        status: submitted_payments.status,
        attachment: submitted_payments.attachment,
        remark: submitted_payments.remark,
        created_by_user_name: users.name,
        created_by_user_email: users.email,
        agent_name: agentUser.name,
        customer_name: customers.name,
        customer_phone: customers.phone,
        created_at: submitted_payments.created_at,
        linked_invoice: submitted_payments.linked_invoice, // This might be numeric or bubble ID
        invoice_bubble_id: invoices.bubble_id, // REAL bubble ID from join
        share_token: invoices.share_token,
        epp_type: submitted_payments.epp_type,
        epp_month: submitted_payments.epp_month,
        issuer_bank: submitted_payments.issuer_bank,
        log: submitted_payments.log,
      })
      .from(submitted_payments)
      .leftJoin(users, eq(submitted_payments.created_by, users.bubble_id))
      .leftJoin(agentUser, eq(submitted_payments.linked_agent, agentUser.bubble_id))
      .leftJoin(customers, eq(submitted_payments.linked_customer, customers.customer_id))
      .leftJoin(invoices, sql`${submitted_payments.linked_invoice} = ${invoices.bubble_id} OR ${submitted_payments.linked_invoice} = CAST(${invoices.invoice_id} AS TEXT)`)
      .where(whereClause)
      .orderBy(desc(submitted_payments.created_at))
      .limit(5000);

    return data;
  } catch (error) {
    console.error("Database error in getSubmittedPayments:", error);
    throw error;
  }
}

// Not exported: a "use server" module may only export async functions.
const VERIFIED_PAGE_SIZE = 50;

type VerifiedPaymentsPage = {
  rows: any[];
  hasMore: boolean;
  /** Only computed on the first page (offset 0); null on subsequent pages. */
  total: number | null;
};

/**
 * One page of verified payments.
 *
 * Search, payment-method filter and sort order are all applied in SQL so the
 * client never has to hold the whole table to filter or sort it.
 */
export async function getVerifiedPayments(
  search?: string,
  opts?: {
    limit?: number;
    offset?: number;
    sortOrder?: "asc" | "desc";
    /** "all" or empty means no filter. */
    paymentMethod?: string;
  }
): Promise<VerifiedPaymentsPage> {
  try {
    const limit = Math.min(Math.max(opts?.limit ?? VERIFIED_PAGE_SIZE, 1), 200);
    const offset = Math.max(opts?.offset ?? 0, 0);
    const dir = opts?.sortOrder === "asc" ? asc : desc;
    const method =
      opts?.paymentMethod && opts.paymentMethod !== "all" ? opts.paymentMethod : null;

    // The table cell renders `payment_method || payment_method_v2`, so the
    // filter has to match on that same effective value, not on one column.
    const effectiveMethod = sql`COALESCE(NULLIF(${payments.payment_method}, ''), ${payments.payment_method_v2})`;
    // Reproduces the order the page used to build client-side from
    // `payment_date || created_at`. The client treated a missing date as epoch
    // 0, so null sorts last descending / first ascending — both the opposite of
    // the Postgres default, hence the explicit NULLS placement.
    const nullsPlacement = opts?.sortOrder === "asc" ? sql`ASC NULLS FIRST` : sql`DESC NULLS LAST`;
    const sortKey = sql`COALESCE(${payments.payment_date}, ${payments.created_at}) ${nullsPlacement}`;

    const searchFilter = search
      ? or(
        ilike(payments.remark, `%${search}%`),
        ilike(payments.payment_method, `%${search}%`),
        ilike(payments.payment_method_v2, `%${search}%`),
        ilike(users.name, `%${search}%`),
        ilike(users.email, `%${search}%`),
        ilike(agentUser.name, `%${search}%`),
        ilike(customers.name, `%${search}%`),
        sql`CAST(${payments.created_by} AS TEXT) ILIKE ${`%${search}%`}`
      )
      : undefined;

    const methodFilter = method
      ? sql`LOWER(${effectiveMethod}) = LOWER(${method})`
      : undefined;

    const whereClause = and(searchFilter, methodFilter);

    // Resolve the page's ids first. The invoice join below is an OR/CAST join
    // that cannot use an index, so it must only ever run over one page of rows
    // — joining it before the LIMIT is what made this take seconds.
    const pageKeys = await db
      .select({ id: payments.id })
      .from(payments)
      .leftJoin(users, eq(payments.created_by, users.bubble_id))
      .leftJoin(agentUser, eq(payments.linked_agent, agentUser.bubble_id))
      .leftJoin(customers, eq(payments.linked_customer, customers.customer_id))
      .where(whereClause)
      .orderBy(sortKey, dir(payments.id))
      .limit(limit + 1) // one extra row tells us whether another page exists
      .offset(offset);

    const seen = new Set<number>();
    const orderedIds: number[] = [];
    for (const row of pageKeys) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        orderedIds.push(row.id);
      }
    }
    const hasMore = orderedIds.length > limit;
    const ids = orderedIds.slice(0, limit);

    let total: number | null = null;
    if (offset === 0) {
      const countRows = await db
        .select({ n: sql<number>`COUNT(DISTINCT ${payments.id})` })
        .from(payments)
        .leftJoin(users, eq(payments.created_by, users.bubble_id))
        .leftJoin(agentUser, eq(payments.linked_agent, agentUser.bubble_id))
        .leftJoin(customers, eq(payments.linked_customer, customers.customer_id))
        .where(whereClause);
      total = Number(countRows[0]?.n ?? 0);
    }

    if (ids.length === 0) {
      return { rows: [], hasMore: false, total };
    }

    const data = await db
      .select({
        id: payments.id,
        bubble_id: payments.bubble_id,
        amount: payments.amount,
        payment_date: payments.payment_date,
        payment_method: payments.payment_method,
        issuer_bank: payments.issuer_bank,
        attachment: payments.attachment,
        remark: payments.remark,
        created_by_user_name: users.name,
        created_by_user_email: users.email,
        agent_name: agentUser.name,
        customer_name: customers.name,
        customer_phone: customers.phone,
        created_at: payments.created_at,
        linked_invoice: payments.linked_invoice,
        invoice_bubble_id: invoices.bubble_id, // REAL bubble ID from join
        share_token: invoices.share_token,
        payment_index: payments.payment_index,
        epp_month: payments.epp_month,
        bank_charges: payments.bank_charges,
        terminal: payments.terminal,
        epp_type: payments.epp_type,
        payment_method_v2: payments.payment_method_v2,
        log: payments.log,
        created_by: payments.created_by,
        linked_agent: payments.linked_agent,
      })
      .from(payments)
      .leftJoin(users, eq(payments.created_by, users.bubble_id))
      .leftJoin(agentUser, eq(payments.linked_agent, agentUser.bubble_id))
      .leftJoin(customers, eq(payments.linked_customer, customers.customer_id))
      .leftJoin(invoices, sql`${payments.linked_invoice} = ${invoices.bubble_id} OR ${payments.linked_invoice} = CAST(${invoices.invoice_id} AS TEXT)`)
      .where(inArray(payments.id, ids))
      .orderBy(sortKey, dir(payments.id));

    return { rows: data, hasMore, total };
  } catch (error) {
    console.error("Database error in getVerifiedPayments:", error);
    throw error;
  }
}

/**
 * Distinct payment methods across all verified payments, so the filter
 * dropdown is not limited to the rows currently loaded on screen.
 */
export async function getVerifiedPaymentMethods(): Promise<string[]> {
  try {
    const effectiveMethod = sql<string>`COALESCE(NULLIF(${payments.payment_method}, ''), ${payments.payment_method_v2})`;

    const rows = await db
      .selectDistinct({ method: effectiveMethod })
      .from(payments)
      .where(sql`COALESCE(NULLIF(${payments.payment_method}, ''), NULLIF(${payments.payment_method_v2}, '')) IS NOT NULL`);

    return rows
      .map((r) => r.method)
      .filter((m): m is string => Boolean(m))
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    console.error("Database error in getVerifiedPaymentMethods:", error);
    return [];
  }
}

/**
 * Get fully paid invoices with payment details
 */
export async function getFullyPaidInvoices(search?: string) {
  try {
    const filters = search
      ? or(
        ilike(invoices.invoice_number, `%${search}%`),
        ilike(customers.name, `%${search}%`),
        ilike(users.name, `%${search}%`),
        ilike(users.email, `%${search}%`),
        ilike(agentUser.name, `%${search}%`),
        sql`CAST(${invoices.created_by} AS TEXT) ILIKE ${`%${search}%`}`
      )
      : undefined;

    const whereClause = filters
      ? and(
        or(
          eq(invoices.paid, true),
          sql`cast(${invoices.percent_of_total_amount} as numeric) >= 99.9`
        ),
        filters
      )
      : or(
        eq(invoices.paid, true),
        sql`cast(${invoices.percent_of_total_amount} as numeric) >= 99.9`
      );

    const data = await db
      .select({
        id: invoices.id,
        bubble_id: invoices.bubble_id,
        invoice_number: invoices.invoice_number,
        total_amount: invoices.total_amount,
        percent_of_total_amount: invoices.percent_of_total_amount,
        full_payment_date: invoices.full_payment_date,
        last_payment_date: invoices.last_payment_date,
        paid: invoices.paid,
        customer_name: customers.name,
        created_by_user_name: users.name,
        created_by_user_email: users.email,
        agent_name: agentUser.name,
        created_at: invoices.created_at,
        updated_at: invoices.updated_at,
        eligible_amount_description: invoices.eligible_amount_description,
        amount_eligible_for_comm: invoices.amount_eligible_for_comm,
      })
      .from(invoices)
      .leftJoin(users, eq(invoices.created_by, users.bubble_id))
      .leftJoin(customers, eq(invoices.linked_customer, customers.customer_id))
      .leftJoin(agentUser, eq(invoices.linked_agent, agentUser.bubble_id))
      .where(whereClause)
      .orderBy(desc(invoices.full_payment_date), desc(invoices.updated_at))
      .limit(5000);

    return data;
  } catch (error) {
    console.error("Database error in getFullyPaidInvoices:", error);
    throw error;
  }
}

/**
 * Get fully paid invoices grouped by agent for a specific month/year
 */
export async function getFullyPaidInvoicesByAgent(month: number, year: number, search?: string) {
  try {
    // Create date range for the selected month/year
    const startDate = new Date(year, month - 1, 1); // First day of month
    const endDate = new Date(year, month, 0, 23, 59, 59, 999); // Last day of month

    const filters = search
      ? or(
        ilike(users.name, `%${search}%`),
        ilike(users.email, `%${search}%`),
        ilike(customers.name, `%${search}%`),
        ilike(agentUser.name, `%${search}%`)
      )
      : undefined;

    // Get all fully paid invoices in the date range
    const invoiceData = await db
      .select({
        id: invoices.id,
        bubble_id: invoices.bubble_id,
        invoice_number: invoices.invoice_number,
        total_amount: invoices.total_amount,
        full_payment_date: invoices.full_payment_date,
        created_by_user_name: users.name,
        agent_name: agentUser.name,
        customer_name: customers.name,
        eligible_amount_description: invoices.eligible_amount_description,
        amount_eligible_for_comm: invoices.amount_eligible_for_comm,
        linked_payment: invoices.linked_payment,
      })
      .from(invoices)
      .leftJoin(users, eq(invoices.created_by, users.bubble_id))
      .leftJoin(agentUser, eq(invoices.linked_agent, agentUser.bubble_id))
      .leftJoin(customers, eq(invoices.linked_customer, customers.customer_id))
      .where(and(
        eq(invoices.paid, true),
        isNotNull(invoices.full_payment_date), // Ensure full_payment_date is not null
        gte(invoices.full_payment_date, startDate),
        lte(invoices.full_payment_date, endDate),
        filters || undefined
      ));

    // 2. Extract all Payment Bubble IDs to fetch their dates
    const allPaymentIds: string[] = [];
    invoiceData.forEach(inv => {
      if (inv.linked_payment && Array.isArray(inv.linked_payment)) {
        allPaymentIds.push(...inv.linked_payment);
      }
    });

    // 3. Fetch Payment Dates if we have any linked payments
    const paymentDatesMap = new Map<string, Date>();
    if (allPaymentIds.length > 0) {
      // Chunking if too many IDs (optional, but safer)
      const uniqueIds = Array.from(new Set(allPaymentIds));
      const paymentRecords = await db
        .select({
          bubble_id: payments.bubble_id,
          date: payments.payment_date,
          created_at: payments.created_at // fallback
        })
        .from(payments)
        .where(inArray(payments.bubble_id, uniqueIds));

      paymentRecords.forEach(p => {
        const date = p.date ? new Date(p.date) : new Date(p.created_at || '');
        if (!isNaN(date.getTime()) && p.bubble_id) {
          paymentDatesMap.set(p.bubble_id, date);
        }
      });
    }

    // 4. Group by agent and process data
    const agentGroups: Record<string, any> = {};

    for (const invoice of invoiceData) {
      const agentName = invoice.created_by_user_name || invoice.agent_name || 'Unknown User';

      if (!agentGroups[agentName]) {
        agentGroups[agentName] = {
          agent_name: agentName,
          invoice_count: 0,
          invoices: [],
          total_amount: 0,
          total_eligible_amount: 0
        };
      }

      // Calculate First Payment Date
      let firstPaymentDate: Date | null = null;
      if (invoice.linked_payment && Array.isArray(invoice.linked_payment)) {
        invoice.linked_payment.forEach((pid: string) => {
          const pDate = paymentDatesMap.get(pid);
          if (pDate) {
            if (!firstPaymentDate || pDate < firstPaymentDate) {
              firstPaymentDate = pDate;
            }
          }
        });
      }

      const invWithFirstPayment = {
        ...invoice,
        first_payment_date: firstPaymentDate
      };

      agentGroups[agentName].invoice_count++;
      agentGroups[agentName].invoices.push(invWithFirstPayment);
      agentGroups[agentName].total_amount += parseFloat(invoice.total_amount || '0');
      agentGroups[agentName].total_eligible_amount += parseFloat(invoice.amount_eligible_for_comm || '0');
    }

    // Convert to array and sort by invoice count (descending)
    const result = Object.values(agentGroups)
      .sort((a: any, b: any) => b.invoice_count - a.invoice_count);

    return result;
  } catch (error) {
    console.error("Database error in getFullyPaidInvoicesByAgent:", error);
    throw error;
  }
}

export async function getInvoiceDetailsByBubbleId(bubbleId: string) {
  try {
    // Try to parse as integer for invoice_id search
    const numericId = parseInt(bubbleId);
    const isNumeric = !isNaN(numericId) && /^\d+$/.test(bubbleId);

    const invoice = await db.query.invoices.findFirst({
      where: isNumeric
        ? or(eq(invoices.bubble_id, bubbleId), eq(invoices.invoice_id, numericId))
        : eq(invoices.bubble_id, bubbleId),
    });

    if (!invoice) {
      return null;
    }

    // Fetch linked items using linked_invoice column in invoice_items table
    const items = await db.query.invoice_items.findMany({
      where: eq(invoice_items.linked_invoice, invoice.bubble_id || ''),
      orderBy: desc(invoice_items.created_at)
    });

    const template = await db.query.invoice_templates.findFirst({
      where: invoice.template_id
        ? eq(invoice_templates.bubble_id, invoice.template_id)
        : eq(invoice_templates.is_default, true),
    });

    let created_by_user_name = "System";
    if (invoice.created_by) {
      const creator = await db.query.users.findFirst({
        where: eq(users.bubble_id, invoice.created_by),
      });
      if (creator) {
        created_by_user_name = creator.name || creator.email || creator.bubble_id || "User";
      }
    }

    return {
      ...invoice,
      items,
      template,
      created_by_user_name
    };
  } catch (error) {
    console.error("Database error in getInvoiceDetailsByBubbleId:", error);
    throw error;
  }
}

/**
 * Diagnostic function to check for missing invoices linked to payments
 */
export async function diagnoseMissingInvoices() {
  const result = {
    totalPayments: 0,
    paymentsWithLinkedInvoice: 0,
    missingInvoices: [] as string[],
    sampleBubbleIds: [] as string[]
  };

  try {
    // Check verified payments
    const allPayments = await db
      .select({
        bubble_id: payments.bubble_id,
        linked_invoice: payments.linked_invoice,
        payment_date: payments.payment_date
      })
      .from(payments)
      .orderBy(desc(payments.payment_date))
      .limit(50);

    result.totalPayments = allPayments.length;

    for (const payment of allPayments) {
      if (payment.linked_invoice) {
        result.paymentsWithLinkedInvoice++;
        const invoice = await db.query.invoices.findFirst({
          where: eq(invoices.bubble_id, payment.linked_invoice)
        });

        if (!invoice) {
          result.missingInvoices.push(payment.linked_invoice);
        }
      }
    }

    // Get sample invoice IDs
    const sampleInvoices = await db.query.invoices.findMany({ limit: 5 });
    result.sampleBubbleIds = sampleInvoices.map(inv => inv.bubble_id).filter(Boolean) as string[];

    return result;
  } catch (error) {
    console.error("Error in diagnoseMissingInvoices:", error);
    throw error;
  }
}

import { generateWithGemini } from "@/lib/ai-router";

/**
 * Fetch attachment from URL and convert to base64
 * Handles both S3 bucket (protocol-relative) and Railway storage URLs
 *
 * @param rawUrl - The attachment URL (can be protocol-relative, absolute, or empty)
 * @returns Object with base64 data and mimeType, or throws error
 */
async function fetchAttachmentForAI(rawUrl: string): Promise<{ data: string; mimeType: string }> {
  // 1. Validate URL
  if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new Error("Empty or invalid attachment URL");
  }

  // 2. Normalize URL
  let attachmentUrl = rawUrl.trim();

  // Handle protocol-relative URLs (S3/Bubble: //s3.amazonaws.com/..., //cdn.bubble.io/...)
  if (attachmentUrl.startsWith('//')) {
    attachmentUrl = 'https:' + attachmentUrl;
  }

  // Handle relative paths (Railway storage: /api/files/payments/...)
  // Convert to absolute URL using FILE_BASE_URL
  if (attachmentUrl.startsWith('/api/files/') || attachmentUrl.startsWith('/storage/')) {
    const FILE_BASE_URL = process.env.FILE_BASE_URL || 'https://admin.atap.solar';
    attachmentUrl = FILE_BASE_URL + attachmentUrl;
  }

  console.log("Fetching attachment for AI:", attachmentUrl);

  // 3. Fetch the attachment
  const response = await fetch(attachmentUrl, {
    // Add timeout to prevent hanging
    signal: AbortSignal.timeout(30000), // 30 second timeout
    // Follow redirects (important for S3 signed URLs)
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch attachment: HTTP ${response.status} ${response.statusText}`);
  }

  // 4. Convert to base64
  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const base64Data = buffer.toString('base64');

  // 5. Detect mimeType
  const contentType = response.headers.get('content-type');
  const mimeType = contentType || 'image/jpeg'; // Default to jpeg if not detected

  console.log("Attachment fetched successfully:", {
    url: attachmentUrl.substring(0, 60) + '...',
    size: buffer.length,
    mimeType
  });

  return { data: base64Data, mimeType };
}

export async function analyzePaymentAttachment(rawUrl: string) {
  try {
    // 1. Fetch the attachment and convert to base64 (handles both S3 and Railway)
    const { data: base64Data, mimeType } = await fetchAttachmentForAI(rawUrl);

    // 2. Prepare prompt for Gemini
    const prompt = `
      Extract the following details from this payment receipt/bank transfer screenshot:
      1. Total Payment Amount (numeric only, e.g., 1250.00)
      2. Payment Date (in YYYY-MM-DD format)
      3. Check if this is an EPP (Easy Payment Plan / Installment) transaction.
         Indicators of EPP: "TENURE", "MONTHLY REPAYMENT", "INSTALLMENT", interest rate fields, or multiple months mentioned.
         If EPP is detected:
         - is_epp: true
         - bank: The issuing bank name. Map to one of these exact values: "MBB" (Maybank), "PBB" (Public Bank), "HLB" (Hong Leong Bank), "CIMB", "AM Bank" (AmBank), "UOB", "OCBC". Use the closest match.
         - tenure: The number of months (numeric only, e.g., 36)
         If NOT an EPP transaction, set is_epp to false.

      Respond ONLY with a JSON object like this:
      {
        "amount": "1250.00",
        "date": "2024-05-20",
        "is_epp": true,
        "bank": "PBB",
        "tenure": "36"
      }
      If you cannot find the information, return null for that field. For is_epp, default to false if unsure.
    `;

    // 3. Call AI Router
    const aiResponse = await generateWithGemini(prompt, {
      model: "gemini-3-flash-preview",
      temperature: 0,
      file: {
        mimeType,
        data: base64Data
      }
    });

    console.log("AI Response:", aiResponse);

    // 4. Parse JSON from AI response
    // Sometimes AI wraps response in ```json ... ```
    const jsonMatch = aiResponse.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("Failed to parse AI response as JSON");

    const extractedData = JSON.parse(jsonMatch[0]);
    return { success: true, data: extractedData };
  } catch (error: any) {
    console.error("AI Analysis Error:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Enhanced verifyPayment function that:
 * 1. Inserts payment into verified table
 * 2. Updates submitted payment status
 * 3. Recalculates invoice payment percentage
 * 4. Checks if payment completes full payment
 * 5. Updates invoice.paid and full_payment_date if applicable
 */
export async function verifyPayment(submittedPaymentId: number, adminId: string) {
  try {
    // 1. Get the submitted payment data
    const submitted = await db
      .select()
      .from(submitted_payments)
      .where(eq(submitted_payments.id, submittedPaymentId))
      .limit(1);

    if (submitted.length === 0) {
      throw new Error("Submitted payment not found");
    }

    const p = submitted[0];

    // 🚫 CRITICAL VALIDATION: Block verification without payment proof attachment
    if (!p.attachment || p.attachment.length === 0) {
      throw new Error("PAYMENT VERIFICATION BLOCKED: Payment proof (image/PDF) attachment is required. Cannot verify payment without proof of payment.");
    }

    // 2. Insert into payments table
    await db.insert(payments).values({
      bubble_id: p.bubble_id,
      amount: p.amount,
      payment_date: p.payment_date,
      payment_method: p.payment_method,
      payment_method_v2: p.payment_method_v2,
      attachment: p.attachment,
      remark: p.remark,
      linked_agent: p.linked_agent,
      linked_customer: p.linked_customer,
      linked_invoice: p.linked_invoice,
      terminal: p.terminal,
      epp_type: p.epp_type,
      epp_month: p.epp_month,
      bank_charges: p.bank_charges,
      issuer_bank: p.issuer_bank,
      created_by: p.created_by,
      verified_by: adminId,
      created_date: p.created_date,
      modified_date: new Date(),
      log: p.log, // Preserve log from submission
    });

    // 3. Mark submitted payment as deleted after successful verification
    await db
      .update(submitted_payments)
      .set({ status: 'deleted', updated_at: new Date(), verified_by: adminId })
      .where(eq(submitted_payments.id, submittedPaymentId));

    // 4. If this payment is linked to an invoice, link it and recalculate.
    //    A link failure is recorded (label + activity log); the payment row is kept.
    let linked = false;
    if (p.linked_invoice && p.bubble_id) {
      // 4a. Add to invoice's linked_payment array (atomic, retried)
      linked = await linkPaymentToInvoice(p.linked_invoice, p.bubble_id);

      // 4b. Recalculate status (serialized per invoice)
      await recalculateInvoicePaymentStatus(p.linked_invoice, adminId);
    } else if (p.linked_invoice) {
      await recordLinkFailure(
        p.linked_invoice,
        null,
        new Error("Submitted payment has no bubble_id, so it cannot be linked to the invoice"),
      );
    }

    // Log payment verification into invoice_audit_log
    let actorName: string | undefined;
    let actorPhone: string | undefined;
    let actorUserId: string | undefined;
    let actorRole: string | undefined;
    try {
      const user = await getUser();
      if (user) {
        actorName = user.name || undefined;
        actorPhone = user.phone || undefined;
        actorUserId = user.userId || undefined;
        actorRole = user.role || undefined;
      }
    } catch (_) {}
    if (p.linked_invoice && p.bubble_id) {
      await logPaymentAudit({
        linkedInvoice: p.linked_invoice,
        paymentBubbleId: p.bubble_id,
        actionType: 'verify',
        changes: [
          { field: 'status', before: 'pending', after: 'verified' },
          { field: 'amount', before: null, after: p.amount },
          { field: 'payment_method', before: null, after: p.payment_method_v2 ?? p.payment_method },
        ],
        actorName,
        actorPhone,
        actorUserId,
        actorRole,
      });
    }

    // 5. Generate and send receipt
    if (p.bubble_id && p.linked_customer) {
      try {
        const cust = await db.select().from(customers).where(eq(customers.customer_id, p.linked_customer)).limit(1);
        let invoiceRef = "";
        if (p.linked_invoice) {
          const inv = await db.select().from(invoices).where(eq(invoices.bubble_id, p.linked_invoice)).limit(1);
          if (inv.length > 0) invoiceRef = inv[0].invoice_number || "";
        }
        if (cust.length > 0) {
          const c = cust[0];
          const phone = c.phone || "";
          if (phone) {
            const { getReceiptHtml } = await import("@/lib/receipt-template");
            const { generateGenericPdf } = await import("@/lib/pdf-generator");
            const { sendReceiptViaWhatsApp } = await import("@/lib/whatsapp/send-receipt");
            const { numberToWords } = await import("@/lib/number-to-words");

            const numAmount = typeof p.amount === 'string' ? parseFloat(p.amount) : (p.amount || 0);

            let paymentSeq = 1;
            if (p.linked_invoice) {
              const allInvoicePayments = await db
                .select()
                .from(payments)
                .where(eq(payments.linked_invoice, p.linked_invoice))
                .orderBy(payments.payment_date, payments.created_at);

              const idx = allInvoicePayments.findIndex(pay => pay.bubble_id === p.bubble_id);
              if (idx !== -1) {
                paymentSeq = idx + 1;
              }
            }
            const padSeq = String(paymentSeq).padStart(2, '0');
            const voucherNo = invoiceRef ? `${invoiceRef}-PAY${padSeq}` : `OR-${p.bubble_id.substring(0, 7).toUpperCase()}-PAY${padSeq}`;

            const receiptHtml = getReceiptHtml({
              customerName: c.name || "",
              customerAddress: c.address || "",
              voucherNo: voucherNo,
              receiptDate: new Date().toLocaleDateString('en-GB'),
              amountInWords: numberToWords(numAmount),
              paymentMethod: p.payment_method || p.payment_method_v2 || "",
              chequeNo: p.remark || "",
              paymentAmount: numAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
              invoiceRef: invoiceRef,
              description: `PAYMENT FOR - ${invoiceRef || 'INVOICE'}`
            });

            const pdfId = await generateGenericPdf(receiptHtml);
            const pdfUrl = `https://pdf-gen-production-6c81.up.railway.app/api/pdf/${pdfId}`;
            
            await sendReceiptViaWhatsApp(phone, pdfUrl, `Official_Receipt_${invoiceRef || p.bubble_id.substring(0,7)}.pdf`);
            
            await logPaymentAudit({
              linkedInvoice: p.linked_invoice,
              paymentBubbleId: p.bubble_id,
              actionType: "receipt_sent_auto",
              changes: [{ field: "whatsapp_receipt", before: null, after: phone }],
              actorName,
              actorPhone,
              actorUserId,
              actorRole,
            });

            await logActivity({
              action: "send",
              entityType: "receipt",
              entityId: submittedPaymentId,
              entityLabel: invoiceRef || p.bubble_id || String(submittedPaymentId),
              description: `Receipt ${invoiceRef || p.bubble_id} auto-sent to customer (${phone}) on verification`,
              metadata: { channel: "whatsapp", recipient: phone, recipient_type: "customer", trigger: "auto_on_verify" },
            });
          }
        }
      } catch (e) {
        console.error("Failed to generate/send receipt:", e);
        await logActivity({
          action: "send",
          entityType: "receipt",
          entityId: submittedPaymentId,
          status: "failed",
          errorMessage: e instanceof Error ? e.message : String(e),
          metadata: { channel: "whatsapp", trigger: "auto_on_verify" },
        });
      }
    }

    revalidatePath("/payments");
    await logActivity({
      action: "verify",
      entityType: "payment",
      entityId: submittedPaymentId,
      entityLabel: p.bubble_id ?? null,
      metadata: {
        amount: p.amount,
        linked_invoice: p.linked_invoice,
        payment_method: p.payment_method,
      },
    });
    return { success: true, linked };
  } catch (error) {
    console.error("Database error in verifyPayment:", error);
    await logActivity({
      action: "verify",
      entityType: "payment",
      entityId: submittedPaymentId,
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Recalculate invoice payment percentage and check for full payment
 * @param invoiceBubbleId - The bubble_id of the invoice to recalculate
 * @param triggeredBy - Who triggered this recalculation (for logging)
 */
async function recalculateInvoicePaymentStatus(invoiceBubbleId: string, triggeredBy: string) {
  for (let attempt = 1; attempt <= LINK_MAX_ATTEMPTS; attempt++) {
    try {
      await db.transaction(async (tx) => {
        // Stop a hung lock from blocking the verify action forever.
        await tx.execute(sql`SET LOCAL lock_timeout = '10s'`);

        // 1. Lock the invoice row BEFORE reading the payments. Recalculations for the
        //    same invoice are serialized, and each one sees every committed link.
        const [invoice] = await tx
          .select()
          .from(invoices)
          .where(eq(invoices.bubble_id, invoiceBubbleId))
          .limit(1)
          .for("update");

        if (!invoice) {
          console.warn(`Invoice ${invoiceBubbleId} not found for payment recalculation`);
          return;
        }

        const totalAmount = parseFloat(invoice.total_amount || '0');

        // Skip if total_amount is 0 or null
        if (totalAmount <= 0) {
          console.warn(`Invoice ${invoiceBubbleId}: total_amount is ${totalAmount}, skipping recalculation`);
          return;
        }

        // 2. Get all verified payments linked to this invoice
        const linkedPayments = await tx
          .select({ amount: payments.amount, payment_date: payments.payment_date })
          .from(payments)
          .where(eq(payments.linked_invoice, invoiceBubbleId));

        // 3. Sum up all payments and track dates
        let totalPaid = 0;
        let latestPaymentDate: Date | null = null;
        let firstPaymentDate: Date | null = null;

        for (const payment of linkedPayments) {
          const amount = parseFloat(payment.amount || '0');
          totalPaid += amount;

          if (payment.payment_date) {
            const paymentDate = new Date(payment.payment_date);

            // Track latest date
            if (!latestPaymentDate || paymentDate > latestPaymentDate) {
              latestPaymentDate = paymentDate;
            }

            // Track earliest date
            if (!firstPaymentDate || paymentDate < firstPaymentDate) {
              firstPaymentDate = paymentDate;
            }
          }
        }

        // 4. Calculate percentage
        const percentage = (totalPaid / totalAmount) * 100;
        const isFullyPaid = totalPaid >= totalAmount; // Full payment when sum >= total_amount

        // 5. Determine full payment date
        // Use the latest payment date if fully paid, otherwise null
        const fullPaymentDate = isFullyPaid && latestPaymentDate ? latestPaymentDate : null;

        // 6. Update invoice with new values
        await tx.update(invoices)
          .set({
            percent_of_total_amount: percentage.toString(),
            paid_amount: totalPaid.toFixed(2),
            paid: isFullyPaid,
            first_payment_date: firstPaymentDate,
            full_payment_date: fullPaymentDate,
            last_payment_date: latestPaymentDate,
            updated_at: new Date()
          })
          .where(eq(invoices.bubble_id, invoiceBubbleId));

        console.log(`Invoice ${invoiceBubbleId}: ${percentage.toFixed(2)}% paid (${isFullyPaid ? 'FULLY PAID' : 'PARTIAL'}), triggered by ${triggeredBy}`);
      });
      return;
    } catch (error) {
      console.error(`Recalculation attempt ${attempt}/${LINK_MAX_ATTEMPTS} failed for invoice ${invoiceBubbleId}:`, error);
      if (attempt === LINK_MAX_ATTEMPTS) {
        // Recorded, not thrown: the payment is already saved and the link is handled separately.
        await logActivity({
          action: "update",
          entityType: "invoice",
          entityId: invoiceBubbleId,
          status: "failed",
          errorMessage: error instanceof Error ? error.message : String(error),
          description: `Payment total recalculation failed for invoice ${invoiceBubbleId} (triggered by ${triggeredBy}); use Recalculate % Paid`,
        });
      }
    }
  }
}

/**
 * Link a payment to an invoice's linked_payment array.
 *
 * Each attempt is one atomic statement (see appendPaymentLink), so concurrent
 * verifications on the same invoice cannot overwrite each other's link. A failed
 * attempt is retried. If every attempt fails, the failure is recorded on the payment
 * and in the activity log. It is never silently dropped, and the payment row is kept.
 */
async function linkPaymentToInvoice(invoiceBubbleId: string, paymentBubbleId: string): Promise<boolean> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= LINK_MAX_ATTEMPTS; attempt++) {
    try {
      if (await appendPaymentLink(invoiceBubbleId, paymentBubbleId)) {
        console.log(`Linked payment ${paymentBubbleId} to invoice ${invoiceBubbleId}`);
        return true;
      }
      lastError = new Error(`Invoice ${invoiceBubbleId} not found, or the payment UID is not on its array after the update`);
    } catch (error) {
      lastError = error;
    }
    console.error(`Link attempt ${attempt}/${LINK_MAX_ATTEMPTS} failed for payment ${paymentBubbleId} -> invoice ${invoiceBubbleId}:`, lastError);
  }

  await recordLinkFailure(invoiceBubbleId, paymentBubbleId, lastError);
  return false;
}

/**
 * Record a payment that could not be linked to its invoice: a label on the payment's
 * log and a failed activity-log entry. Never throws, so the verify action still completes.
 */
async function recordLinkFailure(invoiceBubbleId: string, paymentBubbleId: string | null, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const label = `[${new Date().toISOString()}] LINK FAILED to invoice ${invoiceBubbleId}: ${message}`;

  try {
    if (paymentBubbleId) {
      await db.update(payments)
        .set({ log: sql`COALESCE(${payments.log}, '') || ${"\n" + label}` })
        .where(eq(payments.bubble_id, paymentBubbleId));
    }
  } catch (labelError) {
    console.error(`Could not write link-failure label on payment ${paymentBubbleId}:`, labelError);
  }

  await logActivity({
    action: "update",
    entityType: "payment",
    entityId: paymentBubbleId,
    status: "failed",
    errorMessage: message,
    description: `Payment ${paymentBubbleId ?? "(no UID)"} was verified but is NOT linked to invoice ${invoiceBubbleId}; run Sync Missing Payment Links to repair`,
  });
}

// ============================================================================
// NEW ACTIONS FOR PAYMENT MANAGEMENT
// ============================================================================

interface UpdatePaymentParams {
  amount?: string;
  payment_method?: string;
  payment_date?: Date;
  epp_type?: string | null;
  epp_month?: string | null;
  issuer_bank?: string | null;
}

interface UpdateVerifiedPaymentParams extends UpdatePaymentParams {
  /** bubble_id of the user this payment belongs to. Written to both created_by and linked_agent. */
  linked_user?: string | null;
}

/** Users an admin can link a verified payment to (bubble_id keyspace). */
export async function getPaymentUserOptions() {
  try {
    const rows = await db
      .select({ bubble_id: users.bubble_id, name: users.name, email: users.email })
      .from(users)
      .orderBy(users.name);
    return rows
      .filter((u) => u.bubble_id)
      .map((u) => ({ bubble_id: u.bubble_id as string, name: u.name || u.email || (u.bubble_id as string) }));
  } catch (error) {
    console.error("Error fetching payment user options:", error);
    return [];
  }
}

export async function updateVerifiedPayment(id: number, rawUpdates: UpdateVerifiedPaymentParams, user: string) {
  const { linked_user, ...updates } = rawUpdates;
  try {
    // Get current payment
    const current = await db.query.payments.findFirst({
      where: eq(payments.id, id)
    });

    if (!current) throw new Error("Payment not found");

    const changes: string[] = [];
    const dateStr = new Date().toISOString();

    if (updates.amount && updates.amount !== current.amount) {
      changes.push(`[${dateStr}] ${user} changed Amount from ${current.amount} to ${updates.amount}`);
    }
    if (updates.payment_method && updates.payment_method !== current.payment_method) {
      changes.push(`[${dateStr}] ${user} changed Method from ${current.payment_method} to ${updates.payment_method}`);
    }
    if (updates.payment_date && current.payment_date && updates.payment_date.getTime() !== current.payment_date.getTime()) {
      changes.push(`[${dateStr}] ${user} changed Date from ${current.payment_date.toISOString()} to ${updates.payment_date.toISOString()}`);
    }
    if ('epp_type' in updates && (updates.epp_type ?? null) !== (current.epp_type ?? null)) {
      changes.push(`[${dateStr}] ${user} changed EPP Type from ${current.epp_type || 'None'} to ${updates.epp_type || 'None'}`);
    }
    if ('issuer_bank' in updates && (updates.issuer_bank ?? null) !== (current.issuer_bank ?? null)) {
      changes.push(`[${dateStr}] ${user} changed Issuer Bank from ${current.issuer_bank || 'None'} to ${updates.issuer_bank || 'None'}`);
    }
    if ('epp_month' in updates && (updates.epp_month ?? null) !== (current.epp_month ?? null)) {
      changes.push(`[${dateStr}] ${user} changed EPP Month from ${current.epp_month || 'None'} to ${updates.epp_month || 'None'}`);
    }

    // Linked user: the page shows created_by first, then linked_agent, so both
    // are moved together to keep the displayed user and the agent in step.
    const userFields: { created_by?: string; linked_agent?: string } = {};
    const newUserId = typeof linked_user === "string" ? linked_user.trim() : "";
    const currentUserId = current.created_by || current.linked_agent || "";
    if (newUserId && (newUserId !== current.created_by || newUserId !== current.linked_agent)) {
      const target = await db.query.users.findFirst({ where: eq(users.bubble_id, newUserId) });
      if (!target) throw new Error("Selected user not found");
      let currentName = "None";
      if (currentUserId) {
        const prev = await db.query.users.findFirst({ where: eq(users.bubble_id, currentUserId) });
        currentName = prev?.name || prev?.email || currentUserId;
      }
      const newName = target.name || target.email || newUserId;
      userFields.created_by = newUserId;
      userFields.linked_agent = newUserId;
      changes.push(`[${dateStr}] ${user} changed Linked User from ${currentName} (${currentUserId || '-'}) to ${newName} (${newUserId})`);
    }

    if (changes.length === 0) return { success: true, message: "No changes detected" };

    const newLog = (current.log ? current.log + "\n" : "") + changes.join("\n");

    await db.update(payments)
      .set({
        ...updates,
        ...userFields,
        log: newLog,
        updated_at: new Date()
      })
      .where(eq(payments.id, id));

    await logPaymentAudit({
      linkedInvoice: current.linked_invoice,
      paymentBubbleId: current.bubble_id,
      actionType: 'update',
      changes: changes.map((c) => {
        const match = c.match(/changed (.+?) from (.+?) to (.+)/);
        return match
          ? { field: match[1], before: match[2], after: match[3] }
          : { field: 'payment', before: null, after: c };
      }),
      actorName: user,
    });

    // Keep the invoice's calculated fields (percent_of_total_amount, paid_amount,
    // paid, payment dates) in sync after a verified payment's amount/date changes.
    if (current.linked_invoice && (updates.amount || updates.payment_date)) {
      try {
        await recalculateInvoicePaymentStatus(current.linked_invoice, user);
      } catch (recalcErr) {
        console.error(`Recalculation failed for invoice ${current.linked_invoice} after payment ${id} update:`, recalcErr);
      }
    }

    revalidatePath("/payments");
    await logActivity({
      action: "update",
      entityType: "payment",
      entityId: id,
      entityLabel: current.bubble_id ?? null,
      fields: [...Object.keys(updates), ...Object.keys(userFields)],
      description: `${user} updated payment ${current.bubble_id ?? id} (${changes.length} change${changes.length === 1 ? "" : "s"})`,
      metadata: {
        linked_invoice: current.linked_invoice,
        ...(userFields.created_by
          ? { linked_user_before: { created_by: current.created_by, linked_agent: current.linked_agent }, linked_user_after: userFields.created_by }
          : {}),
      },
    });
    return { success: true, message: "Payment updated successfully" };
  } catch (error) {
    console.error("Error updating verified payment:", error);
    await logActivity({
      action: "update",
      entityType: "payment",
      entityId: id,
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function updateSubmittedPayment(id: number, updates: UpdatePaymentParams, user: string) {
  try {
    // Get current payment
    const current = await db.query.submitted_payments.findFirst({
      where: eq(submitted_payments.id, id)
    });

    if (!current) throw new Error("Payment not found");

    const changes: string[] = [];
    const dateStr = new Date().toISOString();

    if (updates.amount && updates.amount !== current.amount) {
      changes.push(`[${dateStr}] ${user} changed Amount from ${current.amount} to ${updates.amount}`);
    }
    if (updates.payment_method && updates.payment_method !== current.payment_method) {
      changes.push(`[${dateStr}] ${user} changed Method from ${current.payment_method} to ${updates.payment_method}`);
    }
    if (updates.payment_date && current.payment_date && updates.payment_date.getTime() !== current.payment_date.getTime()) {
      changes.push(`[${dateStr}] ${user} changed Date from ${current.payment_date.toISOString()} to ${updates.payment_date.toISOString()}`);
    }
    if ('epp_type' in updates && (updates.epp_type ?? null) !== (current.epp_type ?? null)) {
      changes.push(`[${dateStr}] ${user} changed EPP Type from ${current.epp_type || 'None'} to ${updates.epp_type || 'None'}`);
    }
    if ('issuer_bank' in updates && (updates.issuer_bank ?? null) !== (current.issuer_bank ?? null)) {
      changes.push(`[${dateStr}] ${user} changed Issuer Bank from ${current.issuer_bank || 'None'} to ${updates.issuer_bank || 'None'}`);
    }
    if ('epp_month' in updates && (updates.epp_month ?? null) !== (current.epp_month ?? null)) {
      changes.push(`[${dateStr}] ${user} changed EPP Month from ${current.epp_month || 'None'} to ${updates.epp_month || 'None'}`);
    }

    if (changes.length === 0) return { success: true, message: "No changes detected" };

    const newLog = (current.log ? current.log + "\n" : "") + changes.join("\n");

    await db.update(submitted_payments)
      .set({
        ...updates,
        log: newLog,
        updated_at: new Date()
      })
      .where(eq(submitted_payments.id, id));

    await logPaymentAudit({
      linkedInvoice: current.linked_invoice,
      paymentBubbleId: current.bubble_id,
      actionType: 'update',
      changes: changes.map((c) => {
        const match = c.match(/changed (.+?) from (.+?) to (.+)/);
        return match
          ? { field: match[1], before: match[2], after: match[3] }
          : { field: 'payment', before: null, after: c };
      }),
      actorName: user,
    });

    revalidatePath("/payments");
    await logActivity({
      action: "update",
      entityType: "submitted_payment",
      entityId: id,
      entityLabel: current.bubble_id ?? null,
      fields: Object.keys(updates),
      description: `${user} updated submitted payment ${current.bubble_id ?? id} (${changes.length} change${changes.length === 1 ? "" : "s"})`,
      metadata: { linked_invoice: current.linked_invoice },
    });
    return { success: true, message: "Submitted payment updated successfully" };
  } catch (error) {
    console.error("Error updating submitted payment:", error);
    await logActivity({
      action: "update",
      entityType: "submitted_payment",
      entityId: id,
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function softDeleteSubmittedPayment(id: number, user: string) {
  try {
    const current = await db.query.submitted_payments.findFirst({
      where: eq(submitted_payments.id, id)
    });

    if (!current) throw new Error("Payment not found");

    const dateStr = new Date().toISOString();
    const logEntry = `[${dateStr}] ${user} deleted this submission.`;
    const newLog = (current.log ? current.log + "\n" : "") + logEntry;

    await db.update(submitted_payments)
      .set({
        status: 'deleted',
        log: newLog,
        updated_at: new Date()
      })
      .where(eq(submitted_payments.id, id));

    await logPaymentAudit({
      linkedInvoice: current.linked_invoice,
      paymentBubbleId: current.bubble_id,
      actionType: 'delete',
      changes: [{ field: 'status', before: current.status, after: 'deleted' }],
      actorName: user,
    });

    revalidatePath("/payments");
    await logActivity({
      action: "delete",
      entityType: "submitted_payment",
      entityId: id,
      entityLabel: current.bubble_id ?? null,
      description: `${user} deleted submitted payment ${current.bubble_id ?? id}`,
      metadata: { linked_invoice: current.linked_invoice, amount: current.amount },
    });
    return { success: true };
  } catch (error) {
    console.error("Error deleting submitted payment:", error);
    await logActivity({
      action: "delete",
      entityType: "submitted_payment",
      entityId: id,
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

export async function runPaymentReconciliation() {
  try {
    // 1. Get all pending submitted payments
    const pending = await db.select().from(submitted_payments).where(eq(submitted_payments.status, 'pending'));

    let matchedCount = 0;

    for (const p of pending) {
      // 2. Check for match in verified payments
      // Match criteria: Amount, Date (roughly), Agent, Customer, Invoice

      const conditions = [
        p.amount ? eq(payments.amount, p.amount) : undefined,
        p.linked_agent ? eq(payments.linked_agent, p.linked_agent) : undefined,
        p.linked_invoice ? eq(payments.linked_invoice, p.linked_invoice) : undefined,
      ].filter(Boolean); // Remove undefined

      // Note: Dates might differ slightly due to timezones, so exact match is risky.
      // But for now, let's trust the 5-column rule requested: Amount, Agent, Customer, Invoice, Date

      const potentialMatches = await db.select().from(payments).where(and(...conditions as any));

      // Refine match: Check date within 24 hours? Or exact?
      // "pick 5 column to check" -> let's try strict match first, if it fails, maybe relax date

      const match = potentialMatches.find(pm => {
        // Date check (ignore time)
        const d1 = pm.payment_date ? new Date(pm.payment_date).toDateString() : '';
        const d2 = p.payment_date ? new Date(p.payment_date).toDateString() : '';

        // Customer check
        const c1 = pm.linked_customer || '';
        const c2 = p.linked_customer || '';

        return d1 === d2 && c1 === c2;
      });

      if (match) {
        // 3. Mark as verified/deleted if match found
        await db.update(submitted_payments)
          .set({
            status: 'deleted', // or 'verified' -> Request says "mark the submitted payment as deleted"
            log: (p.log || '') + `\n[${new Date().toISOString()}] System Auto-Reconciliation: Matched with verified payment ID ${match.id}`,
            updated_at: new Date()
          })
          .where(eq(submitted_payments.id, p.id));
        matchedCount++;
      }
    }

    revalidatePath("/payments");
    await logActivity({
      action: "reconcile",
      entityType: "payment",
      description: `Payment reconciliation run — ${matchedCount} matched of ${pending.length} pending`,
      metadata: { matched: matchedCount, pending: pending.length },
    });
    return { success: true, count: matchedCount };
  } catch (error) {
    console.error("Reconciliation error:", error);
    await logActivity({
      action: "reconcile",
      entityType: "payment",
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Rescans all paid invoices that are missing a full_payment_date
 * and populates it based on the latest payment date.
 */
export async function getEppPayments(search?: string) {
  try {
    // Get only EPP payments (filtered by epp_type = 'EPP')
    const eppFilter = eq(payments.epp_type, 'EPP');

    const searchFilter = search
      ? or(
        ilike(payments.remark, `%${search}%`),
        ilike(payments.issuer_bank, `%${search}%`),
        ilike(users.name, `%${search}%`),
        ilike(users.email, `%${search}%`),
        ilike(agentUser.name, `%${search}%`),
        ilike(customers.name, `%${search}%`),
        sql`CAST(${payments.created_by} AS TEXT) ILIKE ${`%${search}%`}`
      )
      : undefined;
    const whereClause = searchFilter ? and(eppFilter, searchFilter) : eppFilter;

    const data = await db
      .select({
        id: payments.id,
        bubble_id: payments.bubble_id,
        amount: payments.amount,
        payment_date: payments.payment_date,
        attachment: payments.attachment,
        agent_name: agentUser.name,
        customer_name: customers.name,
        issuer_bank: payments.issuer_bank,
        epp_month: payments.epp_month,
        epp_type: payments.epp_type,
        epp_cost: payments.epp_cost,
        payment_method: payments.payment_method,
        remark: payments.remark,
        log: payments.log,
        created_by_user_name: users.name,
        created_by_user_email: users.email,
      })
      .from(payments)
      .leftJoin(users, eq(payments.created_by, users.bubble_id))
      .leftJoin(agentUser, eq(payments.linked_agent, agentUser.bubble_id))
      .leftJoin(customers, eq(payments.linked_customer, customers.customer_id))
      .where(whereClause)
      .orderBy(desc(payments.payment_date))
      .limit(5000);

    // Calculate EPP cost for any that are missing it
    const updatedData = await Promise.all(data.map(async (payment) => {
      if (payment.epp_type === 'EPP' && (!payment.epp_cost || Number(payment.epp_cost) === 0)) {
        const tenure = payment.epp_month ? parseInt(payment.epp_month) : null;
        const amount = payment.amount ? parseFloat(payment.amount) : null;
        const bank = payment.issuer_bank;

        if (amount && tenure && bank) {
          const rate = await getEppRateFromDb(bank, tenure);
          if (rate !== null) {
            const eppCost = calculateEppCost(amount, rate);
            await db.update(payments)
              .set({ epp_cost: eppCost.toString() })
              .where(eq(payments.id, payment.id));
          }
        }
      }
      return payment;
    }));

    return updatedData;
  } catch (error) {
    console.error("Database error in getEppPayments:", error);
    throw error;
  }
}

/**
 * Get EPP rate from database (fallback to config if needed)
 */
async function getEppRateFromDb(bank: string, tenure: number): Promise<number | null> {
  // First try to get from database
  // For now, use the config function
  return getEppRate(bank, tenure);
}

export async function getPaymentsWithoutMethod(search?: string) {
  try {
    const searchFilters = search
      ? or(
        ilike(payments.remark, `%${search}%`),
        ilike(users.name, `%${search}%`),
        ilike(users.email, `%${search}%`),
        ilike(agentUser.name, `%${search}%`),
        ilike(customers.name, `%${search}%`),
        sql`CAST(${payments.created_by} AS TEXT) ILIKE ${`%${search}%`}`
      )
      : undefined;

    const whereClause = searchFilters
      ? and(
        and(
          or(isNull(payments.payment_method), eq(payments.payment_method, '')),
          or(isNull(payments.payment_method_v2), eq(payments.payment_method_v2, ''))
        ),
        searchFilters
      )
      : and(
        or(isNull(payments.payment_method), eq(payments.payment_method, '')),
        or(isNull(payments.payment_method_v2), eq(payments.payment_method_v2, ''))
      );

    const data = await db
      .select({
        id: payments.id,
        bubble_id: payments.bubble_id,
        amount: payments.amount,
        payment_date: payments.payment_date,
        attachment: payments.attachment,
        agent_name: agentUser.name,
        customer_name: customers.name,
        issuer_bank: payments.issuer_bank,
        epp_type: payments.epp_type,
        epp_month: payments.epp_month,
        remark: payments.remark,
        payment_method: payments.payment_method,
        payment_method_v2: payments.payment_method_v2,
        log: payments.log,
        created_by_user_name: users.name,
        created_by_user_email: users.email,
      })
      .from(payments)
      .leftJoin(users, eq(payments.created_by, users.bubble_id))
      .leftJoin(agentUser, eq(payments.linked_agent, agentUser.bubble_id))
      .leftJoin(customers, eq(payments.linked_customer, customers.customer_id))
      .where(whereClause)
      .orderBy(desc(payments.payment_date))
      .limit(5000);

    return data;
  } catch (error) {
    console.error("Database error in getPaymentsWithoutMethod:", error);
    throw error;
  }
}

export async function bulkAIUpdatePaymentMethod(paymentIds: number[]) {
  const results: {
    id: number;
    success: boolean;
    payment_method?: string;
    is_epp?: boolean;
    bank?: string | null;
    tenure?: string | null;
    error?: string;
  }[] = [];

  for (const id of paymentIds) {
    try {
      // 1. Fetch the payment
      const payment = await db.query.payments.findFirst({
        where: eq(payments.id, id),
      });
      if (!payment) {
        results.push({ id, success: false, error: "Payment not found" });
        continue;
      }
      if (!payment.attachment || payment.attachment.length === 0) {
        results.push({ id, success: false, error: "No attachment" });
        continue;
      }

      // 2. Fetch attachment and convert to base64 (handles both S3 and Railway)
      const { data: base64Data, mimeType } = await fetchAttachmentForAI(payment.attachment[0]);

      // 3. Call Gemini with enhanced payment method detection prompt
      const prompt = `
You are analyzing a payment receipt/bank transfer screenshot to determine the PAYMENT METHOD.

**Classification rules — pick ONE:**
| Keywords on receipt | payment_method |
|---|---|
| "Fund Transfer", "Giro", "Cash Deposit", "DuitNow", "IBG", "Instant Transfer", "Online Banking", "RENTAS" | "Online Transfer" |
| "EMV SALE", "VISA", "MASTERCARD", "Credit Card", card number starting with 4xxx or 5xxx | "Credit Card" |
| "E-Wallet", "GrabPay", "Touch n Go", "TnG", "Boost", "ShopeePay" | "E-Wallet" |
| "Cheque", "Check", cheque number | "Cheque" |
| No digital indicators, "Cash" | "Cash" |

**EPP detection (layered on top of Credit Card):**
If any of TENURE / MONTHLY REPAYMENT / INSTALLMENT fields are present → is_epp: true.
When EPP is detected:
- payment_method stays "Credit Card"
- bank: Map to one of these exact values: "MBB" (Maybank), "PBB" (Public Bank), "HLB" (Hong Leong Bank), "CIMB", "AM Bank" (AmBank), "UOB", "OCBC". Use the closest match.
- tenure: The number of months (numeric only, e.g., 36)

**Also extract:**
- amount: Total payment amount (numeric, e.g. "1115.00")
- date: Payment date in YYYY-MM-DD format

Respond ONLY with a JSON object:
{
  "amount": "1115.00",
  "date": "2026-01-01",
  "payment_method": "Online Transfer",
  "is_epp": false,
  "bank": null,
  "tenure": null
}
If you cannot determine the payment method, set payment_method to null.
For is_epp, default to false if unsure.
`;

      const aiResponse = await generateWithGemini(prompt, {
        model: "gemini-3-flash-preview",
        temperature: 0,
        file: { mimeType, data: base64Data },
      });

      // 4. Parse response
      const jsonMatch = aiResponse.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        results.push({ id, success: false, error: "Failed to parse AI response" });
        continue;
      }
      const parsed = JSON.parse(jsonMatch[0]);

      if (!parsed.payment_method) {
        results.push({ id, success: false, error: "AI could not determine method" });
        continue;
      }

      // 5. Build update object
      const updateObj: Record<string, any> = {
        payment_method: parsed.payment_method,
        updated_at: new Date(),
      };
      if (parsed.is_epp && parsed.bank) {
        updateObj.epp_type = "EPP";
        updateObj.issuer_bank = parsed.bank;
        if (parsed.tenure) updateObj.epp_month = String(parsed.tenure);
      }

      // 6. Build log entry
      const dateStr = new Date().toISOString();
      const logParts = [`[${dateStr}] AI Bulk Scan: Set method to "${parsed.payment_method}"`];
      if (parsed.is_epp) {
        logParts.push(`EPP detected: ${parsed.bank || "?"} / ${parsed.tenure || "?"} months`);
      }
      const logEntry = logParts.join(", ");
      updateObj.log = (payment.log ? payment.log + "\n" : "") + logEntry;

      // 7. Write to DB
      await db.update(payments).set(updateObj).where(eq(payments.id, id));

      results.push({
        id,
        success: true,
        payment_method: parsed.payment_method,
        is_epp: parsed.is_epp || false,
        bank: parsed.bank || null,
        tenure: parsed.tenure || null,
      });
    } catch (error: any) {
      results.push({ id, success: false, error: error.message || "Unknown error" });
    }
  }

  revalidatePath("/payments");
  const okCount = results.filter((r) => r.success).length;
  await logActivity({
    action: "update",
    entityType: "payment",
    fields: ["payment_method", "epp_type", "issuer_bank", "epp_month"],
    description: `AI bulk payment-method update — ${okCount} of ${paymentIds.length} succeeded`,
    status: okCount === paymentIds.length ? "success" : "failed",
    metadata: { requested: paymentIds.length, succeeded: okCount, payment_ids: paymentIds },
  });
  return results;
}

export async function rescanFullPaymentDates() {
  try {
    // 1. Find all paid invoices where full_payment_date is null
    const paidInvoices = await db
      .select({
        id: invoices.id,
        bubble_id: invoices.bubble_id,
        total_amount: invoices.total_amount,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.paid, true),
          isNull(invoices.full_payment_date)
        )
      );

    console.log(`Rescanning ${paidInvoices.length} paid invoices for missing full_payment_date...`);
    let updatedCount = 0;

    for (const inv of paidInvoices) {
      if (!inv.bubble_id) continue;

      // 2. Find all verified payments for this invoice
      const vPayments = await db
        .select({
          payment_date: payments.payment_date,
          amount: payments.amount,
        })
        .from(payments)
        .where(eq(payments.linked_invoice, inv.bubble_id));

      if (vPayments.length === 0) continue;

      // 3. Find latest payment date
      let latestDate: Date | null = null;
      let totalPaid = 0;

      for (const p of vPayments) {
        totalPaid += parseFloat(p.amount || "0");
        if (p.payment_date) {
          const d = new Date(p.payment_date);
          if (!latestDate || d > latestDate) {
            latestDate = d;
          }
        }
      }

      // 4. Update if we found a date
      if (latestDate) {
        await db.update(invoices)
          .set({
            full_payment_date: latestDate,
            last_payment_date: latestDate,
            updated_at: new Date()
          })
          .where(eq(invoices.id, inv.id));
        updatedCount++;
      }
    }

    revalidatePath("/payments");
    await logActivity({
      action: "update",
      entityType: "invoice",
      fields: ["full_payment_date", "last_payment_date"],
      description: `Full-payment-date rescan — ${updatedCount} invoice${updatedCount === 1 ? "" : "s"} updated`,
      metadata: { updated: updatedCount },
    });
    return { success: true, count: updatedCount };
  } catch (error) {
    console.error("Scan error:", error);
    await logActivity({
      action: "update",
      entityType: "invoice",
      fields: ["full_payment_date", "last_payment_date"],
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Run Commission Calculation for Fully Paid Invoices
 * Processes in batches of 50 to avoid timeout.
 */
export async function runCommissionCalculation() {
  try {
    // 1. Fetch random 50 fully paid invoices that might need processing
    // Prioritize those with empty description, but also include some others to ensure updates
    // For simplicity in this action, we'll just grab 50 fully paid invoices where description is null OR order by updated_at ASC

    // 1. Fetch ALL fully paid invoices to process
    // Prioritize oldest updated_at to ensure consistent updates across all records
    const invoicesToProcess = await db.select({
      id: invoices.id,
      bubble_id: invoices.bubble_id,
      invoice_number: invoices.invoice_number,
      total_amount: invoices.total_amount,
      amount: invoices.amount,
      linked_payment: invoices.linked_payment,
      linked_invoice_item: invoices.linked_invoice_item
    })
      .from(invoices)
      .where(
        or(
          eq(invoices.status, 'FULLY PAID'),
          sql`CAST(${invoices.percent_of_total_amount} AS NUMERIC) >= 99.9`
        )
      )
      .orderBy(invoices.updated_at);

    if (invoicesToProcess.length === 0) {
      return { success: true, count: 0, message: "No fully paid invoices found." };
    }

    let processedCount = 0;

    for (const inv of invoicesToProcess) {
      if (!inv.bubble_id) continue;

      // 1. Get Payments
      let totalReceived = 0;
      let totalEppCost = 0;
      const paymentListLines: string[] = [];

      if (inv.linked_payment && inv.linked_payment.length > 0) {
        // Filter out nulls
        const validPaymentIds = inv.linked_payment.filter(id => id !== null) as string[];

        if (validPaymentIds.length > 0) {
          const linkedPayments = await db.select().from(payments)
            .where(inArray(payments.bubble_id, validPaymentIds));

          for (const pay of linkedPayments) {
            const amount = parseFloat(pay.amount || '0');
            totalReceived += amount;

            const eppCost = parseFloat(pay.epp_cost || '0');
            totalEppCost += eppCost;

            const dateStr = pay.payment_date ? new Date(pay.payment_date).toISOString().split('T')[0] : '-';
            const bank = pay.issuer_bank || 'Unknown Bank';
            const tenure = pay.epp_month ? `${pay.epp_month}mos` : '';
            const bankInfo = `${bank} ${tenure}`.trim();

            paymentListLines.push(
              `RM ${amount.toFixed(2)} | ${dateStr} | ${pay.payment_method || '-'} | ${bankInfo.replace('Unknown Bank', '')} | RM ${eppCost.toFixed(2)}`
            );
          }
        }
      }

      // 2. Get Vouchers
      let totalVoucherCost = 0;
      const voucherListLines: string[] = [];

      if (inv.linked_invoice_item && inv.linked_invoice_item.length > 0) {
        const validItemIds = inv.linked_invoice_item.filter(id => id !== null) as string[];

        if (validItemIds.length > 0) {
          const linkedItems = await db.select().from(invoice_items)
            .where(inArray(invoice_items.bubble_id, validItemIds));

          for (const item of linkedItems) {
            if (item.linked_voucher) {
              const voucher = await db.select().from(vouchers)
                .where(eq(vouchers.bubble_id, item.linked_voucher))
                .limit(1);

              if (voucher.length > 0) {
                const v = voucher[0];
                const deductable = v.deductable_from_commission || 0;
                totalVoucherCost += deductable;

                voucherListLines.push(`${v.title} (Comm. Deduct: RM ${deductable})`);
              }
            }
          }
        }
      }

      // 3. Calculations
      const invoiceTotal = parseFloat(inv.total_amount || inv.amount || '0');
      let percentStr = "0.00%";
      if (invoiceTotal > 0) {
        const percent = (totalReceived / invoiceTotal) * 100;
        percentStr = percent.toFixed(2) + "%";
      }

      const amountEligible = invoiceTotal - (totalEppCost + totalVoucherCost);

      // 4. Construct Description
      const description = `List Of Payment
${paymentListLines.length > 0 ? paymentListLines.map((l, i) => `${i + 1}. ${l}`).join('\n') : 'No payments found'}

List Of Voucher in this Invoice :
${voucherListLines.length > 0 ? voucherListLines.map((l, i) => `${i + 1}. ${l}`).join('\n') : 'No vouchers found'}

Invoice Final Amount : RM ${invoiceTotal.toFixed(2)}
Total Received : RM ${totalReceived.toFixed(2)}
Percent of Total Payment : ${percentStr}

EPP INTEREST TOTAL : RM ${totalEppCost.toFixed(2)}
VOUCHER COST TOTAL : RM ${totalVoucherCost.toFixed(2)}

Invoice.amount_eligible_for_comm = RM ${amountEligible.toFixed(2)}`;

      // 5. Update Invoice
      await db.update(invoices)
        .set({
          eligible_amount_description: description,
          amount_eligible_for_comm: amountEligible.toFixed(2),
          updated_at: new Date()
        })
        .where(eq(invoices.id, inv.id));

      processedCount++;
    }

    revalidatePath("/payments");
    await logActivity({
      action: "calculate",
      entityType: "commission",
      description: `Commission calculation run — ${processedCount} invoice${processedCount === 1 ? "" : "s"} processed`,
      metadata: { processed: processedCount },
    });
    return { success: true, count: processedCount, message: `Processed ${processedCount} invoices` };

  } catch (error) {
    console.error("Commission Calculation Action Error:", error);
    await logActivity({
      action: "calculate",
      entityType: "commission",
      status: "failed",
      errorMessage: String(error),
    });
    return { success: false, error: String(error) };
  }
}

/**
 * Get Receipt Preview HTML
 */
export async function getPaymentReceiptPreview(paymentId: number) {
  try {
    const pRecord = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
    if (!pRecord || pRecord.length === 0) {
      throw new Error("Payment not found");
    }
    const p = pRecord[0];

    if (!p.bubble_id || !p.linked_customer) {
      throw new Error("Payment missing bubble_id or linked_customer");
    }

    const cust = await db.select().from(customers).where(eq(customers.customer_id, p.linked_customer)).limit(1);
    let invoiceRef = "";
    if (p.linked_invoice) {
      const inv = await db.select().from(invoices).where(eq(invoices.bubble_id, p.linked_invoice)).limit(1);
      if (inv.length > 0) invoiceRef = inv[0].invoice_number || "";
    }
    if (cust.length === 0) {
      throw new Error("Customer not found");
    }

    const c = cust[0];
    let rawPhone = c.phone || "";
    let phone = rawPhone.replace(/[^0-9]/g, "");
    if (phone.startsWith("0")) phone = "6" + phone;
    
    let agentPhone = "";
    let agentName = "";
    if (p.linked_agent) {
      const agRecord = await db.select().from(users).where(eq(users.bubble_id, p.linked_agent)).limit(1);
      if (agRecord.length > 0) {
        let rawAgentPhone = agRecord[0].contact || "";
        agentPhone = rawAgentPhone.replace(/[^0-9]/g, "");
        if (agentPhone.startsWith("0")) agentPhone = "6" + agentPhone;
        agentName = agRecord[0].name || "";
      }
    }

    const numAmount = typeof p.amount === 'string' ? parseFloat(p.amount) : (p.amount || 0);

    let paymentSeq = 1;
    if (p.linked_invoice) {
      const allInvoicePayments = await db
        .select()
        .from(payments)
        .where(eq(payments.linked_invoice, p.linked_invoice))
        .orderBy(payments.payment_date, payments.created_at);
      
      const idx = allInvoicePayments.findIndex(pay => pay.id === p.id);
      if (idx !== -1) {
        paymentSeq = idx + 1;
      }
    }
    const padSeq = String(paymentSeq).padStart(2, '0');
    const voucherNo = invoiceRef ? `${invoiceRef}-PAY${padSeq}` : `OR-${p.bubble_id.substring(0, 7).toUpperCase()}-PAY${padSeq}`;

    const { getReceiptHtml } = await import("@/lib/receipt-template");
    const { numberToWords } = await import("@/lib/number-to-words");

    const receiptHtml = getReceiptHtml({
      customerName: c.name || "",
      customerAddress: c.address || "",
      voucherNo: voucherNo,
      receiptDate: new Date(p.payment_date || p.created_at || new Date()).toLocaleDateString('en-GB'),
      amountInWords: numberToWords(numAmount),
      paymentMethod: p.payment_method || p.payment_method_v2 || "",
      chequeNo: p.remark || "",
      paymentAmount: numAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      invoiceRef: invoiceRef,
      description: `PAYMENT FOR - ${invoiceRef || 'INVOICE'}`
    });

    // Fetch audit logs for this receipt
    const logs = await db.select({
      action_type: invoice_audit_log.action_type,
      actor_name: invoice_audit_log.actor_name,
      edited_at: invoice_audit_log.edited_at,
    })
    .from(invoice_audit_log)
    .where(
      and(
        eq(invoice_audit_log.entity_id, p.bubble_id),
        inArray(invoice_audit_log.action_type, ["receipt_sent_auto", "receipt_sent_manual"])
      )
    )
    .orderBy(desc(invoice_audit_log.edited_at));

    return { success: true, html: receiptHtml, phone, logs, agentPhone, agentName };
  } catch (error: any) {
    console.error("getPaymentReceiptPreview error:", error);
    return { success: false, error: error.message };
  }
}

/**
 * Manually generate PDF and send via WhatsApp
 */
export async function manualSendReceipt(paymentId: number) {
  try {
    const user = await getUser();
    const actorName = user?.name || "System";
    const actorPhone = user?.phone || "";
    const actorUserId = user?.userId || "";
    const actorRole = user?.role || "admin";

    const preview = await getPaymentReceiptPreview(paymentId);
    if (!preview.success || !preview.html || !preview.phone) {
      throw new Error(preview.error || "Failed to generate receipt preview");
    }

    const { generateGenericPdf } = await import("@/lib/pdf-generator");
    const { sendReceiptViaWhatsApp } = await import("@/lib/whatsapp/send-receipt");

    const pdfId = await generateGenericPdf(preview.html);
    const pdfUrl = `https://pdf-gen-production-6c81.up.railway.app/api/download/${pdfId}`;

    const pRecord = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
    const p = pRecord[0];
    let invoiceRef = "";
    if (p.linked_invoice) {
      const inv = await db.select().from(invoices).where(eq(invoices.bubble_id, p.linked_invoice)).limit(1);
      if (inv.length > 0) invoiceRef = inv[0].invoice_number || "";
    }

    const res = await sendReceiptViaWhatsApp(preview.phone, pdfUrl, `Official_Receipt_${invoiceRef || p.bubble_id?.substring(0, 7) || paymentId}.pdf`);
    
    await logPaymentAudit({
      linkedInvoice: p.linked_invoice,
      paymentBubbleId: p.bubble_id,
      actionType: "receipt_sent_manual",
      changes: [{ field: "whatsapp_receipt", before: null, after: preview.phone }],
      actorName,
      actorPhone,
      actorUserId,
      actorRole,
    });

    await logActivity({
      action: "send",
      entityType: "receipt",
      entityId: paymentId,
      entityLabel: invoiceRef || p.bubble_id || String(paymentId),
      description: `${actorName} sent receipt ${invoiceRef || p.bubble_id || paymentId} to customer (${preview.phone})`,
      metadata: { channel: "whatsapp", recipient: preview.phone, recipient_type: "customer" },
    });

    return { success: true, result: res };
  } catch (error: any) {
    console.error("manualSendReceipt error:", error);
    await logActivity({
      action: "send",
      entityType: "receipt",
      entityId: paymentId,
      status: "failed",
      errorMessage: error?.message ?? String(error),
      metadata: { channel: "whatsapp", recipient_type: "customer" },
    });
    return { success: false, error: error.message };
  }
}

/**
 * Manually generate PDF and send via WhatsApp to Sales Agent
 */
export async function manualSendReceiptToAgent(paymentId: number) {
  try {
    const user = await getUser();
    const actorName = user?.name || "System";
    const actorPhone = user?.phone || "";
    const actorUserId = user?.userId || "";
    const actorRole = user?.role || "admin";

    const preview = await getPaymentReceiptPreview(paymentId);
    if (!preview.success || !preview.html || !preview.agentPhone) {
      throw new Error(preview.error || "Failed to generate receipt preview or missing agent phone");
    }

    const { generateGenericPdf } = await import("@/lib/pdf-generator");
    const { sendReceiptViaWhatsApp } = await import("@/lib/whatsapp/send-receipt");

    const pdfId = await generateGenericPdf(preview.html);
    const pdfUrl = `https://pdf-gen-production-6c81.up.railway.app/api/download/${pdfId}`;

    const pRecord = await db.select().from(payments).where(eq(payments.id, paymentId)).limit(1);
    const p = pRecord[0];
    let invoiceRef = "";
    if (p.linked_invoice) {
      const inv = await db.select().from(invoices).where(eq(invoices.bubble_id, p.linked_invoice)).limit(1);
      if (inv.length > 0) invoiceRef = inv[0].invoice_number || "";
    }

    const res = await sendReceiptViaWhatsApp(preview.agentPhone, pdfUrl, `Official_Receipt_${invoiceRef || p.bubble_id?.substring(0, 7) || paymentId}.pdf`);
    
    await logPaymentAudit({
      linkedInvoice: p.linked_invoice,
      paymentBubbleId: p.bubble_id,
      actionType: "receipt_sent_manual",
      changes: [{ field: "whatsapp_receipt", before: null, after: `Agent: ${preview.agentPhone}` }],
      actorName,
      actorPhone,
      actorUserId,
      actorRole,
    });

    await logActivity({
      action: "send",
      entityType: "receipt",
      entityId: paymentId,
      entityLabel: invoiceRef || p.bubble_id || String(paymentId),
      description: `${actorName} sent receipt ${invoiceRef || p.bubble_id || paymentId} to agent (${preview.agentPhone})`,
      metadata: { channel: "whatsapp", recipient: preview.agentPhone, recipient_type: "agent" },
    });

    return { success: true, result: res };
  } catch (error: any) {
    console.error("manualSendReceiptToAgent error:", error);
    await logActivity({
      action: "send",
      entityType: "receipt",
      entityId: paymentId,
      status: "failed",
      errorMessage: error?.message ?? String(error),
      metadata: { channel: "whatsapp", recipient_type: "agent" },
    });
    return { success: false, error: error.message };
  }
}
