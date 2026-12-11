"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  FilePenLine,
  Loader2,
  Percent,
  Phone,
  PlusCircle,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { getInvoiceEditRequests } from "./actions";
import {
  formatCurrency,
  formatSignedCurrency,
  type InvoiceEditRequestCounts,
  type InvoiceEditRequestRow,
  type InvoiceEditRequestStatus,
} from "@/lib/invoice-edit-requests";
import InvoiceEditRequestDrawer, {
  RequestStatusBadge,
} from "@/components/InvoiceEditRequestDrawer";
import {
  PaymentAttachmentLightbox,
  PaymentAttachmentThumbnails,
  type LightboxPayload,
} from "@/components/PaymentAttachments";

type StatusTab = InvoiceEditRequestStatus | "all";

const STATUS_TABS: Array<{ key: StatusTab; label: string }> = [
  { key: "pending", label: "Pending" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Rejected" },
  { key: "cancelled", label: "Cancelled" },
  { key: "all", label: "All" },
];

interface InvoiceEditRequestsClientProps {
  initialRows: InvoiceEditRequestRow[];
  initialCounts: InvoiceEditRequestCounts;
  initialTotal: number;
  initialPageSize: number;
  initialError?: string;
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

export default function InvoiceEditRequestsClient({
  initialRows,
  initialCounts,
  initialTotal,
  initialPageSize,
  initialError,
}: InvoiceEditRequestsClientProps) {
  const router = useRouter();
  const [statusTab, setStatusTab] = useState<StatusTab>("pending");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [rows, setRows] = useState<InvoiceEditRequestRow[]>(initialRows);
  const [counts, setCounts] = useState<InvoiceEditRequestCounts>(initialCounts);
  const [total, setTotal] = useState(initialTotal);
  const [page, setPage] = useState(1);
  const pageSize = initialPageSize || 30;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<LightboxPayload | null>(null);

  const loadRequests = useCallback(
    async (targetStatus: StatusTab, targetSearch: string, targetPage: number) => {
      setLoading(true);
      setError(null);
      try {
        const res = await getInvoiceEditRequests({
          status: targetStatus,
          search: targetSearch,
          page: targetPage,
          pageSize,
        });
        if (!res.success) {
          setError(res.error || "Failed to load edit requests.");
          setRows([]);
        } else {
          setRows(res.rows);
          setCounts(res.counts);
          setTotal(res.total);
          setPage(res.page);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [pageSize]
  );

  // Skip initial fetch since SSR provided initial pending data
  const [hasInteracted, setHasInteracted] = useState(false);
  useEffect(() => {
    if (!hasInteracted) return;
    loadRequests(statusTab, appliedSearch, page);
  }, [hasInteracted, statusTab, appliedSearch, page, loadRequests]);

  const handleTabChange = (nextTab: StatusTab) => {
    setHasInteracted(true);
    setStatusTab(nextTab);
    setPage(1);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setHasInteracted(true);
    setAppliedSearch(searchInput.trim());
    setPage(1);
  };

  const handleClearSearch = () => {
    setSearchInput("");
    if (appliedSearch) {
      setHasInteracted(true);
      setAppliedSearch("");
      setPage(1);
    }
  };

  const handleRefresh = () => {
    setHasInteracted(true);
    loadRequests(statusTab, appliedSearch, page);
    router.refresh();
  };

  const handleDrawerActionComplete = () => {
    setHasInteracted(true);
    loadRequests(statusTab, appliedSearch, page);
    router.refresh();
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-3xl font-bold text-secondary-900">Invoice Edit Requests</h1>
            {counts.pending > 0 && (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                {counts.pending} Pending
              </span>
            )}
          </div>
          <p className="text-secondary-600 text-sm">
            Review and apply salesperson special discounts and addon item requests on paid or locked invoices.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={loading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-secondary-200 bg-white hover:bg-secondary-50 text-sm font-medium text-secondary-700 shadow-sm disabled:opacity-60 transition-colors self-start md:self-auto"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Main Card */}
      <div className="card overflow-hidden">
        {/* Status Tabs + Search */}
        <div className="border-b border-secondary-200 px-6 pt-3 pb-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0">
            {STATUS_TABS.map((t) => {
              const active = statusTab === t.key;
              const cnt = counts[t.key];
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => handleTabChange(t.key)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? "bg-primary-50 text-primary-700 border border-primary-200"
                      : "text-secondary-600 hover:text-secondary-900 hover:bg-secondary-50 border border-transparent"
                  }`}
                >
                  <span>{t.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                      active
                        ? "bg-primary-600 text-white"
                        : t.key === "pending" && cnt > 0
                          ? "bg-amber-100 text-amber-800"
                          : "bg-secondary-100 text-secondary-600"
                    }`}
                  >
                    {cnt}
                  </span>
                </button>
              );
            })}
          </div>

          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 w-full lg:w-auto">
            <div className="relative flex-1 lg:w-80">
              <Search className="w-4 h-4 text-secondary-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search invoice #, customer, requester, reason..."
                className="w-full pl-9 pr-8 py-2 text-sm rounded-lg border border-secondary-200 bg-white focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-secondary-400 hover:text-secondary-700"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-primary-600 hover:bg-primary-700 text-white text-sm font-semibold transition-colors shrink-0"
            >
              Search
            </button>
          </form>
        </div>

        {/* Error banner */}
        {error && (
          <div className="m-6 p-4 rounded-xl border border-red-200 bg-red-50 text-red-700 text-sm flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Error loading requests</p>
              <p className="text-xs mt-0.5">{error}</p>
            </div>
          </div>
        )}

        {/* Table */}
        <div className="overflow-x-auto">
          {loading && rows.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center text-secondary-400 gap-2">
              <Loader2 className="w-7 h-7 animate-spin text-primary-600" />
              <p className="text-sm font-medium">Loading edit requests...</p>
            </div>
          ) : rows.length === 0 ? (
            <div className="py-20 text-center px-4">
              <FilePenLine className="w-10 h-10 text-secondary-300 mx-auto mb-3" />
              <p className="text-base font-semibold text-secondary-700">
                No {statusTab === "all" ? "" : statusTab} invoice edit requests found
              </p>
              <p className="text-sm text-secondary-500 mt-1">
                {appliedSearch
                  ? "Try clearing your search query or switching status tabs."
                  : "Requests submitted from Solar Calculator v2 will appear here."}
              </p>
            </div>
          ) : (
            <table className="w-full text-sm text-left">
              <thead className="bg-secondary-50 border-b border-secondary-200 text-xs font-bold uppercase tracking-wider text-secondary-500">
                <tr>
                  <th className="px-4 py-3">Invoice / Customer</th>
                  <th className="px-4 py-3">Requested By</th>
                  <th className="px-4 py-3">Requested Changes</th>
                  <th className="px-4 py-3 text-right">Financial Impact</th>
                  <th className="px-4 py-3">Reason & Attachments</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-secondary-100">
                {rows.map((row) => {
                  const invNo =
                    row.live_invoice_number || row.invoice_number || row.linked_invoice;
                  const drifted =
                    row.status === "pending" &&
                    row.live_total_amount !== null &&
                    row.invoice_total_before !== null &&
                    Math.abs(row.live_total_amount - row.invoice_total_before) > 0.01;
                  const totalAfter =
                    row.status === "approved" && row.applied_invoice_total_after !== null
                      ? row.applied_invoice_total_after
                      : row.estimated_total_after;

                  return (
                    <tr
                      key={row.bubble_id}
                      className="hover:bg-secondary-50/70 transition-colors align-top"
                    >
                      {/* Invoice / Customer */}
                      <td className="px-4 py-3.5 min-w-[175px]">
                        <div className="flex items-center gap-1.5">
                          {row.invoice_id ? (
                            <Link
                              href={`/invoices?id=${row.invoice_id}`}
                              className="font-bold text-primary-700 hover:text-primary-800 hover:underline inline-flex items-center gap-1"
                            >
                              {invNo}
                              <ExternalLink className="w-3 h-3 opacity-60" />
                            </Link>
                          ) : (
                            <span className="font-bold text-secondary-900">{invNo}</span>
                          )}
                        </div>
                        <p className="text-xs font-medium text-secondary-700 mt-0.5">
                          {row.customer_name || "—"}
                        </p>
                        <p className="text-[11px] font-mono text-secondary-400 mt-1">
                          {formatDateTime(row.created_at)}
                        </p>
                      </td>

                      {/* Requested By */}
                      <td className="px-4 py-3.5 min-w-[155px]">
                        <p className="font-semibold text-secondary-900">
                          {row.requested_by_name || "Unknown"}
                        </p>
                        {row.requested_by_phone && (
                          <p className="text-xs text-secondary-500 font-mono flex items-center gap-1 mt-0.5">
                            <Phone className="w-3 h-3 text-secondary-400" />
                            {row.requested_by_phone}
                          </p>
                        )}
                        {row.requested_by_role && (
                          <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-secondary-100 text-secondary-600 text-[10px] font-bold uppercase tracking-wider">
                            {row.requested_by_role}
                          </span>
                        )}
                      </td>

                      {/* Requested Changes */}
                      <td className="px-4 py-3.5 min-w-[230px] max-w-[300px] space-y-1.5">
                        {row.special_discount_amount > 0 && (
                          <div className="p-2 rounded-lg bg-red-50/70 border border-red-200/80 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1 font-bold text-red-700">
                                <Percent className="w-3 h-3" />
                                {row.special_discount_label || "Special Discount"}
                              </span>
                              <span className="font-mono font-bold text-red-700 shrink-0">
                                -{formatCurrency(row.special_discount_amount)}
                              </span>
                            </div>
                            {row.special_discount_type && (
                              <p className="text-[11px] text-red-600/90 mt-0.5">
                                {row.special_discount_type === "percent"
                                  ? `${row.special_discount_value ?? 0}% of package`
                                  : `Fixed ${formatCurrency(row.special_discount_value ?? row.special_discount_amount)}`}
                              </p>
                            )}
                          </div>
                        )}

                        {row.addon_items.length > 0 && (
                          <div className="p-2 rounded-lg bg-emerald-50/60 border border-emerald-200/80 text-xs space-y-1">
                            <div className="flex items-center justify-between text-[11px] font-bold text-emerald-800">
                              <span className="inline-flex items-center gap-1">
                                <PlusCircle className="w-3 h-3" />
                                Addon Items ({row.addon_items.length})
                              </span>
                              <span className="font-mono">
                                +{formatCurrency(row.addon_items_total)}
                              </span>
                            </div>
                            <ul className="space-y-0.5 text-[11px] text-secondary-700">
                              {row.addon_items.slice(0, 3).map((item, i) => (
                                <li key={i} className="flex items-baseline justify-between gap-2">
                                  <span className="truncate">
                                    {item.description} ({item.qty}×)
                                  </span>
                                  <span className="font-mono text-secondary-600 shrink-0">
                                    {formatCurrency(item.total_price)}
                                  </span>
                                </li>
                              ))}
                              {row.addon_items.length > 3 && (
                                <li className="text-secondary-500 italic">
                                  +{row.addon_items.length - 3} more item(s)
                                </li>
                              )}
                            </ul>
                          </div>
                        )}
                      </td>

                      {/* Financial Impact */}
                      <td className="px-4 py-3.5 text-right min-w-[165px] font-mono">
                        <p
                          className={`text-sm font-bold ${
                            row.net_amount_delta < 0
                              ? "text-red-600"
                              : row.net_amount_delta > 0
                                ? "text-emerald-700"
                                : "text-secondary-700"
                          }`}
                        >
                          {formatSignedCurrency(row.net_amount_delta)}
                        </p>
                        <p className="text-[11px] text-secondary-500 mt-1">
                          Before: {formatCurrency(row.invoice_total_before)}
                        </p>
                        <p className="text-xs font-semibold text-secondary-900">
                          {row.status === "approved" ? "Applied:" : "Est. After:"}{" "}
                          {formatCurrency(totalAfter)}
                        </p>
                        {drifted && (
                          <span
                            title={`Live total is now ${formatCurrency(row.live_total_amount)}`}
                            className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-sans text-[10px] font-semibold"
                          >
                            <AlertTriangle className="w-3 h-3" />
                            Live: {formatCurrency(row.live_total_amount)}
                          </span>
                        )}
                      </td>

                      {/* Reason & Attachments */}
                      <td className="px-4 py-3.5 min-w-[200px] max-w-[260px] space-y-2">
                        <p className="text-xs text-secondary-800 line-clamp-3 whitespace-pre-wrap">
                          {row.reason || "—"}
                        </p>
                        {row.attachment_urls.length > 0 && (
                          <PaymentAttachmentThumbnails
                            attachments={row.attachment_urls}
                            onPreview={setLightbox}
                            paymentLabel={{
                              title: invNo,
                              subtitle: row.customer_name || undefined,
                            }}
                          />
                        )}
                      </td>

                      {/* Status */}
                      <td className="px-4 py-3.5 min-w-[140px]">
                        <RequestStatusBadge status={row.status} />
                        {row.status === "approved" || row.status === "rejected" ? (
                          <div className="mt-1.5 text-[11px] text-secondary-500 space-y-0.5">
                            <p className="font-medium text-secondary-700">
                              By {row.reviewed_by_name || "Admin"}
                            </p>
                            {row.reviewed_at && <p>{formatDateTime(row.reviewed_at)}</p>}
                            {row.admin_remark && (
                              <p className="text-secondary-600 italic line-clamp-2">
                                &ldquo;{row.admin_remark}&rdquo;
                              </p>
                            )}
                          </div>
                        ) : row.status === "cancelled" ? (
                          <div className="mt-1.5 text-[11px] text-secondary-500">
                            <p>By {row.cancelled_by_name || "Salesperson"}</p>
                            {row.cancelled_at && <p>{formatDateTime(row.cancelled_at)}</p>}
                          </div>
                        ) : null}
                      </td>

                      {/* Action */}
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setActiveRequestId(row.bubble_id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                            row.status === "pending"
                              ? "bg-primary-600 hover:bg-primary-700 text-white shadow-sm"
                              : "border border-secondary-200 bg-white hover:bg-secondary-50 text-secondary-700"
                          }`}
                        >
                          <Eye className="w-3.5 h-3.5" />
                          {row.status === "pending" ? "Review" : "View"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination */}
        {total > 0 && (
          <div className="px-6 py-3.5 border-t border-secondary-200 bg-secondary-50/50 flex flex-wrap items-center justify-between gap-3 text-xs text-secondary-600">
            <span>
              Showing{" "}
              <span className="font-semibold text-secondary-900">
                {(page - 1) * pageSize + 1}
              </span>{" "}
              –{" "}
              <span className="font-semibold text-secondary-900">
                {Math.min(page * pageSize, total)}
              </span>{" "}
              of <span className="font-semibold text-secondary-900">{total}</span> request
              {total === 1 ? "" : "s"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => {
                  setHasInteracted(true);
                  setPage((p) => Math.max(1, p - 1));
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-secondary-200 bg-white hover:bg-secondary-50 disabled:opacity-50 font-medium"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <span className="font-mono font-semibold text-secondary-800">
                Page {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages || loading}
                onClick={() => {
                  setHasInteracted(true);
                  setPage((p) => Math.min(totalPages, p + 1));
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-secondary-200 bg-white hover:bg-secondary-50 disabled:opacity-50 font-medium"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Review Drawer */}
      <InvoiceEditRequestDrawer
        requestBubbleId={activeRequestId}
        onClose={() => setActiveRequestId(null)}
        onActionComplete={handleDrawerActionComplete}
      />

      {/* Attachment Lightbox from table thumbnails */}
      <PaymentAttachmentLightbox payload={lightbox} onClose={() => setLightbox(null)} />
    </div>
  );
}
