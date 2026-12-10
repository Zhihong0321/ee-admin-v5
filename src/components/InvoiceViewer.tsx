"use client";

import { useEffect, useRef, useState } from "react";
import { INVOICE_TEMPLATE_HTML } from "@/lib/invoice-template";
import { X, Printer, Download, Loader2, FileText, CreditCard, MapPin, Phone, Mail, Info, RefreshCw, Check, Copy } from "lucide-react";
import { generateInvoicePdf, recalculateInvoicePaymentPercent, getInvoiceDetails } from "@/app/(app)/invoices/actions";
import { getInvoiceIdDisplay, getInvoiceNumberDisplay } from "@/lib/invoice-display";
import IntroducerBadge from "@/components/IntroducerBadge";
import { PaymentAttachmentThumbnails, PaymentAttachmentLightbox, type LightboxPayload } from "@/components/PaymentAttachments";

type Tab = "preview" | "details";

interface InvoiceViewerProps {
  invoiceData: any;
  onClose: () => void;
  version?: "v1" | "v2";
  initialTab?: Tab;
}

export default function InvoiceViewer({
  invoiceData: initialInvoiceData,
  onClose,
  version = "v2",
  initialTab = "preview",
}: InvoiceViewerProps) {
  const [invoiceData, setInvoiceData] = useState(initialInvoiceData);
  const [calculatingPercent, setCalculatingPercent] = useState(false);
  const [recalculateSuccess, setRecalculateSuccess] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [attachmentLightbox, setAttachmentLightbox] = useState<LightboxPayload | null>(null);

  const copyText = (field: string, val?: string | null) => {
    if (!val) return;
    navigator.clipboard?.writeText(val).then(() => {
      setCopiedField(field);
      setTimeout(() => setCopiedField((cur) => (cur === field ? null : cur)), 1500);
    }).catch(() => {});
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (attachmentLightbox !== null) {
        setAttachmentLightbox(null);
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [attachmentLightbox, onClose]);

  useEffect(() => {
    setInvoiceData(initialInvoiceData);
  }, [initialInvoiceData]);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const handleRecalculatePercent = async () => {
    if (!invoiceData?.id) return;
    setCalculatingPercent(true);
    try {
      const result = await recalculateInvoicePaymentPercent(invoiceData.id);
      if (result.success) {
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) {
          setInvoiceData(refreshed);
        }
        setRecalculateSuccess(true);
        setTimeout(() => setRecalculateSuccess(false), 2500);
      } else {
        alert(result.error || "Failed to recalculate payment percentage");
      }
    } catch (error) {
      console.error("Error recalculating payment percentage:", error);
      alert("An error occurred while recalculating payment percentage");
    } finally {
      setCalculatingPercent(false);
    }
  };
  const [downloading, setDownloading] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>(initialTab);
  const invoiceIdDisplay = getInvoiceIdDisplay(invoiceData);
  const invoiceNumberDisplay = getInvoiceNumberDisplay(invoiceData);
  const showSecondaryInvoiceNumber = Boolean(invoiceNumberDisplay && invoiceNumberDisplay !== invoiceIdDisplay);

  useEffect(() => {
    if (iframeRef.current && invoiceData && activeTab === "preview") {
      const doc = iframeRef.current.contentDocument || iframeRef.current.contentWindow?.document;
      if (doc) {
        doc.open();
        const dataScript = `<script>window.invoiceData = ${JSON.stringify(invoiceData)};</script>`;
        const htmlWithData = INVOICE_TEMPLATE_HTML.replace('</head>', `${dataScript}</head>`);
        doc.write(htmlWithData);
        doc.close();
      }
    }
  }, [invoiceData, activeTab]);

  const handlePrint = () => {
    if (iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.print();
    }
  };

  const handleDownloadPdf = async () => {
    if (!invoiceData.id) return;
    setDownloading(true);
    try {
      const result = await generateInvoicePdf(invoiceData.id, version);
      if (result?.downloadUrl) {
        window.open(result.downloadUrl, "_blank");
      }
    } catch (error) {
      console.error("Failed to download PDF:", error);
      alert("Failed to generate PDF. Please try again.");
    } finally {
      setDownloading(false);
    }
  };

  const calculatedTotal = invoiceData?.items?.reduce((sum: number, item: any) => {
    return sum + (parseFloat(item.amount?.toString() || "0") || 0);
  }, 0) || 0;
  const totalAmountNum = parseFloat(invoiceData?.total_amount || invoiceData?.amount || calculatedTotal || "0") || 0;
  const totalPaidNum = parseFloat(invoiceData?.total_payments || "0") || 0;
  const balanceDueNum = Math.max(0, totalAmountNum - totalPaidNum);
  const paidPercentNum = Math.min(100, Math.max(0, parseFloat(invoiceData?.percent_of_total_amount || "0") || 0));

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-2 md:p-3">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-[1440px] h-[96vh] max-h-[96vh] flex flex-col overflow-hidden border border-secondary-200">
        {/* Unified Compact Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-secondary-200 bg-white shrink-0">
          {/* Left: Identity + Status */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 bg-primary-50 rounded-md text-primary-600 shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h2 className="text-base font-black tracking-tight text-secondary-900 truncate">{invoiceIdDisplay}</h2>
              <button
                type="button"
                onClick={() => copyText("id", invoiceIdDisplay)}
                title="Copy Invoice ID"
                className="p-1 rounded text-secondary-400 hover:text-secondary-700 hover:bg-secondary-100 transition-colors"
              >
                {copiedField === "id" ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
              {showSecondaryInvoiceNumber && (
                <span className="text-xs text-secondary-500 font-mono bg-secondary-100 px-1.5 py-0.5 rounded">
                  #{invoiceNumberDisplay}
                </span>
              )}
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                invoiceData?.paid
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : "bg-amber-50 text-amber-700 border-amber-200"
              }`}>
                {invoiceData?.paid ? "Paid" : "Pending"}
              </span>
              <span className="text-xs font-mono font-bold text-secondary-700">
                {paidPercentNum.toFixed(1)}%
              </span>
            </div>
          </div>

          {/* Center: Segmented Tab Switcher */}
          <div className="inline-flex items-center bg-secondary-100/90 p-0.5 rounded-lg border border-secondary-200/70">
            <button
              type="button"
              onClick={() => setActiveTab("details")}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "details"
                  ? "bg-white text-primary-700 shadow-sm"
                  : "text-secondary-600 hover:text-secondary-900"
              }`}
            >
              <Info className="w-3.5 h-3.5" />
              Workspace
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("preview")}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap ${
                activeTab === "preview"
                  ? "bg-white text-primary-700 shadow-sm"
                  : "text-secondary-600 hover:text-secondary-900"
              }`}
            >
              Preview
            </button>
          </div>

          {/* Right: Compact Action Buttons */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleRecalculatePercent}
              disabled={calculatingPercent}
              className={`h-8 px-2.5 text-xs font-medium rounded-md border flex items-center gap-1.5 transition-colors ${
                recalculateSuccess
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                  : "border-secondary-200 text-secondary-700 hover:text-secondary-900 hover:bg-secondary-50"
              }`}
              title="Recalculate % paid based on linked payments"
            >
              {calculatingPercent ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-primary-600" />
              ) : recalculateSuccess ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5 text-primary-600" />
              )}
              <span className="hidden sm:inline">{recalculateSuccess ? "Updated!" : "Recalc %"}</span>
            </button>
            {(activeTab === "preview" || invoiceData?.id) && (
              <button
                type="button"
                onClick={() => {
                  if (activeTab === "preview") {
                    handlePrint();
                  } else if (invoiceData?.id) {
                    window.open(`/invoices/${invoiceData.id}/print?v=${version}`, "_blank");
                  }
                }}
                className="h-8 px-2.5 text-xs font-medium rounded-md border border-secondary-200 text-secondary-700 hover:text-secondary-900 hover:bg-secondary-50 flex items-center gap-1.5 transition-colors"
                title="Print Invoice"
              >
                <Printer className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Print</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={downloading}
              className="h-8 px-3 text-xs font-semibold rounded-md bg-secondary-900 hover:bg-black text-white flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Close (Esc)"
              className="h-8 w-8 flex items-center justify-center rounded-md hover:bg-secondary-100 text-secondary-500 hover:text-secondary-900 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Content */}
        {activeTab === "preview" ? (
          <div className="flex-1 min-h-0 bg-secondary-100/80 p-3 overflow-auto flex justify-center">
            <iframe
              ref={iframeRef}
              className="w-full max-w-[820px] bg-white shadow-md min-h-[1100px] border border-secondary-200 rounded-sm"
              title="Invoice Preview"
            />
          </div>
        ) : (
          /* Workspace (details) Tab — 2-Pane Desktop Split */
          <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)]">
            {/* Left Context Rail */}
            <aside className="bg-secondary-50/70 border-b lg:border-b-0 lg:border-r border-secondary-200 p-3.5 space-y-3 lg:overflow-y-auto">
              {/* A. Financial KPI Strip */}
              <div className="bg-white rounded-lg border border-secondary-200 p-3 space-y-2.5">
                <div className="flex items-center justify-between pb-2 border-b border-secondary-100">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400">Invoice Total</span>
                  <span className="text-sm font-black font-mono text-secondary-900">
                    MYR {totalAmountNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block mb-0.5">Paid</span>
                    <span className="text-sm font-bold font-mono text-green-600 truncate block" title={`MYR ${totalPaidNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}`}>
                      MYR {totalPaidNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="min-w-0 text-right">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block mb-0.5">Unpaid</span>
                    {balanceDueNum > 0.01 ? (
                      <span
                        className="inline-flex items-center rounded-md bg-red-600 px-2 py-0.5 text-xs font-bold font-mono text-white shadow-sm"
                        title={`MYR ${balanceDueNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                      >
                        MYR {balanceDueNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    ) : (
                      <span className="text-xs font-bold font-mono text-green-600">
                        MYR 0.00
                      </span>
                    )}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="h-1.5 w-full rounded-full bg-secondary-100 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        paidPercentNum >= 99.9 || invoiceData?.paid ? "bg-emerald-500" : "bg-primary-500"
                      }`}
                      style={{ width: `${paidPercentNum}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-secondary-500">
                    <span className="font-mono font-medium">{paidPercentNum.toFixed(1)}% paid (MYR)</span>
                    <button
                      type="button"
                      onClick={handleRecalculatePercent}
                      disabled={calculatingPercent}
                      title="Recalculate % paid from linked payments"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-secondary-500 hover:text-primary-600 transition-colors"
                    >
                      {recalculateSuccess ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <RefreshCw className={`w-3 h-3 ${calculatingPercent ? "animate-spin text-primary-600" : ""}`} />
                      )}
                      <span>{recalculateSuccess ? "Synced" : "Sync %"}</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* B. Customer Details Card */}
              <div className="bg-white rounded-lg border border-secondary-200 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400">Customer</span>
                  {invoiceData?.customer_data?.ic_number && (
                    <span className="text-[11px] font-mono text-secondary-500">{invoiceData.customer_data.ic_number}</span>
                  )}
                </div>
                {invoiceData?.customer_data ? (
                  <>
                    <p className="text-sm font-bold text-secondary-900 leading-snug">
                      {invoiceData.customer_data.name || 'N/A'}
                    </p>
                    <div className="space-y-1.5 pt-1.5 border-t border-secondary-100 text-xs text-secondary-700">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Phone className="w-3.5 h-3.5 text-secondary-400 shrink-0" />
                          <span className="truncate font-mono">{invoiceData.customer_data.phone || 'N/A'}</span>
                        </div>
                        {invoiceData.customer_data.phone && (
                          <button
                            type="button"
                            onClick={() => copyText("phone", invoiceData.customer_data.phone)}
                            className="p-0.5 text-secondary-400 hover:text-secondary-700 shrink-0"
                            title="Copy phone"
                          >
                            {copiedField === "phone" ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          </button>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Mail className="w-3.5 h-3.5 text-secondary-400 shrink-0" />
                          <span className="truncate" title={invoiceData.customer_data.email || undefined}>
                            {invoiceData.customer_data.email || 'N/A'}
                          </span>
                        </div>
                        {invoiceData.customer_data.email && (
                          <button
                            type="button"
                            onClick={() => copyText("email", invoiceData.customer_data.email)}
                            className="p-0.5 text-secondary-400 hover:text-secondary-700 shrink-0"
                            title="Copy email"
                          >
                            {copiedField === "email" ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                          </button>
                        )}
                      </div>
                      <div className="flex items-start gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-secondary-400 shrink-0 mt-0.5" />
                        <p className="text-xs text-secondary-600 leading-relaxed break-words">
                          {[
                            invoiceData.customer_data.address,
                            invoiceData.customer_data.city,
                            [invoiceData.customer_data.state, invoiceData.customer_data.postcode].filter(Boolean).join(" ")
                          ].filter(Boolean).join(", ") || "No address"}
                        </p>
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-secondary-400 italic">No customer details available</p>
                )}
              </div>

              {/* C. Introducer Card */}
              <IntroducerBadge introducer={invoiceData.introducer_data} compact />

              {/* D. Invoice Metadata Card */}
              <div className="bg-white rounded-lg border border-secondary-200 p-3">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block">Invoice Date</span>
                    <span className="font-semibold text-secondary-900">
                      {invoiceData?.invoice_date
                        ? new Date(invoiceData.invoice_date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
                        : 'N/A'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block">Created By</span>
                    <span className="font-semibold text-secondary-800 truncate block" title={invoiceData?.created_by_user_name || 'System'}>
                      {invoiceData?.created_by_user_name || 'System'}
                    </span>
                  </div>
                  {showSecondaryInvoiceNumber && (
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block">Invoice No.</span>
                      <span className="font-mono font-semibold text-secondary-800">{invoiceNumberDisplay}</span>
                    </div>
                  )}
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block">Version</span>
                    <span className="inline-block text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-secondary-100 text-secondary-700">
                      {version}
                    </span>
                  </div>
                </div>
              </div>
            </aside>

            {/* Right Main Area */}
            <main className="bg-white p-4 space-y-4 lg:overflow-y-auto min-w-0">
              {/* Line Items Table */}
              <div className="rounded-lg border border-secondary-200 overflow-hidden">
                <div className="px-3.5 py-2 bg-secondary-50/80 border-b border-secondary-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xs font-bold text-secondary-800 uppercase tracking-wider">Invoice Items</h3>
                    <span className="px-1.5 py-0.5 rounded bg-secondary-200/70 text-secondary-700 text-[10px] font-bold">
                      {invoiceData?.items?.length || 0}
                    </span>
                  </div>
                </div>
                {invoiceData?.items && invoiceData.items.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-secondary-200 bg-secondary-50/50">
                          <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider">Description</th>
                          <th className="px-3 py-2 text-center text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-16">Qty</th>
                          <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-32">Unit Price</th>
                          {version === "v2" && (
                            <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-32">Nett Price</th>
                          )}
                          <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-36">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-secondary-100">
                        {invoiceData.items.map((item: any, index: number) => (
                          <tr key={item.id || index} className="hover:bg-secondary-50/70 transition-colors">
                            <td className="px-3 py-2 align-top">
                              <div className="font-semibold text-secondary-900 whitespace-pre-wrap leading-snug">
                                {item.description || 'N/A'}
                              </div>
                              {item.inv_item_type && (
                                <div className="text-[10px] text-secondary-400 uppercase mt-0.5">{item.inv_item_type}</div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-center align-top font-mono font-medium text-secondary-700">
                              {item.qty || 0}
                            </td>
                            <td className="px-3 py-2 text-right align-top text-secondary-700 font-mono whitespace-nowrap">
                              {item.unit_price ? `MYR ${parseFloat(item.unit_price).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '-'}
                            </td>
                            {version === "v2" && (
                              <td className="px-3 py-2 text-right align-top font-mono whitespace-nowrap">
                                {item.pkg_nett_price != null ? (
                                  <span className="font-medium text-secondary-500" title="Package NETT">
                                    MYR {parseFloat(item.pkg_nett_price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                  </span>
                                ) : (
                                  <span className="text-secondary-300">—</span>
                                )}
                              </td>
                            )}
                            <td className="px-3 py-2 text-right align-top font-bold text-secondary-900 font-mono whitespace-nowrap">
                              MYR {parseFloat(item.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-secondary-50/80 border-t border-secondary-200">
                          <td colSpan={version === "v2" ? 4 : 3} className="px-3 py-2.5 text-right font-bold uppercase tracking-wider text-secondary-500 text-[11px]">
                            Total
                          </td>
                          <td className="px-3 py-2.5 text-right font-black text-sm text-primary-600 font-mono whitespace-nowrap">
                            MYR {totalAmountNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                ) : (
                  <div className="py-8 text-center text-xs text-secondary-400">No invoice items found</div>
                )}
              </div>

              {/* Linked Payments Table */}
              <div className="rounded-lg border border-secondary-200 overflow-hidden">
                <div className="px-3.5 py-2 bg-secondary-50/80 border-b border-secondary-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CreditCard className="w-3.5 h-3.5 text-secondary-500" />
                    <h3 className="text-xs font-bold text-secondary-800 uppercase tracking-wider">Payments</h3>
                    <span className="px-1.5 py-0.5 rounded bg-secondary-200/70 text-secondary-700 text-[10px] font-bold">
                      {invoiceData?.linked_payments?.length || 0}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-xs font-bold font-mono text-green-600">
                      Paid: MYR {totalPaidNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs">
                      <span className="text-secondary-500 font-medium">Unpaid:</span>
                      {balanceDueNum > 0.01 ? (
                        <span className="rounded-md bg-red-600 px-2 py-0.5 text-xs font-bold font-mono text-white">
                          MYR {balanceDueNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </span>
                      ) : (
                        <span className="text-xs font-bold font-mono text-green-600">
                          MYR 0.00
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={handleRecalculatePercent}
                      disabled={calculatingPercent}
                      className={`h-6 px-2 rounded text-[11px] font-semibold flex items-center gap-1 transition-all border ${
                        recalculateSuccess
                          ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                          : "border-secondary-200 bg-white hover:bg-secondary-50 text-secondary-700"
                      }`}
                      title="Calculate % of amount paid from linked payments"
                    >
                      {calculatingPercent ? (
                        <Loader2 className="w-3 h-3 animate-spin text-primary-600" />
                      ) : recalculateSuccess ? (
                        <Check className="w-3 h-3 text-emerald-600" />
                      ) : (
                        <RefreshCw className="w-3 h-3 text-primary-600" />
                      )}
                      <span>{recalculateSuccess ? "Updated" : "Recalc %"}</span>
                    </button>
                  </div>
                </div>
                {invoiceData?.linked_payments && invoiceData.linked_payments.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-secondary-200 bg-secondary-50/50">
                          <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-32">Date</th>
                          <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-44">Method</th>
                          <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider">Bank / Terminal / Tenure</th>
                          <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-28">Proof</th>
                          <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-36">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-secondary-100">
                        {invoiceData.linked_payments.map((payment: any, index: number) => (
                          <tr key={payment.id || index} className="hover:bg-secondary-50/70 transition-colors">
                            <td className="px-3 py-2 text-secondary-700 font-medium whitespace-nowrap">
                              {payment.payment_date
                                ? new Date(payment.payment_date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
                                : 'N/A'}
                            </td>
                            <td className="px-3 py-2">
                              <span className="px-2 py-0.5 bg-secondary-100 text-secondary-700 rounded text-[11px] font-semibold capitalize">
                                {payment.payment_method_v2 || payment.payment_method || 'N/A'}
                              </span>
                              {payment.epp_type && (
                                <span className="ml-1.5 text-[11px] text-secondary-500">({payment.epp_type})</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-secondary-600">
                              <span>{payment.issuer_bank || payment.terminal || '-'}</span>
                              {payment.epp_month && (
                                <span className="ml-1.5 text-secondary-400">• {payment.epp_month} months</span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <PaymentAttachmentThumbnails
                                attachments={payment.attachment}
                                onPreview={setAttachmentLightbox}
                                paymentLabel={{
                                  title: `MYR ${parseFloat(payment.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
                                  subtitle: [
                                    payment.payment_date
                                      ? new Date(payment.payment_date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
                                      : null,
                                    payment.payment_method_v2 || payment.payment_method,
                                    payment.issuer_bank || payment.terminal,
                                  ].filter(Boolean).join(' • '),
                                }}
                              />
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-green-600 whitespace-nowrap">
                              MYR {parseFloat(payment.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="py-6 text-center text-xs text-secondary-400">No payments found</div>
                )}
              </div>
            </main>
          </div>
        )}

        <PaymentAttachmentLightbox
          payload={attachmentLightbox}
          onClose={() => setAttachmentLightbox(null)}
        />
      </div>
    </div>
  );
}
