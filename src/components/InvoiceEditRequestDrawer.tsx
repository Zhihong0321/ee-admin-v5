"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Loader2,
  Package,
  Paperclip,
  Percent,
  Phone,
  PlusCircle,
  ShieldAlert,
  User,
  X,
  XCircle,
} from "lucide-react";
import {
  approveAndApplyInvoiceEditRequest,
  getInvoiceEditRequestDetail,
  rejectInvoiceEditRequest,
} from "@/app/(app)/invoice-edit-requests/actions";
import {
  formatCurrency,
  formatSignedCurrency,
  type InvoiceEditRequestDetail,
  type InvoiceEditRequestStatus,
} from "@/lib/invoice-edit-requests";
import {
  PaymentAttachmentLightbox,
  PaymentAttachmentThumbnails,
  type LightboxPayload,
} from "@/components/PaymentAttachments";

interface InvoiceEditRequestDrawerProps {
  requestBubbleId: string | null;
  onClose: () => void;
  onActionComplete?: () => void;
}

export function RequestStatusBadge({ status }: { status: InvoiceEditRequestStatus }) {
  switch (status) {
    case "approved":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200">
          <CheckCircle2 className="w-3 h-3" />
          Approved
        </span>
      );
    case "rejected":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-red-50 text-red-700 border border-red-200">
          <XCircle className="w-3 h-3" />
          Rejected
        </span>
      );
    case "cancelled":
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-secondary-100 text-secondary-600 border border-secondary-200">
          <X className="w-3 h-3" />
          Cancelled
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-amber-50 text-amber-800 border border-amber-200">
          <Clock className="w-3 h-3" />
          Pending
        </span>
      );
  }
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function InvoiceEditRequestDrawer({
  requestBubbleId,
  onClose,
  onActionComplete,
}: InvoiceEditRequestDrawerProps) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [detail, setDetail] = useState<InvoiceEditRequestDetail | null>(null);
  const [adminRemark, setAdminRemark] = useState("");
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxPayload | null>(null);

  useEffect(() => {
    if (!requestBubbleId) {
      setDetail(null);
      setLoadError(null);
      setAdminRemark("");
      setConfirmApprove(false);
      setActionError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setConfirmApprove(false);
    setActionError(null);
    setAdminRemark("");

    getInvoiceEditRequestDetail(requestBubbleId)
      .then((res) => {
        if (cancelled) return;
        if (!res.success || !res.detail) {
          setLoadError(res.error || "Failed to load edit request details.");
          setDetail(null);
        } else {
          setDetail(res.detail);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [requestBubbleId]);

  useEffect(() => {
    if (!requestBubbleId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (lightbox !== null) {
          setLightbox(null);
        } else if (!submitting) {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestBubbleId, lightbox, submitting, onClose]);

  if (!requestBubbleId) return null;

  const req = detail?.request;
  const items = detail?.items ?? [];
  const preview = detail?.preview;

  const isPending = req?.status === "pending" && !req.applied_at;
  const totalDrifted =
    Boolean(isPending && req && preview && req.invoice_total_before !== null) &&
    Math.abs((preview?.liveTotalAmount ?? 0) - (req?.invoice_total_before ?? 0)) > 0.01;
  const invalidProjectedTotal = Boolean(isPending && preview && preview.projectedTotalAfter <= 0);
  const nothingToApply = Boolean(
    isPending && req && preview && req.addon_items.length === 0 && preview.discountAmount <= 0
  );

  const handleApproveAndApply = async () => {
    if (!req || submitting) return;
    setActionError(null);
    setSubmitting("approve");
    try {
      const res = await approveAndApplyInvoiceEditRequest(req.bubble_id, adminRemark);
      if (!res.success) {
        setActionError(res.error || "Failed to approve edit request.");
        setConfirmApprove(false);
        return;
      }
      onActionComplete?.();
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      setConfirmApprove(false);
    } finally {
      setSubmitting(null);
    }
  };

  const handleReject = async () => {
    if (!req || submitting) return;
    const trimmed = adminRemark.trim();
    if (!trimmed) {
      setActionError("Please enter a rejection reason in Admin Remark before rejecting.");
      return;
    }
    setActionError(null);
    setConfirmApprove(false);
    setSubmitting("reject");
    try {
      const res = await rejectInvoiceEditRequest(req.bubble_id, trimmed);
      if (!res.success) {
        setActionError(res.error || "Failed to reject edit request.");
        return;
      }
      onActionComplete?.();
      onClose();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(null);
    }
  };

  const displayInvoiceNumber =
    req?.live_invoice_number || req?.invoice_number || req?.linked_invoice || "Invoice";

  return (
    <>
      <div
        className="fixed inset-0 z-[70] bg-black/50 backdrop-blur-[2px] flex justify-end"
        onClick={() => {
          if (!submitting) onClose();
        }}
      >
        <div
          className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-secondary-200 flex flex-col animate-in slide-in-from-right duration-200"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="px-6 py-4 border-b border-secondary-200 flex items-start justify-between gap-4 bg-secondary-50/70 shrink-0">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="text-lg font-bold text-secondary-900 truncate">
                  {displayInvoiceNumber}
                </h2>
                {req && <RequestStatusBadge status={req.status} />}
                {req?.invoice_id && (
                  <Link
                    href={`/invoices?id=${req.invoice_id}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium text-primary-700 bg-primary-50 border border-primary-200 hover:bg-primary-100 transition-colors"
                  >
                    Open Invoice
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                )}
              </div>
              <p className="text-xs text-secondary-600 mt-1 truncate">
                {req?.customer_name || "Unknown Customer"}
                <span className="text-secondary-300 mx-1.5">•</span>
                <span className="font-mono text-[11px] text-secondary-400">{requestBubbleId}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={Boolean(submitting)}
              aria-label="Close review drawer"
              className="p-2 rounded-lg text-secondary-500 hover:text-secondary-800 hover:bg-secondary-200/60 transition-colors disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-6">
            {loading ? (
              <div className="py-20 flex flex-col items-center justify-center text-secondary-400 gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-primary-600" />
                <p className="text-sm font-medium">Loading request details...</p>
              </div>
            ) : loadError ? (
              <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-red-700 text-sm flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Unable to load edit request</p>
                  <p className="text-xs mt-1">{loadError}</p>
                </div>
              </div>
            ) : req && preview ? (
              <>
                {/* Requester & Justification */}
                <section className="rounded-xl border border-secondary-200 bg-white overflow-hidden">
                  <div className="px-4 py-2.5 bg-secondary-50 border-b border-secondary-200 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-secondary-700 flex items-center gap-1.5">
                      <User className="w-3.5 h-3.5 text-secondary-500" />
                      Requester & Justification
                    </span>
                    <span className="text-[11px] text-secondary-500 font-mono">
                      Submitted {formatDateTime(req.created_at)}
                    </span>
                  </div>
                  <div className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-secondary-900">
                        {req.requested_by_name || "Unknown Salesperson"}
                      </span>
                      {req.requested_by_role && (
                        <span className="px-2 py-0.5 rounded bg-secondary-100 text-secondary-700 text-[10px] font-bold uppercase tracking-wider">
                          {req.requested_by_role}
                        </span>
                      )}
                      {req.requested_by_phone && (
                        <span className="inline-flex items-center gap-1 text-xs text-secondary-600 font-mono">
                          <Phone className="w-3 h-3 text-secondary-400" />
                          {req.requested_by_phone}
                        </span>
                      )}
                    </div>

                    <div className="p-3 rounded-lg bg-secondary-50 border border-secondary-200/80">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-secondary-500 mb-1">
                        Reason
                      </p>
                      <p className="text-sm text-secondary-800 whitespace-pre-wrap">
                        {req.reason || "—"}
                      </p>
                    </div>

                    {/* Attachments */}
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-secondary-500 mb-2 flex items-center gap-1.5">
                        <Paperclip className="w-3.5 h-3.5" />
                        Attachments ({req.attachment_urls.length})
                      </p>
                      {req.attachment_urls.length === 0 ? (
                        <p className="text-xs text-secondary-400 italic">No supporting attachments provided.</p>
                      ) : (
                        <div className="space-y-2.5">
                          <PaymentAttachmentThumbnails
                            attachments={req.attachment_urls}
                            onPreview={setLightbox}
                            paymentLabel={{
                              title: displayInvoiceNumber,
                              subtitle: req.customer_name || undefined,
                            }}
                          />
                          <div className="flex flex-wrap gap-1.5">
                            {req.attachment_urls.map((url, idx) => {
                              const fileName = (() => {
                                try {
                                  const clean = url.split("?")[0];
                                  return decodeURIComponent(clean.split("/").pop() || `Attachment ${idx + 1}`);
                                } catch {
                                  return `Attachment ${idx + 1}`;
                                }
                              })();
                              return (
                                <a
                                  key={`${url}-${idx}`}
                                  href={url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-secondary-200 bg-secondary-50 hover:bg-secondary-100 text-xs font-medium text-primary-700 transition-colors max-w-full"
                                >
                                  <FileText className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate max-w-[220px]">{fileName}</span>
                                  <ExternalLink className="w-3 h-3 shrink-0 opacity-60" />
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </section>

                {/* Requested Changes */}
                <section className="rounded-xl border border-secondary-200 bg-white overflow-hidden">
                  <div className="px-4 py-2.5 bg-secondary-50 border-b border-secondary-200 flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-secondary-700 flex items-center gap-1.5">
                      <PlusCircle className="w-3.5 h-3.5 text-secondary-500" />
                      Requested Changes
                    </span>
                    <span
                      className={`text-xs font-bold ${
                        req.net_amount_delta < 0
                          ? "text-red-600"
                          : req.net_amount_delta > 0
                            ? "text-emerald-700"
                            : "text-secondary-600"
                      }`}
                    >
                      Submitted Delta: {formatSignedCurrency(req.net_amount_delta)}
                    </span>
                  </div>

                  <div className="p-4 space-y-4">
                    {/* Special Discount */}
                    {preview.discountAmount > 0 || req.special_discount_amount > 0 ? (
                      <div className="p-3.5 rounded-lg border border-red-200 bg-red-50/50 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-red-700">
                            <Percent className="w-3.5 h-3.5" />
                            Special Discount
                          </span>
                          <span className="text-sm font-bold text-red-700">
                            -{formatCurrency(isPending ? preview.discountAmount : req.special_discount_amount)}
                          </span>
                        </div>
                        <p className="text-sm font-medium text-secondary-900">
                          {preview.discountDescription ||
                            req.special_discount_label ||
                            "Special Discount"}
                        </p>
                        {req.special_discount_type === "percent" && (
                          <p className="text-xs text-secondary-600">
                            Requested {req.special_discount_value}% on package price (snapshot{" "}
                            {formatCurrency(req.special_discount_amount)}
                            {isPending &&
                            Math.abs(preview.discountAmount - req.special_discount_amount) > 0.01
                              ? ` → live package ${formatCurrency(preview.livePackageAmount)} = ${formatCurrency(preview.discountAmount)}`
                              : ""}
                            )
                          </p>
                        )}
                      </div>
                    ) : null}

                    {/* Addon Items */}
                    {req.addon_items.length > 0 ? (
                      <div className="border border-secondary-200 rounded-lg overflow-hidden">
                        <div className="px-3 py-2 bg-secondary-50 border-b border-secondary-200 flex items-center justify-between">
                          <span className="text-xs font-bold uppercase tracking-wider text-secondary-700">
                            Addon Items ({req.addon_items.length})
                          </span>
                          <span className="text-xs font-bold text-emerald-700">
                            +{formatCurrency(preview.addonItemsTotal)}
                          </span>
                        </div>
                        <table className="w-full text-xs">
                          <thead className="bg-secondary-50/50 text-secondary-500 border-b border-secondary-200">
                            <tr>
                              <th className="text-left font-semibold px-3 py-2">Description</th>
                              <th className="text-right font-semibold px-3 py-2">Qty</th>
                              <th className="text-right font-semibold px-3 py-2">Unit Price</th>
                              <th className="text-right font-semibold px-3 py-2">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-secondary-100">
                            {req.addon_items.map((item, idx) => (
                              <tr key={idx}>
                                <td className="px-3 py-2 font-medium text-secondary-900">
                                  {item.description}
                                </td>
                                <td className="px-3 py-2 text-right font-mono text-secondary-600">
                                  {item.qty}
                                </td>
                                <td className="px-3 py-2 text-right font-mono text-secondary-600">
                                  {formatCurrency(item.unit_price)}
                                </td>
                                <td className="px-3 py-2 text-right font-mono font-semibold text-secondary-900">
                                  {formatCurrency(item.total_price)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}

                    {preview.discountAmount <= 0 &&
                      req.special_discount_amount <= 0 &&
                      req.addon_items.length === 0 && (
                        <p className="text-xs text-secondary-400 italic">
                          No addon items or discount found on this request.
                        </p>
                      )}
                  </div>
                </section>

                {/* Live Impact & Existing Line Items */}
                <section className="rounded-xl border border-secondary-200 bg-white overflow-hidden">
                  <div className="px-4 py-2.5 bg-secondary-50 border-b border-secondary-200 flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-secondary-700 flex items-center gap-1.5">
                      <Package className="w-3.5 h-3.5 text-secondary-500" />
                      Financial Impact & Invoice Items
                    </span>
                    {preview.hasActiveSst && (
                      <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold uppercase">
                        6% SST Auto-Recalc
                      </span>
                    )}
                  </div>

                  <div className="p-4 space-y-4">
                    {totalDrifted && (
                      <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-semibold">
                            Invoice total changed since this request was submitted
                          </p>
                          <p className="mt-0.5 text-amber-800">
                            Submitted against {formatCurrency(req.invoice_total_before)}, current live
                            invoice total is {formatCurrency(preview.liveTotalAmount)}. Approving will
                            apply on top of the current live invoice.
                          </p>
                        </div>
                      </div>
                    )}

                    {invalidProjectedTotal && (
                      <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                        <ShieldAlert className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-semibold">Resulting invoice total cannot be ≤ RM 0.00</p>
                          <p className="mt-0.5">
                            Projected total is {formatCurrency(preview.projectedTotalAfter)}. This request
                            cannot be approved.
                          </p>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <div className="p-3 rounded-lg bg-secondary-50 border border-secondary-200">
                        <p className="text-[11px] text-secondary-500 font-medium">
                          {isPending ? "Live Total Before" : "Total Before"}
                        </p>
                        <p className="text-sm font-bold text-secondary-900 mt-0.5 font-mono">
                          {formatCurrency(
                            isPending ? preview.liveTotalAmount : req.invoice_total_before
                          )}
                        </p>
                      </div>

                      <div className="p-3 rounded-lg bg-secondary-50 border border-secondary-200">
                        <p className="text-[11px] text-secondary-500 font-medium">
                          {isPending ? "Projected Total After" : req.status === "approved" ? "Applied Total After" : "Estimated Total After"}
                        </p>
                        <p className="text-sm font-bold text-primary-700 mt-0.5 font-mono">
                          {formatCurrency(
                            isPending
                              ? preview.projectedTotalAfter
                              : req.applied_invoice_total_after ?? req.estimated_total_after
                          )}
                        </p>
                      </div>

                      <div className="p-3 rounded-lg bg-secondary-50 border border-secondary-200">
                        <p className="text-[11px] text-secondary-500 font-medium">
                          Paid / Projected Balance
                        </p>
                        <p className="text-xs font-semibold text-secondary-800 mt-0.5 font-mono">
                          Paid {formatCurrency(preview.livePaidAmount)}
                        </p>
                        <p className="text-xs text-secondary-500 font-mono">
                          Bal{" "}
                          {formatCurrency(
                            isPending ? preview.projectedBalanceDue : preview.liveBalanceDue
                          )}{" "}
                          ({isPending ? preview.projectedPercentPaid.toFixed(1) : (req.live_percent_of_total_amount ?? 0).toFixed(1)}%)
                        </p>
                      </div>
                    </div>

                    {preview.hasActiveSst && isPending && (
                      <div className="text-xs text-blue-800 bg-blue-50/70 border border-blue-200 rounded-lg px-3 py-2 flex items-center justify-between">
                        <span>Active 6% SST line will update automatically:</span>
                        <span className="font-mono font-semibold">
                          {formatCurrency(preview.currentSstAmount)} →{" "}
                          {formatCurrency(preview.projectedSstAmount)}
                        </span>
                      </div>
                    )}

                    {/* Current Line Items on Target Invoice */}
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-secondary-500 mb-2">
                        Current Invoice Line Items ({items.length})
                      </p>
                      {items.length === 0 ? (
                        <p className="text-xs text-secondary-400 italic">No line items found on invoice.</p>
                      ) : (
                        <div className="border border-secondary-200 rounded-lg overflow-hidden max-h-56 overflow-y-auto">
                          <table className="w-full text-xs">
                            <thead className="bg-secondary-50 text-secondary-500 border-b border-secondary-200 sticky top-0">
                              <tr>
                                <th className="text-left font-semibold px-3 py-1.5">Item</th>
                                <th className="text-left font-semibold px-3 py-1.5">Type</th>
                                <th className="text-right font-semibold px-3 py-1.5">Amount</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-secondary-100">
                              {items.map((item) => {
                                const wasAppliedByThis = req.applied_item_bubble_ids.includes(
                                  item.bubble_id
                                );
                                return (
                                  <tr
                                    key={item.bubble_id}
                                    className={wasAppliedByThis ? "bg-emerald-50/60" : undefined}
                                  >
                                    <td className="px-3 py-1.5 text-secondary-800">
                                      <span className="font-medium">
                                        {item.description || "Untitled item"}
                                      </span>
                                      {wasAppliedByThis && (
                                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                          Applied
                                        </span>
                                      )}
                                    </td>
                                    <td className="px-3 py-1.5 text-secondary-500 font-mono text-[11px]">
                                      {item.inv_item_type || (item.is_a_package ? "package" : "—")}
                                    </td>
                                    <td
                                      className={`px-3 py-1.5 text-right font-mono font-semibold ${
                                        (item.amount ?? 0) < 0 ? "text-red-600" : "text-secondary-900"
                                      }`}
                                    >
                                      {formatCurrency(item.amount)}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                </section>

                {/* Review / Cancellation Info for non-pending requests */}
                {!isPending && (
                  <section className="rounded-xl border border-secondary-200 bg-secondary-50/70 p-4 space-y-2 text-xs">
                    <p className="font-bold uppercase tracking-wider text-secondary-600">
                      {req.status === "cancelled" ? "Cancellation Details" : "Admin Review Details"}
                    </p>
                    {req.status === "cancelled" ? (
                      <div className="text-secondary-700 space-y-1">
                        <p>
                          Cancelled by{" "}
                          <span className="font-semibold">
                            {req.cancelled_by_name || req.cancelled_by_user_id || "Salesperson"}
                          </span>{" "}
                          on {formatDateTime(req.cancelled_at)}
                        </p>
                      </div>
                    ) : (
                      <div className="text-secondary-700 space-y-1.5">
                        <p>
                          Reviewed by{" "}
                          <span className="font-semibold">
                            {req.reviewed_by_name || req.reviewed_by_user_id || "Admin"}
                          </span>{" "}
                          on {formatDateTime(req.reviewed_at)}
                        </p>
                        {req.admin_remark && (
                          <div className="p-2.5 rounded-lg bg-white border border-secondary-200 text-secondary-800">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block mb-0.5">
                              Admin Remark
                            </span>
                            {req.admin_remark}
                          </div>
                        )}
                        {req.status === "approved" && (
                          <p className="text-emerald-700 font-medium">
                            Applied at {formatDateTime(req.applied_at)} • Final Total:{" "}
                            <span className="font-mono font-bold">
                              {formatCurrency(req.applied_invoice_total_after)}
                            </span>{" "}
                            ({req.applied_item_bubble_ids.length} item
                            {req.applied_item_bubble_ids.length === 1 ? "" : "s"} added)
                          </p>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {/* Decision Panel for pending requests */}
                {isPending && (
                  <section className="rounded-xl border border-secondary-200 bg-secondary-50/60 p-4 space-y-3">
                    <div>
                      <label
                        htmlFor="ier-admin-remark"
                        className="block text-xs font-bold uppercase tracking-wider text-secondary-700 mb-1.5"
                      >
                        Admin Remark{" "}
                        <span className="font-normal normal-case text-secondary-500">
                          (optional when approving, required when rejecting)
                        </span>
                      </label>
                      <textarea
                        id="ier-admin-remark"
                        rows={3}
                        value={adminRemark}
                        onChange={(e) => {
                          setAdminRemark(e.target.value);
                          if (actionError) setActionError(null);
                        }}
                        disabled={Boolean(submitting)}
                        placeholder="Add approval note or rejection reason..."
                        className="w-full rounded-lg border border-secondary-300 bg-white px-3 py-2 text-sm text-secondary-900 placeholder:text-secondary-400 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:opacity-60"
                      />
                    </div>

                    {actionError && (
                      <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs font-medium flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{actionError}</span>
                      </div>
                    )}

                    {confirmApprove ? (
                      <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-300 space-y-3">
                        <p className="text-xs font-semibold text-emerald-900">
                          Confirm Approve & Apply: Insert{" "}
                          {req.addon_items.length + (preview.discountAmount > 0 ? 1 : 0)} line item(s)
                          into <span className="font-mono">{displayInvoiceNumber}</span> and update
                          invoice total to{" "}
                          <span className="font-mono font-bold">
                            {formatCurrency(preview.projectedTotalAfter)}
                          </span>
                          ?
                        </p>
                        <div className="flex items-center gap-2 justify-end">
                          <button
                            type="button"
                            onClick={() => setConfirmApprove(false)}
                            disabled={Boolean(submitting)}
                            className="px-3 py-1.5 rounded-lg border border-secondary-300 bg-white text-xs font-semibold text-secondary-700 hover:bg-secondary-50 disabled:opacity-50"
                          >
                            Back
                          </button>
                          <button
                            type="button"
                            onClick={handleApproveAndApply}
                            disabled={Boolean(submitting)}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm disabled:opacity-60 transition-colors"
                          >
                            {submitting === "approve" ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            Confirm & Apply Now
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={handleReject}
                          disabled={Boolean(submitting)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-700 text-xs font-bold disabled:opacity-60 transition-colors"
                        >
                          {submitting === "reject" ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          Reject Request
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setActionError(null);
                            setConfirmApprove(true);
                          }}
                          disabled={
                            Boolean(submitting) || invalidProjectedTotal || nothingToApply
                          }
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm disabled:opacity-50 transition-colors"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve & Apply
                        </button>
                      </div>
                    )}
                  </section>
                )}
              </>
            ) : null}
          </div>
        </div>
      </div>

      <PaymentAttachmentLightbox payload={lightbox} onClose={() => setLightbox(null)} />
    </>
  );
}
