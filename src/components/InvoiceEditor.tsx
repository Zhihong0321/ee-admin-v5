"use client";

import { useEffect, useRef, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { INVOICE_TEMPLATE_HTML } from "@/lib/invoice-template";
import { X, Download, Loader2, FileText, User, CreditCard, Package, MapPin, Phone, Mail, Calendar, DollarSign, Info, Save, Edit2, Plus, Trash2, Check, X as XIcon, Clock, ArrowRight, Calculator, AlertCircle, RefreshCw, Search, Printer, Copy, FilePenLine, Percent, PlusCircle, Eye } from "lucide-react";
import { generateInvoicePdf, updateInvoiceItem, createInvoiceItem, deleteInvoiceItem, updateInvoiceAgent, getAgentsForSelection, getInvoiceDetails, getInvoiceEditHistory, updateInvoiceWithEppFees, searchPackagesForSwitch, switchInvoiceItemPackage, recalculateInvoicePaymentPercent, getCurrentUserIsAdmin, updateInvoiceCustomerSegment } from "@/app/(app)/invoices/actions";
import { getInvoiceEditRequestsByInvoice } from "@/app/(app)/invoice-edit-requests/actions";
import { formatCurrency, formatSignedCurrency, type InvoiceEditRequestRow } from "@/lib/invoice-edit-requests";
import InvoiceEditRequestDrawer, { RequestStatusBadge } from "@/components/InvoiceEditRequestDrawer";
import { INVOICE_SEGMENT_OPTIONS, INVOICE_SEGMENT_LABELS, type InvoiceSegment } from "@/lib/invoice-segments";
import { EPP_RATES, EPP_BANKS, getEppRate, FOREIGN_CARD_RATES, AMEX_RATE } from "@/lib/epp-rates";
import { getInvoiceIdDisplay, getInvoiceNumberDisplay } from "@/lib/invoice-display";
import IntroducerBadge from "@/components/IntroducerBadge";
import { PaymentAttachmentThumbnails, PaymentAttachmentLightbox, type LightboxPayload } from "@/components/PaymentAttachments";

interface InvoiceEditorProps {
  invoiceData: any;
  onClose: () => void;
  version?: "v1" | "v2";
}

type Tab = "preview" | "details" | "history" | "epp" | "requests";

interface EditingItem {
  id: number;
  description: string;
  qty: string;
  unit_price: string;
  amount: string;
}

interface EppSplit {
  id: string;
  type: "cash" | "epp" | "foreign" | "amex";
  amount: string; // Amount of the clean invoice covered by this split
  bank?: string;
  tenure?: number;
  feeRate?: number;
  feeAmount?: number;
}

// Audit-log `changes` is free-form JSON from several writers (array, keyed object,
// JSON string, nested values). Normalize it so one odd row can't crash the tab.
function historyValue(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try { return JSON.stringify(v); } catch { return String(v); }
}

function normalizeHistoryChanges(raw: unknown): Array<{ field: string; before: string | null; after: string | null }> {
  let data: unknown = raw;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { return [{ field: "change", before: null, after: data as string }]; }
  }
  if (!data) return [];
  const list: unknown[] = Array.isArray(data)
    ? data
    : typeof data === "object"
      ? Object.entries(data as Record<string, unknown>).map(([field, v]) =>
          v && typeof v === "object" && !Array.isArray(v) && ("before" in (v as object) || "after" in (v as object))
            ? { field, ...(v as object) }
            : { field, before: null, after: v })
      : [];
  return list.map((c, i) => {
    const o = (c && typeof c === "object" ? c : { after: c }) as Record<string, unknown>;
    return {
      field: historyValue(o.field ?? o.name ?? o.key) ?? `change ${i + 1}`,
      before: historyValue(o.before ?? o.old ?? o.from),
      after: historyValue(o.after ?? o.new ?? o.to),
    };
  });
}

export default function InvoiceEditor({ invoiceData: initialInvoiceData, onClose, version = "v2" }: InvoiceEditorProps) {
  const router = useRouter();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [downloading, setDownloading] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("details");
  const [invoiceData, setInvoiceData] = useState(initialInvoiceData);
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [editingItem, setEditingItem] = useState<EditingItem | null>(null);
  const [savingItem, setSavingItem] = useState(false);
  const [agents, setAgents] = useState<Array<{ id: number; bubble_id: string; name: string }>>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [savingAgent, setSavingAgent] = useState(false);
  const [showAddItem, setShowAddItem] = useState(false);
  const [newItem, setNewItem] = useState({ description: "", qty: "1", unit_price: "0" });
  const [addingItem, setAddingItem] = useState(false);
  const [deletingItemId, setDeletingItemId] = useState<number | null>(null);
  const [editHistory, setEditHistory] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [editRequests, setEditRequests] = useState<InvoiceEditRequestRow[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [requestsRefreshKey, setRequestsRefreshKey] = useState(0);
  const [reviewingRequestId, setReviewingRequestId] = useState<string | null>(null);

  // EPP State
  const [eppSplits, setEppSplits] = useState<EppSplit[]>([]);
  const [applyingEpp, setApplyingEpp] = useState(false);

  // Package Switcher State
  const [changePkgItemId, setChangePkgItemId] = useState<number | null>(null);
  const [changePkgItemName, setChangePkgItemName] = useState<string>("");
  const [pkgFilter, setPkgFilter] = useState({ search: "", panel_watt: "", panel_qty: "", type: "all" });
  const [pkgResults, setPkgResults] = useState<any[]>([]);
  const [pkgSearching, setPkgSearching] = useState(false);
  const [switchingPkgId, setSwitchingPkgId] = useState<string | null>(null);
  const [pkgSearched, setPkgSearched] = useState(false);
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
      } else if (reviewingRequestId !== null) {
        return;
      } else if (changePkgItemId !== null) {
        setChangePkgItemId(null);
        setPkgResults([]);
        setPkgSearched(false);
      } else if (editingItemId !== null) {
        setEditingItem(null);
        setEditingItemId(null);
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [attachmentLightbox, reviewingRequestId, changePkgItemId, editingItemId, onClose]);

  useEffect(() => {
    setInvoiceData(initialInvoiceData);
  }, [initialInvoiceData]);

  const refreshHistory = () => setHistoryRefreshKey((k) => k + 1);

  // Calculate Clean Invoice Total (excluding existing EPP fees)
  const cleanInvoiceTotal = useMemo(() => {
    if (!invoiceData?.items) return 0;
    return invoiceData.items
      .filter((item: any) => item.inv_item_type !== "epp_fee" && !item.description?.startsWith("EPP Processing Fee"))
      .reduce((sum: number, item: any) => sum + (parseFloat(item.amount || "0") || 0), 0);
  }, [invoiceData]);

  // Initialize EPP splits with 100% Cash when tab opens or clean total changes (if empty)
  useEffect(() => {
    if (activeTab === "epp" && eppSplits.length === 0 && cleanInvoiceTotal > 0) {
      setEppSplits([
        {
          id: Math.random().toString(),
          type: "cash",
          amount: cleanInvoiceTotal.toFixed(2),
          feeRate: 0,
          feeAmount: 0
        }
      ]);
    }
  }, [activeTab, cleanInvoiceTotal]);

  // Recalculate fees whenever splits change
  useEffect(() => {
    const updatedSplits = eppSplits.map(split => {
      let rate = 0;
      if (split.type === "epp" && split.bank && split.tenure) {
        rate = getEppRate(split.bank, split.tenure) || 0;
      } else if (split.type === "foreign" && split.bank) {
        rate = FOREIGN_CARD_RATES[split.bank] || 0;
      } else if (split.type === "amex") {
        rate = AMEX_RATE;
      }

      const amount = parseFloat(split.amount) || 0;
      const fee = (amount * rate) / 100;

      return { ...split, feeRate: rate, feeAmount: fee };
    });

    // Only update if values actually changed to avoid infinite loop
    const hasChanges = JSON.stringify(updatedSplits) !== JSON.stringify(eppSplits);
    if (hasChanges) {
      setEppSplits(updatedSplits);
    }
  }, [eppSplits]); // Be careful with dependency array here

  // Load edit history when history tab is selected or after an edit
  useEffect(() => {
    if (activeTab === "history" && invoiceData?.id) {
      setLoadingHistory(true);
      getInvoiceEditHistory(invoiceData.id).then((result) => {
        if (result.success) {
          setEditHistory(result.history);
        }
        setLoadingHistory(false);
      });
    }
  }, [activeTab, invoiceData?.id, historyRefreshKey]);

  // Load invoice edit requests for this invoice
  useEffect(() => {
    if (!invoiceData?.bubble_id) {
      setEditRequests([]);
      return;
    }
    let cancelled = false;
    setLoadingRequests(true);
    getInvoiceEditRequestsByInvoice(invoiceData.bubble_id)
      .then((result) => {
        if (cancelled) return;
        if (result.success) {
          setEditRequests(result.rows);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingRequests(false);
      });
    return () => {
      cancelled = true;
    };
  }, [invoiceData?.bubble_id, requestsRefreshKey]);

  // Load agents on mount
  useEffect(() => {
    async function loadAgents() {
      const result = await getAgentsForSelection();
      if (result.success && result.agents) {
        setAgents(result.agents);
        // Default to the already-assigned agent, but only if it actually resolves to a
        // known user — linked_agent frequently points at a stale bubble_id from the
        // retired `agent` table, in which case fall back to the invoice creator.
        const linkedMatch = invoiceData?.linked_agent
          ? result.agents.find(a => a.bubble_id === invoiceData.linked_agent)
          : undefined;
        const creatorMatch = invoiceData?.created_by
          ? result.agents.find(a => a.bubble_id === invoiceData.created_by)
          : undefined;
        const defaultAgent = linkedMatch || creatorMatch;
        if (defaultAgent) {
          setSelectedAgentId(defaultAgent.bubble_id);
        }
      }
    }
    loadAgents();
  }, [invoiceData?.linked_agent, invoiceData?.created_by]);

  // Update preview when invoiceData changes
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

  const startEditingItem = (item: any) => {
    setEditingItem({
      id: item.id,
      description: item.description || "",
      qty: item.qty?.toString() || "1",
      unit_price: item.unit_price?.toString() || "0",
      amount: item.amount?.toString() || "0",
    });
    setEditingItemId(item.id);
  };

  const cancelEditingItem = () => {
    setEditingItem(null);
    setEditingItemId(null);
  };

  const calculateAmount = (qty: string, unitPrice: string) => {
    const qtyNum = parseFloat(qty) || 0;
    const priceNum = parseFloat(unitPrice) || 0;
    return (qtyNum * priceNum).toFixed(2);
  };

  const handleItemFieldChange = (field: keyof EditingItem, value: string) => {
    if (!editingItem) return;

    const updated = { ...editingItem, [field]: value };

    // Auto-calculate amount when qty or unit_price changes
    if (field === "qty" || field === "unit_price") {
      updated.amount = calculateAmount(
        field === "qty" ? value : updated.qty,
        field === "unit_price" ? value : updated.unit_price
      );
    }

    setEditingItem(updated);
  };

  const handleSaveItem = async () => {
    if (!editingItem || !invoiceData?.id) return;

    // Validation
    if (!editingItem.description.trim()) {
      alert("Description is required");
      return;
    }

    const qtyNum = parseFloat(editingItem.qty);
    if (isNaN(qtyNum) || qtyNum <= 0) {
      alert("Quantity must be greater than 0");
      return;
    }

    const priceNum = parseFloat(editingItem.unit_price);
    if (isNaN(priceNum)) {
      alert("Unit price must be a valid number");
      return;
    }

    setSavingItem(true);
    try {
      const result = await updateInvoiceItem(editingItem.id, {
        description: editingItem.description.trim(),
        qty: qtyNum,
        unit_price: priceNum,
      });

      if (result.success) {
        // Refresh invoice data
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) {
          setInvoiceData(refreshed);
        }
        refreshHistory();
        cancelEditingItem();
      } else {
        alert(result.error || "Failed to update item");
      }
    } catch (error) {
      console.error("Error saving item:", error);
      alert("Failed to save item. Please try again.");
    } finally {
      setSavingItem(false);
    }
  };

  const handleAddItem = async () => {
    if (!invoiceData?.id) return;

    // Validation
    if (!newItem.description.trim()) {
      alert("Description is required");
      return;
    }

    const qtyNum = parseFloat(newItem.qty);
    if (isNaN(qtyNum) || qtyNum <= 0) {
      alert("Quantity must be greater than 0");
      return;
    }

    const priceNum = parseFloat(newItem.unit_price);
    if (isNaN(priceNum)) {
      alert("Unit price must be a valid number");
      return;
    }

    setAddingItem(true);
    try {
      const result = await createInvoiceItem(invoiceData.id, {
        description: newItem.description.trim(),
        qty: qtyNum,
        unit_price: priceNum,
      });

      if (result.success) {
        // Refresh invoice data
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) {
          setInvoiceData(refreshed);
        }
        refreshHistory();
        setNewItem({ description: "", qty: "1", unit_price: "0" });
        setShowAddItem(false);
      } else {
        alert(result.error || "Failed to add item");
      }
    } catch (error) {
      console.error("Error adding item:", error);
      alert("Failed to add item. Please try again.");
    } finally {
      setAddingItem(false);
    }
  };

  const handleDeleteItem = async (itemId: number) => {
    if (!invoiceData?.id) return;
    if (!confirm("Are you sure you want to delete this item?")) return;

    setDeletingItemId(itemId);
    try {
      const result = await deleteInvoiceItem(itemId, invoiceData.id);

      if (result.success) {
        // Refresh invoice data
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) {
          setInvoiceData(refreshed);
        }
        refreshHistory();
      } else {
        alert(result.error || "Failed to delete item");
      }
    } catch (error) {
      console.error("Error deleting item:", error);
      alert("Failed to delete item. Please try again.");
    } finally {
      setDeletingItemId(null);
    }
  };

  // Segment (Residential / Commercial / Factory): admin can set it, others see it.
  const [isAdmin, setIsAdmin] = useState(false);
  const [savingSegment, setSavingSegment] = useState(false);
  useEffect(() => {
    getCurrentUserIsAdmin().then(setIsAdmin).catch((err) => console.error("Admin check failed:", err));
  }, []);

  const handleSegmentChange = async (value: string) => {
    if (!invoiceData?.id) return;
    const nextValue = value || null;
    setSavingSegment(true);
    try {
      const result = await updateInvoiceCustomerSegment(invoiceData.id, nextValue);
      if (result.success) {
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) setInvoiceData(refreshed);
        refreshHistory();
      } else {
        alert(result.error || "Failed to update segment");
      }
    } catch (error) {
      console.error("Error saving segment:", error);
      alert("Failed to save segment. Please try again.");
    } finally {
      setSavingSegment(false);
    }
  };

  const handleSaveAgent = async () => {
    if (!invoiceData?.id || !selectedAgentId) return;

    setSavingAgent(true);
    try {
      const result = await updateInvoiceAgent(invoiceData.id, selectedAgentId);

      if (result.success) {
        // Refresh invoice data
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) {
          setInvoiceData(refreshed);
        }
        refreshHistory();
        alert("Agent updated successfully");
      } else {
        alert(result.error || "Failed to update agent");
      }
    } catch (error) {
      console.error("Error saving agent:", error);
      alert("Failed to save agent. Please try again.");
    } finally {
      setSavingAgent(false);
    }
  };

  // EPP Handlers
  const addSplit = () => {
    setEppSplits([...eppSplits, {
      id: Math.random().toString(),
      type: "epp",
      amount: "0",
      feeRate: 0,
      feeAmount: 0
    }]);
  };

  const removeSplit = (id: string) => {
    setEppSplits(eppSplits.filter(s => s.id !== id));
  };

  const updateSplit = (id: string, updates: Partial<EppSplit>) => {
    setEppSplits(eppSplits.map(s => s.id === id ? { ...s, ...updates } : s));
  };

  const handleApplyEpp = async () => {
    if (!invoiceData?.id) return;

    // Validate totals
    const totalSplitAmount = eppSplits.reduce((sum, split) => sum + (parseFloat(split.amount) || 0), 0);
    if (Math.abs(totalSplitAmount - cleanInvoiceTotal) > 0.05) { // 5 cent tolerance
      alert(`Total split amount (RM ${totalSplitAmount.toFixed(2)}) must match Clean Invoice Total (RM ${cleanInvoiceTotal.toFixed(2)})`);
      return;
    }

    setApplyingEpp(true);
    try {
      // Generate fee items
      const fees = eppSplits
        .filter(split => (split.feeAmount || 0) > 0)
        .map(split => {
          let desc = "Processing Fee";
          if (split.type === "epp") desc = `EPP Processing Fee (${split.bank} ${split.tenure} mos @ ${split.feeRate}%)`;
          if (split.type === "foreign") desc = `Foreign Card Fee (${split.bank} @ ${split.feeRate}%)`;
          if (split.type === "amex") desc = `Amex Fee (@ ${split.feeRate}%)`;

          return {
            description: desc,
            amount: split.feeAmount || 0
          };
        });

      const result = await updateInvoiceWithEppFees(invoiceData.id, fees);

      if (result.success) {
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) {
          setInvoiceData(refreshed);
        }
        refreshHistory();
        alert("Invoice updated with EPP fees successfully.");
        setActiveTab("details");
      } else {
        alert("Failed to update EPP fees: " + result.error);
      }
    } catch (error) {
      console.error("Error applying EPP:", error);
      alert("An unexpected error occurred.");
    } finally {
      setApplyingEpp(false);
    }
  };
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
        refreshHistory();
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

  const totalSplitAmount = eppSplits.reduce((sum, s) => sum + (parseFloat(s.amount) || 0), 0);
  const totalFees = eppSplits.reduce((sum, s) => sum + (s.feeAmount || 0), 0);
  const remainingAmount = cleanInvoiceTotal - totalSplitAmount;

  // Package Switcher Handlers
  const openChangePkg = (item: any) => {
    setChangePkgItemId(item.id);
    setChangePkgItemName(item.package_name || item.description || "Package");
    setPkgFilter({ search: "", panel_watt: "", panel_qty: "", type: "all" });
    setPkgResults([]);
    setPkgSearched(false);
  };

  const closeChangePkg = () => {
    setChangePkgItemId(null);
    setPkgResults([]);
    setPkgSearched(false);
  };

  const handleSearchPackages = async () => {
    setPkgSearching(true);
    setPkgSearched(false);
    try {
      const result = await searchPackagesForSwitch(pkgFilter);
      if (result.success) {
        setPkgResults(result.packages || []);
      } else {
        alert("Search failed: " + result.error);
      }
    } catch (e: any) {
      console.error("Search Action Error:", e);
      alert("Search error: " + (e?.message || String(e)));
    } finally {
      setPkgSearching(false);
      setPkgSearched(true);
    }
  };

  const handleSelectPackage = async (pkg: any) => {
    if (!changePkgItemId || !invoiceData?.id) return;
    if (!confirm(`Switch to "${pkg.package_name}"? This will update the description and price.`)) return;

    setSwitchingPkgId(pkg.bubble_id);
    try {
      const result = await switchInvoiceItemPackage(changePkgItemId, pkg.bubble_id);
      if (result.success) {
        const refreshed = await getInvoiceDetails(invoiceData.id, version);
        if (refreshed) setInvoiceData(refreshed);
        refreshHistory();
        closeChangePkg();
      } else {
        alert(result.error || "Failed to switch package");
      }
    } catch (e) {
      alert("An error occurred. Please try again.");
    } finally {
      setSwitchingPkgId(null);
    }
  };

  // Calculate total from items (client-side for display)
  const calculatedTotal = invoiceData?.items?.reduce((sum: number, item: any) => {
    return sum + (parseFloat(item.amount?.toString() || "0") || 0);
  }, 0) || 0;
  const invoiceIdDisplay = getInvoiceIdDisplay(invoiceData);
  const invoiceNumberDisplay = getInvoiceNumberDisplay(invoiceData);
  const showSecondaryInvoiceNumber = Boolean(invoiceNumberDisplay && invoiceNumberDisplay !== invoiceIdDisplay);

  const totalAmountNum = parseFloat(invoiceData?.total_amount || calculatedTotal || "0") || 0;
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
                {invoiceData?.paid ? "Paid" : "Unpaid"}
              </span>
              <span className="text-xs font-mono font-bold text-secondary-700">
                {paidPercentNum.toFixed(1)}%
              </span>
            </div>
          </div>

          {/* Center: Segmented Tab Switcher */}
          <div className="inline-flex items-center bg-secondary-100/90 p-0.5 rounded-lg border border-secondary-200/70 overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setActiveTab("details")}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap ${
                activeTab === "details"
                  ? "bg-white text-primary-700 shadow-sm"
                  : "text-secondary-600 hover:text-secondary-900"
              }`}
            >
              Workspace
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("epp")}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "epp"
                  ? "bg-white text-primary-700 shadow-sm"
                  : "text-secondary-600 hover:text-secondary-900"
              }`}
            >
              <Calculator className="w-3.5 h-3.5" />
              EPP / Plan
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
            <button
              type="button"
              onClick={() => setActiveTab("history")}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "history"
                  ? "bg-white text-primary-700 shadow-sm"
                  : "text-secondary-600 hover:text-secondary-900"
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              History
              {editHistory.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-secondary-200 text-secondary-700 text-[10px] font-bold">
                  {editHistory.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("requests")}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-all whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === "requests"
                  ? "bg-white text-primary-700 shadow-sm"
                  : "text-secondary-600 hover:text-secondary-900"
              }`}
            >
              <FilePenLine className="w-3.5 h-3.5" />
              Edit Requests
              {editRequests.length > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                    editRequests.some((r) => r.status === "pending")
                      ? "bg-amber-100 text-amber-800 border border-amber-200"
                      : "bg-secondary-200 text-secondary-700"
                  }`}
                >
                  {editRequests.length}
                </span>
              )}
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
            {invoiceData?.id && (
              <button
                type="button"
                onClick={() => window.open(`/invoices/${invoiceData.id}/print?v=${version}`, "_blank")}
                className="h-8 px-2.5 text-xs font-medium rounded-md border border-secondary-200 text-secondary-700 hover:text-secondary-900 hover:bg-secondary-50 flex items-center gap-1.5 transition-colors"
                title="Open Printable A4 Invoice"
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

        {/* Content Area */}
        {activeTab === "preview" ? (
          <div className="flex-1 min-h-0 bg-secondary-100/80 p-3 overflow-auto flex justify-center">
            <iframe
              ref={iframeRef}
              className="w-full max-w-[820px] bg-white shadow-md min-h-[1100px] border border-secondary-200 rounded-sm"
              title="Invoice Preview"
            />
          </div>
        ) : activeTab === "history" ? (
          <div className="flex-1 min-h-0 overflow-auto bg-secondary-50/40 p-4">
            <div className="max-w-5xl mx-auto">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold text-secondary-800 uppercase tracking-wider flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 text-secondary-500" />
                  Edit History
                </h3>
                <span className="text-xs font-medium text-secondary-500">{editHistory.length} record{editHistory.length !== 1 ? 's' : ''}</span>
              </div>

              {loadingHistory ? (
                <div className="flex items-center justify-center py-16">
                  <Loader2 className="w-5 h-5 animate-spin text-secondary-400" />
                </div>
              ) : editHistory.length === 0 ? (
                <div className="py-12 text-center text-secondary-400 border border-dashed border-secondary-200 rounded-lg bg-white">
                  <Clock className="w-6 h-6 mx-auto mb-2 opacity-40" />
                  <p className="text-xs font-semibold uppercase tracking-wider">No edit history yet</p>
                  <p className="text-xs mt-0.5">Changes will appear here after edits are saved</p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {editHistory.map((entry) => {
                    const changes = normalizeHistoryChanges(entry.changes);
                    const actionLabel =
                      entry.action_type === 'create'
                        ? 'Added'
                        : entry.action_type === 'delete'
                          ? 'Deleted'
                          : entry.action_type === 'approved'
                            ? 'Approved'
                            : entry.action_type === 'rejected'
                              ? 'Rejected'
                              : 'Updated';
                    const entityLabel =
                      entry.entity_type === 'invoice_item'
                        ? 'Line Item'
                        : entry.entity_type === 'invoice_edit_request'
                          ? 'Edit Request'
                          : 'Invoice';
                    const actionColor =
                      entry.action_type === 'create' || entry.action_type === 'approved'
                        ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                        : entry.action_type === 'delete' || entry.action_type === 'rejected'
                          ? 'text-red-700 bg-red-50 border-red-200'
                          : 'text-blue-700 bg-blue-50 border-blue-200';

                    return (
                      <div key={entry.id} className="bg-white border border-secondary-200 rounded-lg p-3 hover:border-secondary-300 transition-colors">
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-secondary-100">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border ${actionColor}`}>
                              {actionLabel}
                            </span>
                            <span className="text-xs font-semibold text-secondary-800">{entityLabel}</span>
                            <span className="text-secondary-300">•</span>
                            <span className="text-xs font-medium text-secondary-700">{entry.edited_by_name || 'Unknown'}</span>
                            {entry.edited_by_role && (
                              <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-500 bg-secondary-100 px-1.5 py-0.5 rounded">
                                {entry.edited_by_role}
                              </span>
                            )}
                            {entry.edited_by_phone && (
                              <span className="text-[11px] text-secondary-400 font-mono">{entry.edited_by_phone}</span>
                            )}
                          </div>
                          <span className="text-[11px] font-medium text-secondary-400 font-mono">
                            {entry.edited_at ? new Date(entry.edited_at).toLocaleString('en-GB', {
                              day: '2-digit', month: 'short', year: 'numeric',
                              hour: '2-digit', minute: '2-digit',
                            }) : 'N/A'}
                          </span>
                        </div>

                        <div className="mt-2 space-y-1">
                          {changes.map((change, ci) => (
                            <div key={ci} className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="font-semibold text-secondary-500 min-w-[90px] capitalize">
                                {change.field.replace(/_/g, ' ')}:
                              </span>
                              {entry.action_type === 'create' ? (
                                <span className="font-medium text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">{change.after}</span>
                              ) : entry.action_type === 'delete' ? (
                                <span className="font-medium text-red-700 bg-red-50 px-1.5 py-0.5 rounded line-through">{change.before}</span>
                              ) : (
                                <>
                                  <span className="font-medium text-red-600 bg-red-50 px-1.5 py-0.5 rounded line-through">{change.before || '—'}</span>
                                  <ArrowRight className="w-3 h-3 text-secondary-400 shrink-0" />
                                  <span className="font-medium text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">{change.after || '—'}</span>
                                </>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : activeTab === "requests" ? (
          <div className="flex-1 min-h-0 overflow-auto bg-secondary-50/40 p-4">
            <div className="max-w-5xl mx-auto">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-bold text-secondary-800 uppercase tracking-wider flex items-center gap-2">
                  <FilePenLine className="w-3.5 h-3.5 text-secondary-500" />
                  Invoice Edit Requests
                </h3>
                <span className="text-xs font-medium text-secondary-500">
                  {editRequests.length} request{editRequests.length !== 1 ? "s" : ""}
                </span>
              </div>

              {loadingRequests ? (
                <div className="flex items-center justify-center py-16">
                  <Loader2 className="w-5 h-5 animate-spin text-secondary-400" />
                </div>
              ) : editRequests.length === 0 ? (
                <div className="py-12 text-center text-secondary-400 border border-dashed border-secondary-200 rounded-lg bg-white">
                  <FilePenLine className="w-6 h-6 mx-auto mb-2 opacity-40" />
                  <p className="text-xs font-semibold uppercase tracking-wider">No edit requests</p>
                  <p className="text-xs mt-0.5">
                    Price-affecting edit requests submitted for this invoice will appear here
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {editRequests.map((req) => {
                    const totalAfter =
                      req.status === "approved" && req.applied_invoice_total_after !== null
                        ? req.applied_invoice_total_after
                        : req.estimated_total_after;
                    return (
                      <div
                        key={req.bubble_id}
                        className="bg-white border border-secondary-200 rounded-xl p-4 space-y-3 hover:border-secondary-300 transition-colors"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-secondary-100">
                          <div className="flex items-center gap-2 flex-wrap">
                            <RequestStatusBadge status={req.status} />
                            <span className="text-xs font-semibold text-secondary-900">
                              {req.requested_by_name || "Unknown"}
                            </span>
                            {req.requested_by_phone && (
                              <span className="text-[11px] font-mono text-secondary-500">
                                {req.requested_by_phone}
                              </span>
                            )}
                            <span className="text-[11px] font-mono text-secondary-400">
                              •{" "}
                              {new Date(req.created_at).toLocaleString("en-GB", {
                                day: "2-digit",
                                month: "short",
                                year: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setReviewingRequestId(req.bubble_id)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                              req.status === "pending"
                                ? "bg-primary-600 hover:bg-primary-700 text-white"
                                : "border border-secondary-200 bg-white hover:bg-secondary-50 text-secondary-700"
                            }`}
                          >
                            <Eye className="w-3.5 h-3.5" />
                            {req.status === "pending" ? "Review / Action" : "View Details"}
                          </button>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                          <div className="md:col-span-2 space-y-2">
                            {req.special_discount_amount > 0 && (
                              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-red-50 border border-red-200 text-red-700 font-semibold mr-2">
                                <Percent className="w-3.5 h-3.5" />
                                <span>
                                  {req.special_discount_label || "Special Discount"}: -
                                  {formatCurrency(req.special_discount_amount)}
                                </span>
                              </div>
                            )}
                            {req.addon_items.length > 0 && (
                              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
                                <PlusCircle className="w-3.5 h-3.5" />
                                <span>
                                  {req.addon_items.length} Addon Item
                                  {req.addon_items.length === 1 ? "" : "s"}: +
                                  {formatCurrency(req.addon_items_total)}
                                </span>
                              </div>
                            )}
                            <p className="text-secondary-700 whitespace-pre-wrap">
                              <span className="font-semibold text-secondary-500">Reason: </span>
                              {req.reason}
                            </p>
                            {req.admin_remark && (
                              <p className="text-secondary-600 italic">
                                <span className="font-semibold not-italic text-secondary-500">
                                  Admin Remark:{" "}
                                </span>
                                {req.admin_remark}
                              </p>
                            )}
                          </div>

                          <div className="bg-secondary-50 rounded-lg p-2.5 border border-secondary-200 font-mono space-y-1 text-right">
                            <p className="text-[11px] text-secondary-500">
                              Delta:{" "}
                              <span
                                className={`font-bold ${
                                  req.net_amount_delta < 0
                                    ? "text-red-600"
                                    : req.net_amount_delta > 0
                                      ? "text-emerald-700"
                                      : "text-secondary-700"
                                }`}
                              >
                                {formatSignedCurrency(req.net_amount_delta)}
                              </span>
                            </p>
                            <p className="text-[11px] text-secondary-500">
                              Before: {formatCurrency(req.invoice_total_before)}
                            </p>
                            <p className="text-xs font-bold text-secondary-900">
                              {req.status === "approved" ? "Applied:" : "Est. After:"}{" "}
                              {formatCurrency(totalAfter)}
                            </p>
                          </div>
                        </div>

                        {req.attachment_urls.length > 0 && (
                          <div className="pt-1">
                            <PaymentAttachmentThumbnails
                              attachments={req.attachment_urls}
                              onPreview={setAttachmentLightbox}
                              paymentLabel={{
                                title: getInvoiceNumberDisplay(invoiceData) ?? undefined,
                                subtitle: invoiceData?.customer?.name || undefined,
                              }}
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : activeTab === "epp" ? (
          <div className="flex-1 min-h-0 overflow-auto p-4 bg-secondary-50/50">
            <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-4 items-start">
              {/* Left Column: Payment Splits */}
              <div className="space-y-3 min-w-0">
                <div className="bg-white border border-secondary-200 rounded-lg px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <Info className="w-4 h-4 text-blue-600 shrink-0" />
                    <span className="font-semibold text-secondary-900">Payment Segments</span>
                    <span className="text-secondary-400">•</span>
                    <span className="text-secondary-600">
                      Clean Base: <span className="font-bold font-mono text-secondary-900">RM {cleanInvoiceTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={addSplit}
                    className="h-7 px-2.5 text-xs font-semibold text-primary-700 bg-primary-50 hover:bg-primary-100 border border-primary-200 rounded-md flex items-center gap-1 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Split
                  </button>
                </div>

                <div className="space-y-2">
                  {eppSplits.map((split) => {
                    const fillTarget = (parseFloat(split.amount) || 0) + remainingAmount;
                    return (
                      <div key={split.id} className="p-3 border border-secondary-200 rounded-lg bg-white shadow-sm hover:border-primary-200 transition-colors">
                        <div className="grid grid-cols-12 gap-2.5 items-end">
                          {/* Amount */}
                          <div className="col-span-6 sm:col-span-3">
                            <div className="flex items-center justify-between mb-1">
                              <label className="text-[10px] font-bold text-secondary-500 uppercase">Amount (RM)</label>
                              {Math.abs(remainingAmount) > 0.01 && fillTarget >= 0 && (
                                <button
                                  type="button"
                                  onClick={() => updateSplit(split.id, { amount: fillTarget.toFixed(2) })}
                                  className="text-[10px] font-semibold text-primary-600 hover:text-primary-800 hover:underline"
                                  title="Set this split to absorb remaining balance"
                                >
                                  Fill Rem.
                                </button>
                              )}
                            </div>
                            <input
                              type="number"
                              value={split.amount}
                              onChange={(e) => updateSplit(split.id, { amount: e.target.value })}
                              className="w-full h-8 px-2.5 rounded border border-secondary-200 focus:border-primary-500 text-xs font-mono font-semibold outline-none"
                              placeholder="0.00"
                            />
                          </div>

                          {/* Payment Type */}
                          <div className="col-span-6 sm:col-span-2">
                            <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Type</label>
                            <select
                              value={split.type}
                              onChange={(e) => updateSplit(split.id, { type: e.target.value as any })}
                              className="w-full h-8 px-2 rounded border border-secondary-200 focus:border-primary-500 text-xs outline-none bg-white"
                            >
                              <option value="cash">Cash / Direct</option>
                              <option value="epp">EPP Installment</option>
                              <option value="foreign">Foreign Card</option>
                              <option value="amex">Amex</option>
                            </select>
                          </div>

                          {/* Bank & Tenure (Conditional) */}
                          {split.type === "epp" ? (
                            <>
                              <div className="col-span-6 sm:col-span-2">
                                <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Bank</label>
                                <select
                                  value={split.bank || ""}
                                  onChange={(e) => updateSplit(split.id, { bank: e.target.value })}
                                  className="w-full h-8 px-2 rounded border border-secondary-200 focus:border-primary-500 text-xs outline-none bg-white"
                                >
                                  <option value="">Select Bank</option>
                                  {EPP_BANKS.map(b => <option key={b} value={b}>{b}</option>)}
                                </select>
                              </div>
                              <div className="col-span-6 sm:col-span-2">
                                <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Tenure</label>
                                <select
                                  value={split.tenure || ""}
                                  onChange={(e) => updateSplit(split.id, { tenure: parseInt(e.target.value) })}
                                  className="w-full h-8 px-2 rounded border border-secondary-200 focus:border-primary-500 text-xs outline-none bg-white"
                                >
                                  <option value="">Months</option>
                                  {[6, 12, 18, 24, 36, 48, 60, 68].map(t => <option key={t} value={t}>{t} Mo</option>)}
                                </select>
                              </div>
                            </>
                          ) : split.type === "foreign" ? (
                            <div className="col-span-12 sm:col-span-4">
                              <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Bank</label>
                              <select
                                value={split.bank || ""}
                                onChange={(e) => updateSplit(split.id, { bank: e.target.value })}
                                className="w-full h-8 px-2 rounded border border-secondary-200 focus:border-primary-500 text-xs outline-none bg-white"
                              >
                                <option value="">Select Bank</option>
                                {Object.keys(FOREIGN_CARD_RATES).map(b => <option key={b} value={b}>{b}</option>)}
                              </select>
                            </div>
                          ) : (
                            <div className="col-span-12 sm:col-span-4 bg-secondary-50 rounded h-8 flex items-center px-2.5 text-[11px] text-secondary-400 italic">
                              No extra bank config needed
                            </div>
                          )}

                          {/* Fee Display */}
                          <div className="col-span-8 sm:col-span-2 text-right">
                            <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Fee ({split.feeRate?.toFixed(2)}%)</label>
                            <div className="h-8 flex items-center justify-end font-mono text-xs font-bold text-secondary-900">
                              RM {(split.feeAmount || 0).toFixed(2)}
                            </div>
                          </div>

                          {/* Delete */}
                          <div className="col-span-4 sm:col-span-1 flex justify-end">
                            <button
                              type="button"
                              onClick={() => removeSplit(split.id)}
                              disabled={eppSplits.length === 1}
                              className="h-8 w-8 flex items-center justify-center text-secondary-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-30"
                              title="Remove split"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Right Column: Sticky Summary Card */}
              <div className="bg-white rounded-lg border border-secondary-200 p-4 space-y-3 lg:sticky lg:top-0">
                <h3 className="text-xs font-bold uppercase tracking-wider text-secondary-700 border-b border-secondary-100 pb-2">
                  Fee Calculation Summary
                </h3>
                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-secondary-500">Clean Base</span>
                    <span className="font-mono font-semibold text-secondary-900">RM {cleanInvoiceTotal.toFixed(2)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-secondary-500">Split Total</span>
                    <span className={`font-mono font-bold ${Math.abs(remainingAmount) > 0.05 ? 'text-amber-600' : 'text-emerald-600'}`}>
                      RM {totalSplitAmount.toFixed(2)}
                    </span>
                  </div>
                  {Math.abs(remainingAmount) > 0.05 && (
                    <div className="rounded bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] font-semibold text-amber-700 flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>Diff: {remainingAmount > 0 ? '+' : ''}{remainingAmount.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-secondary-500">Processing Fees</span>
                    <span className="font-mono font-semibold text-secondary-900">RM {totalFees.toFixed(2)}</span>
                  </div>
                  <div className="pt-2 border-t border-secondary-200 flex items-center justify-between">
                    <span className="font-bold text-secondary-900">New Final Total</span>
                    <span className="text-base font-black font-mono text-primary-600">
                      RM {(cleanInvoiceTotal + totalFees).toFixed(2)}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleApplyEpp}
                  disabled={applyingEpp || Math.abs(remainingAmount) > 0.05}
                  className="w-full h-9 bg-secondary-900 hover:bg-black text-white rounded-md shadow-sm flex items-center justify-center gap-2 font-bold text-xs uppercase tracking-wider transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {applyingEpp ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  Apply Fees &amp; Update
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* Workspace (details) Tab — 2-Pane Desktop Split */
          <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] xl:grid-cols-[360px_minmax(0,1fr)]">
            {/* Left Context Rail */}
            <aside className="bg-secondary-50/70 border-b lg:border-b-0 lg:border-r border-secondary-200 p-3.5 space-y-3 lg:overflow-y-auto">
              {/* A. Financial Summary Card */}
              <div className="bg-white rounded-lg border border-secondary-200 p-3 space-y-2.5">
                <div className="flex items-center justify-between pb-2 border-b border-secondary-100">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400">Invoice Total</span>
                  <span className="text-sm font-black font-mono text-secondary-900">
                    RM {totalAmountNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block mb-0.5">Paid</span>
                    <span className="text-sm font-bold font-mono text-green-600 truncate block" title={`RM ${totalPaidNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}`}>
                      RM {totalPaidNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="min-w-0 text-right">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block mb-0.5">Unpaid</span>
                    {balanceDueNum > 0.01 ? (
                      <span
                        className="inline-flex items-center rounded-md bg-red-600 px-2 py-0.5 text-xs font-bold font-mono text-white shadow-sm"
                        title={`RM ${balanceDueNum.toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                      >
                        RM {balanceDueNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    ) : (
                      <span className="text-xs font-bold font-mono text-green-600">
                        RM 0.00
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
                    <span className="font-mono font-medium">{paidPercentNum.toFixed(1)}% paid (RM)</span>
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

              {/* B. Customer Profile Card */}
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
                  <p className="text-xs text-secondary-400 italic">No customer record linked</p>
                )}
              </div>

              {/* C. Introducer Card */}
              <IntroducerBadge introducer={invoiceData.introducer_data} compact />

              {/* D. Invoice Meta & Quick Controls Card */}
              <div className="bg-white rounded-lg border border-secondary-200 p-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block">Issue Date</span>
                    <span className="font-semibold text-secondary-900">
                      {invoiceData?.invoice_date
                        ? new Date(invoiceData.invoice_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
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
                    <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block">Schema</span>
                    <span className="inline-block text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-secondary-100 text-secondary-700">
                      {version}
                    </span>
                  </div>
                </div>

                <div className="pt-2 border-t border-secondary-100 space-y-2">
                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block mb-1">
                      Customer Segment
                    </label>
                    {isAdmin ? (
                      <select
                        value={invoiceData?.customer_segment ?? ""}
                        disabled={savingSegment}
                        onChange={(e) => handleSegmentChange(e.target.value)}
                        className="h-8 px-2.5 text-xs rounded-md border border-secondary-200 bg-white w-full font-medium text-secondary-900 outline-none focus:border-primary-500"
                      >
                        <option value="">Not set</option>
                        {INVOICE_SEGMENT_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>{INVOICE_SEGMENT_LABELS[opt as InvoiceSegment]}</option>
                        ))}
                      </select>
                    ) : (
                      <p className="text-xs font-semibold text-secondary-900">
                        {invoiceData?.customer_segment
                          ? (INVOICE_SEGMENT_LABELS[invoiceData.customer_segment as InvoiceSegment] ?? invoiceData.customer_segment)
                          : "Not set"}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase tracking-wider text-secondary-400 block mb-1">
                      Assigned Agent
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={selectedAgentId}
                        onChange={(e) => setSelectedAgentId(e.target.value)}
                        className="flex-1 min-w-0 h-8 px-2 text-xs rounded-md border border-secondary-200 bg-white font-medium text-secondary-900 outline-none focus:border-primary-500"
                        disabled={savingAgent}
                      >
                        <option value="">Select Agent</option>
                        {agents.map((agent) => (
                          <option key={agent.id} value={agent.bubble_id}>
                            {agent.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleSaveAgent}
                        disabled={savingAgent || !selectedAgentId}
                        className="h-8 px-2.5 bg-secondary-900 hover:bg-black text-white rounded-md text-xs font-semibold shrink-0 transition-colors disabled:opacity-50"
                      >
                        {savingAgent ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Assign'}
                      </button>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab("epp")}
                  className="w-full h-8 text-xs font-medium text-primary-700 bg-primary-50/70 hover:bg-primary-100/70 border border-primary-200/70 rounded-md flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Calculator className="w-3.5 h-3.5" />
                  Configure EPP / Payment Plan
                </button>
              </div>
            </aside>

            {/* Right Primary Workspace */}
            <main className="bg-white p-4 space-y-4 lg:overflow-y-auto min-w-0">
              {/* A. Line Items Section */}
              <div className="rounded-lg border border-secondary-200 overflow-hidden">
                <div className="px-3.5 py-2 bg-secondary-50/80 border-b border-secondary-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-xs font-bold text-secondary-800 uppercase tracking-wider">Line Items</h3>
                    <span className="px-1.5 py-0.5 rounded bg-secondary-200/70 text-secondary-700 text-[10px] font-bold">
                      {invoiceData?.items?.length || 0}
                    </span>
                    {Math.abs(cleanInvoiceTotal - totalAmountNum) > 0.01 && (
                      <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-mono font-semibold">
                        Base: RM {cleanInvoiceTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    )}
                  </div>
                  {version === "v2" && (
                    <button
                      type="button"
                      onClick={() => setShowAddItem(!showAddItem)}
                      className="h-7 px-2.5 text-xs font-semibold rounded-md bg-primary-600 hover:bg-primary-700 text-white flex items-center gap-1 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Item
                    </button>
                  )}
                </div>

                {/* Compact Inline Add Item Row */}
                {showAddItem && (
                  <div className="p-3 bg-primary-50/40 border-b border-primary-200 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                    <div className="md:col-span-6">
                      <label className="text-[10px] font-bold text-secondary-600 uppercase mb-1 block">Item Description</label>
                      <textarea
                        rows={2}
                        value={newItem.description}
                        onChange={(e) => setNewItem({ ...newItem, description: e.target.value })}
                        className="w-full py-1.5 px-2.5 rounded border border-secondary-300 bg-white focus:border-primary-500 text-xs font-medium outline-none resize-y"
                        placeholder="e.g. Solar PV System"
                      />
                    </div>
                    <div className="md:col-span-1">
                      <label className="text-[10px] font-bold text-secondary-600 uppercase mb-1 block text-center">Qty</label>
                      <input
                        type="number"
                        step="0.01"
                        value={newItem.qty}
                        onChange={(e) => setNewItem({ ...newItem, qty: e.target.value })}
                        className="w-full h-8 rounded border border-secondary-300 bg-white focus:border-primary-500 text-center text-xs font-bold outline-none"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="text-[10px] font-bold text-secondary-600 uppercase mb-1 block text-right">Unit Price (RM)</label>
                      <input
                        type="number"
                        step="0.01"
                        value={newItem.unit_price}
                        onChange={(e) => setNewItem({ ...newItem, unit_price: e.target.value })}
                        className="w-full h-8 px-2.5 rounded border border-secondary-300 bg-white focus:border-primary-500 text-right font-mono text-xs font-bold outline-none"
                      />
                    </div>
                    <div className="md:col-span-1 text-right">
                      <span className="text-[10px] font-bold text-secondary-400 uppercase block mb-1">Subtotal</span>
                      <div className="h-8 flex items-center justify-end text-xs font-bold text-secondary-900 font-mono">
                        {parseFloat(calculateAmount(newItem.qty, newItem.unit_price)).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </div>
                    </div>
                    <div className="md:col-span-2 flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={handleAddItem}
                        disabled={addingItem}
                        className="h-8 px-3 bg-primary-600 hover:bg-primary-700 text-white rounded text-xs font-semibold flex items-center gap-1 transition-colors disabled:opacity-50"
                      >
                        {addingItem ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Add'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddItem(false)}
                        className="h-8 px-2.5 border border-secondary-300 bg-white hover:bg-secondary-50 text-secondary-600 rounded text-xs font-medium transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto">
                  {invoiceData?.items && invoiceData.items.length > 0 ? (
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-secondary-200 bg-secondary-50/50">
                          <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider">Description</th>
                          <th className="px-3 py-2 text-center text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-16">Qty</th>
                          <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-28">Unit Rate</th>
                          {version === "v2" && (
                            <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-28">NETT</th>
                          )}
                          <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-32">Amount</th>
                          <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-36">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-secondary-100">
                        {invoiceData.items.map((item: any, index: number) => {
                          const isEditing = editingItemId === item.id;
                          const itemData = isEditing && editingItem ? editingItem : item;
                          const isFee = item.inv_item_type === "epp_fee" || item.description?.includes("Processing Fee");
                          const isPackage = !!item.is_a_package;

                          return (
                            <tr
                              key={item.id || index}
                              className={`${
                                isEditing
                                  ? "bg-primary-50/30"
                                  : isFee
                                    ? "bg-blue-50/30 hover:bg-blue-50/50"
                                    : isPackage
                                      ? "bg-emerald-50/20 hover:bg-emerald-50/40"
                                      : "hover:bg-secondary-50/70"
                              } transition-colors`}
                            >
                              <td className="px-3 py-2 align-top">
                                {isEditing ? (
                                  isPackage ? (
                                    <div className="space-y-1">
                                      <div
                                        className="text-xs font-semibold leading-snug whitespace-pre-wrap text-secondary-700 bg-secondary-50 border border-secondary-200 rounded px-2 py-1.5"
                                        dangerouslySetInnerHTML={{ __html: (item.description || 'N/A').replace(/\n/g, '<br />') }}
                                      />
                                      <p className="text-[10px] font-medium text-amber-600 flex items-center gap-1">
                                        <Package className="w-3 h-3 shrink-0" />
                                        Description locked — use &ldquo;Swap Pkg&rdquo; to switch
                                      </p>
                                    </div>
                                  ) : (
                                    <textarea
                                      rows={2}
                                      value={itemData.description}
                                      onChange={(e) => handleItemFieldChange("description", e.target.value)}
                                      className="w-full py-1 px-2 rounded border border-primary-300 bg-white text-xs font-medium outline-none resize-y"
                                    />
                                  )
                                ) : (
                                  <div>
                                    <div
                                      className={`text-xs font-semibold leading-snug whitespace-pre-wrap ${isFee ? "text-blue-700" : "text-secondary-900"}`}
                                      dangerouslySetInnerHTML={{ __html: (item.description || 'N/A').replace(/\n/g, '<br />') }}
                                    />
                                    {(item.inv_item_type || isPackage) && (
                                      <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                        {item.inv_item_type && (
                                          <span className="text-[10px] font-semibold text-secondary-400 uppercase">{item.inv_item_type}</span>
                                        )}
                                        {isPackage && (
                                          <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded uppercase inline-flex items-center gap-0.5">
                                            <Package className="w-2.5 h-2.5" /> Package
                                          </span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 text-center align-top">
                                {isEditing ? (
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={itemData.qty}
                                    onChange={(e) => handleItemFieldChange("qty", e.target.value)}
                                    className="w-14 h-7 border border-primary-300 bg-white rounded text-xs text-center font-bold"
                                  />
                                ) : (
                                  <span className="font-medium text-secondary-700 font-mono">{item.qty || 0}</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right align-top">
                                {isEditing ? (
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={itemData.unit_price}
                                    onChange={(e) => handleItemFieldChange("unit_price", e.target.value)}
                                    className="w-24 h-7 px-1.5 border border-primary-300 bg-white rounded text-xs text-right font-mono"
                                  />
                                ) : (
                                  <span className="font-medium text-secondary-600 font-mono">
                                    {item.unit_rate ? parseFloat(item.unit_rate).toLocaleString('en-US', { minimumFractionDigits: 2 }) : (item.unit_price ? parseFloat(item.unit_price).toLocaleString('en-US', { minimumFractionDigits: 2 }) : '0.00')}
                                  </span>
                                )}
                              </td>
                              {version === "v2" && (
                                <td className="px-3 py-2 text-right align-top">
                                  {item.pkg_nett_price != null ? (
                                    <span className="font-medium text-secondary-500 font-mono" title="Package NETT">
                                      {parseFloat(item.pkg_nett_price).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                  ) : (
                                    <span className="text-secondary-300 font-mono">—</span>
                                  )}
                                </td>
                              )}
                              <td className="px-3 py-2 text-right align-top font-bold text-secondary-900 font-mono">
                                {parseFloat(itemData.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                              </td>
                              <td className="px-3 py-2 text-right align-top">
                                <div className="flex items-center justify-end gap-1">
                                  {isEditing ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={handleSaveItem}
                                        disabled={savingItem}
                                        className="px-2 py-1 bg-primary-600 hover:bg-primary-700 text-white rounded text-[11px] font-bold flex items-center gap-1 transition-colors"
                                      >
                                        {savingItem ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                                        Save
                                      </button>
                                      <button
                                        type="button"
                                        onClick={cancelEditingItem}
                                        className="px-2 py-1 border border-secondary-300 bg-white hover:bg-secondary-50 rounded text-[11px] font-medium text-secondary-600 transition-colors"
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    version === "v2" && !isFee && (
                                      <>
                                        {isPackage && (
                                          <button
                                            type="button"
                                            onClick={() => openChangePkg(item)}
                                            title="Change Package"
                                            className="flex items-center gap-1 px-1.5 py-1 text-[10px] font-bold uppercase text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded transition-colors"
                                          >
                                            <RefreshCw className="w-3 h-3" />
                                            Swap Pkg
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => startEditingItem(item)}
                                          title="Edit item"
                                          className="p-1 text-secondary-500 hover:text-primary-600 rounded hover:bg-primary-50 transition-colors"
                                        >
                                          <Edit2 className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteItem(item.id)}
                                          disabled={deletingItemId === item.id}
                                          title="Delete item"
                                          className="p-1 text-secondary-500 hover:text-red-600 rounded hover:bg-red-50 transition-colors disabled:opacity-50"
                                        >
                                          {deletingItemId === item.id ? (
                                            <Loader2 className="w-3.5 h-3.5 animate-spin text-red-600" />
                                          ) : (
                                            <Trash2 className="w-3.5 h-3.5" />
                                          )}
                                        </button>
                                      </>
                                    )
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-secondary-50/80 border-t border-secondary-200">
                          <td colSpan={version === "v2" ? 4 : 3} className="px-3 py-2.5 text-right font-bold uppercase tracking-wider text-secondary-500 text-[11px]">
                            Total Amount
                          </td>
                          <td className="px-3 py-2.5 text-right font-black text-sm font-mono text-secondary-900">
                            RM {totalAmountNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td></td>
                        </tr>
                      </tfoot>
                    </table>
                  ) : (
                    <div className="py-8 text-center text-xs text-secondary-400">
                      No line items defined
                    </div>
                  )}
                </div>
              </div>

              {/* B. Linked Payments Section */}
              <div className="rounded-lg border border-secondary-200 overflow-hidden">
                <div className="px-3.5 py-2 bg-secondary-50/80 border-b border-secondary-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CreditCard className="w-3.5 h-3.5 text-secondary-500" />
                    <h3 className="text-xs font-bold text-secondary-800 uppercase tracking-wider">Linked Payments</h3>
                    <span className="px-1.5 py-0.5 rounded bg-secondary-200/70 text-secondary-700 text-[10px] font-bold">
                      {invoiceData?.linked_payments?.length || 0}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-xs font-bold font-mono text-green-600">
                      Paid: RM {totalPaidNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs">
                      <span className="text-secondary-500 font-medium">Unpaid:</span>
                      {balanceDueNum > 0.01 ? (
                        <span className="rounded-md bg-red-600 px-2 py-0.5 text-xs font-bold font-mono text-white">
                          RM {balanceDueNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      ) : (
                        <span className="text-xs font-bold font-mono text-green-600">
                          RM 0.00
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
                        <Calculator className="w-3 h-3 text-primary-600" />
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
                                ? new Date(payment.payment_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                                : 'N/A'}
                            </td>
                            <td className="px-3 py-2">
                              <span className="px-2 py-0.5 bg-secondary-100 text-secondary-700 rounded text-[11px] font-semibold capitalize">
                                {payment.payment_method_v2 || payment.payment_method || 'Entry'}
                              </span>
                              {payment.epp_type && (
                                <span className="ml-1.5 text-[11px] text-secondary-500">({payment.epp_type})</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-secondary-600">
                              <span>{payment.issuer_bank || payment.terminal || '—'}</span>
                              {payment.epp_month && (
                                <span className="ml-1.5 text-secondary-400">• {payment.epp_month} mo</span>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              <PaymentAttachmentThumbnails
                                attachments={payment.attachment}
                                onPreview={setAttachmentLightbox}
                                paymentLabel={{
                                  title: `RM ${parseFloat(payment.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                                  subtitle: [
                                    payment.payment_date
                                      ? new Date(payment.payment_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                                      : null,
                                    payment.payment_method_v2 || payment.payment_method,
                                    payment.issuer_bank || payment.terminal,
                                  ].filter(Boolean).join(' • '),
                                }}
                              />
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-green-600 whitespace-nowrap">
                              RM {parseFloat(payment.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="py-6 text-xs text-secondary-400 text-center">
                    No payments recorded
                  </div>
                )}
              </div>
            </main>
          </div>
        )}

        {/* ================================================================ */}
        {/* Change Package Modal                                              */}
        {/* ================================================================ */}
        {changePkgItemId !== null && (
          <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 backdrop-blur-sm p-3">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col border border-secondary-200 overflow-hidden">
              {/* Modal Header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-secondary-200 bg-gradient-to-r from-emerald-50 to-white">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-1.5 bg-emerald-100 rounded-md shrink-0">
                    <RefreshCw className="w-4 h-4 text-emerald-600" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-secondary-900">Change Package</h3>
                    <p className="text-[11px] text-secondary-500 truncate max-w-[460px]">{changePkgItemName}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeChangePkg}
                  className="p-1.5 hover:bg-secondary-100 rounded-md transition-colors text-secondary-400 hover:text-secondary-900"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Filter Row */}
              <div className="p-3 border-b border-secondary-200 bg-secondary-50/60">
                <div className="grid grid-cols-2 md:grid-cols-12 gap-2.5 items-end">
                  <div className="md:col-span-3">
                    <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Package Name</label>
                    <input
                      type="text"
                      value={pkgFilter.search}
                      onChange={(e) => setPkgFilter(f => ({ ...f, search: e.target.value }))}
                      onKeyDown={(e) => e.key === "Enter" && handleSearchPackages()}
                      placeholder="e.g. 10kW Residential"
                      className="w-full h-8 px-2.5 rounded border border-secondary-200 bg-white focus:border-emerald-500 text-xs font-medium outline-none"
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Panel (Watt/Model)</label>
                    <input
                      type="text"
                      value={pkgFilter.panel_watt}
                      onChange={(e) => setPkgFilter(f => ({ ...f, panel_watt: e.target.value }))}
                      onKeyDown={(e) => e.key === "Enter" && handleSearchPackages()}
                      placeholder="e.g. 550, Jinko"
                      className="w-full h-8 px-2.5 rounded border border-secondary-200 bg-white focus:border-emerald-500 text-xs font-medium outline-none"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">No. Panels</label>
                    <input
                      type="number"
                      value={pkgFilter.panel_qty}
                      onChange={(e) => setPkgFilter(f => ({ ...f, panel_qty: e.target.value }))}
                      onKeyDown={(e) => e.key === "Enter" && handleSearchPackages()}
                      placeholder="e.g. 20"
                      className="w-full h-8 px-2.5 rounded border border-secondary-200 bg-white focus:border-emerald-500 text-xs font-medium outline-none"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="text-[10px] font-bold text-secondary-500 uppercase block mb-1">Type</label>
                    <select
                      value={pkgFilter.type}
                      onChange={(e) => setPkgFilter(f => ({ ...f, type: e.target.value }))}
                      className="w-full h-8 px-2 rounded border border-secondary-200 bg-white focus:border-emerald-500 text-xs outline-none"
                    >
                      <option value="all">All Types</option>
                      <option value="Residential">Residential</option>
                      <option value="Tariff B&D">Tariff B&amp;D Low Voltage</option>
                      <option value="Special / Roadshow">Special / Roadshow</option>
                    </select>
                  </div>
                  <div className="col-span-2 md:col-span-2">
                    <button
                      type="button"
                      onClick={handleSearchPackages}
                      disabled={pkgSearching}
                      className="w-full h-8 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                    >
                      {pkgSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                      Search
                    </button>
                  </div>
                </div>
              </div>

              {/* Results Table */}
              <div className="flex-1 overflow-auto">
                {pkgSearching ? (
                  <div className="flex items-center justify-center py-12">
                    <Loader2 className="w-5 h-5 animate-spin text-emerald-500" />
                    <span className="ml-2.5 text-xs text-secondary-500">Searching packages...</span>
                  </div>
                ) : !pkgSearched ? (
                  <div className="py-12 text-center">
                    <Package className="w-8 h-8 mx-auto text-secondary-200 mb-2" />
                    <p className="text-xs font-semibold text-secondary-400">Use filters above and click Search</p>
                    <p className="text-[11px] text-secondary-300 mt-0.5">Leave all filters empty to browse all packages</p>
                  </div>
                ) : pkgResults.length === 0 ? (
                  <div className="py-12 text-center">
                    <Package className="w-8 h-8 mx-auto text-secondary-200 mb-2" />
                    <p className="text-xs font-semibold text-secondary-400">No packages found</p>
                    <p className="text-[11px] text-secondary-300 mt-0.5">Try adjusting your filters</p>
                  </div>
                ) : (
                  <table className="w-full border-collapse text-xs">
                    <thead className="sticky top-0 z-10">
                      <tr className="border-b border-secondary-200 bg-secondary-50">
                        <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider">Package Name</th>
                        <th className="px-3 py-2 text-left text-[10px] font-bold text-secondary-500 uppercase tracking-wider">Panel</th>
                        <th className="px-3 py-2 text-center text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-16">Panels</th>
                        <th className="px-3 py-2 text-center text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-24">Type</th>
                        <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-28">Price (RM)</th>
                        <th className="px-3 py-2 text-right text-[10px] font-bold text-secondary-500 uppercase tracking-wider w-24">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-secondary-100">
                      {pkgResults.map((pkg) => (
                        <tr key={pkg.id} className="hover:bg-emerald-50/30 transition-colors">
                          <td className="px-3 py-2">
                            <div className="font-semibold text-secondary-900">{pkg.package_name}</div>
                            {pkg.invoice_desc && (
                              <div className="text-[11px] text-secondary-400 mt-0.5 line-clamp-1">{pkg.invoice_desc}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-secondary-700 font-medium">{pkg.panel || '—'}</td>
                          <td className="px-3 py-2 text-center font-mono font-bold text-secondary-700">{pkg.panel_qty ?? '—'}</td>
                          <td className="px-3 py-2 text-center">
                            <span className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border ${
                              pkg.type === 'residential' ? 'text-blue-700 bg-blue-50 border-blue-200' :
                              pkg.type === 'tariff_b' ? 'text-purple-700 bg-purple-50 border-purple-200' :
                              pkg.type === 'tariff_d' ? 'text-orange-700 bg-orange-50 border-orange-200' :
                              'text-secondary-600 bg-secondary-50 border-secondary-200'
                            }`}>
                              {pkg.type || 'N/A'}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-bold font-mono text-secondary-900">
                            {pkg.price ? parseFloat(pkg.price).toLocaleString('en-US', { minimumFractionDigits: 2 }) : '—'}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => handleSelectPackage(pkg)}
                              disabled={!!switchingPkgId}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-bold uppercase flex items-center gap-1 ml-auto transition-colors disabled:opacity-50"
                            >
                              {switchingPkgId === pkg.bubble_id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Check className="w-3 h-3" />
                              )}
                              Select
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-4 py-2.5 border-t border-secondary-200 bg-secondary-50/60 flex items-center justify-between">
                <span className="text-[11px] text-secondary-500">
                  {pkgSearched && !pkgSearching && `${pkgResults.length} package${pkgResults.length !== 1 ? 's' : ''} found`}
                </span>
                <button
                  type="button"
                  onClick={closeChangePkg}
                  className="px-3 py-1.5 text-xs font-semibold text-secondary-600 hover:bg-secondary-200/60 rounded transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        <PaymentAttachmentLightbox
          payload={attachmentLightbox}
          onClose={() => setAttachmentLightbox(null)}
        />

        <InvoiceEditRequestDrawer
          requestBubbleId={reviewingRequestId}
          onClose={() => setReviewingRequestId(null)}
          onActionComplete={async () => {
            setRequestsRefreshKey((k) => k + 1);
            setHistoryRefreshKey((k) => k + 1);
            if (invoiceData?.id) {
              try {
                const updated = await getInvoiceDetails(invoiceData.id, version);
                if (updated) setInvoiceData(updated);
              } catch (err) {
                console.error("Failed to refresh invoice details after edit request action:", err);
              }
            }
            router.refresh();
          }}
        />
      </div>
    </div>
  );
}
