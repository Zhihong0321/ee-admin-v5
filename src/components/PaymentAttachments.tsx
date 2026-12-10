"use client";

import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export interface LightboxPayload {
  urls: string[];
  initialIndex: number;
  title?: string;
  subtitle?: string;
}

/** Normalize string / string[] attachment fields into clean absolute/relative URLs. */
export function normalizeAttachmentUrls(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : raw != null ? [raw] : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    out.push(trimmed.startsWith("//") ? `https:${trimmed}` : trimmed);
  }
  return out;
}

function isPdfUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return /\.pdf(\?|$)/i.test(lower) || lower.includes("application/pdf");
}

interface PaymentAttachmentThumbnailsProps {
  attachments: unknown;
  onPreview: (payload: LightboxPayload) => void;
  paymentLabel?: {
    title?: string;
    subtitle?: string;
  };
}

/** Compact clickable attachment thumbnails for a payment row. */
export function PaymentAttachmentThumbnails({
  attachments,
  onPreview,
  paymentLabel,
}: PaymentAttachmentThumbnailsProps) {
  const urls = normalizeAttachmentUrls(attachments);
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({});

  if (urls.length === 0) {
    return <span className="text-[11px] text-secondary-300">—</span>;
  }

  const visible = urls.slice(0, 3);
  const extraCount = urls.length - visible.length;

  const openAt = (idx: number) => {
    onPreview({
      urls,
      initialIndex: idx,
      title: paymentLabel?.title,
      subtitle: paymentLabel?.subtitle,
    });
  };

  return (
    <div className="flex items-center gap-1.5">
      {visible.map((url, idx) => {
        const showAsDoc = isPdfUrl(url) || Boolean(failedUrls[url]);
        if (showAsDoc) {
          return (
            <button
              key={`${url}-${idx}`}
              type="button"
              onClick={() => openAt(idx)}
              title="Click to preview document"
              className="w-10 h-10 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-red-600 flex flex-col items-center justify-center shrink-0 transition-colors"
            >
              <FileText className="w-3.5 h-3.5" />
              <span className="text-[9px] font-bold uppercase leading-none mt-0.5">
                {isPdfUrl(url) ? "PDF" : "Doc"}
              </span>
            </button>
          );
        }

        return (
          <button
            key={`${url}-${idx}`}
            type="button"
            onClick={() => openAt(idx)}
            title="Click to enlarge"
            className="w-10 h-10 rounded-md border border-secondary-200 overflow-hidden bg-secondary-100 relative group shrink-0 cursor-zoom-in hover:border-primary-400 transition-colors"
          >
            <img
              src={url}
              alt="Payment proof"
              loading="lazy"
              className="w-full h-full object-cover"
              onError={() =>
                setFailedUrls((prev) => ({ ...prev, [url]: true }))
              }
            />
            <span className="absolute inset-0 bg-black/0 group-hover:bg-black/35 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all">
              <ZoomIn className="w-3.5 h-3.5 text-white drop-shadow" />
            </span>
          </button>
        );
      })}

      {extraCount > 0 && (
        <button
          type="button"
          onClick={() => openAt(3)}
          title={`View ${extraCount} more attachment${extraCount > 1 ? "s" : ""}`}
          className="h-10 px-2 rounded-md border border-secondary-200 bg-secondary-50 hover:bg-secondary-100 text-[11px] font-bold text-secondary-700 shrink-0 transition-colors"
        >
          +{extraCount}
        </button>
      )}
    </div>
  );
}

interface PaymentAttachmentLightboxProps {
  payload: LightboxPayload | null;
  onClose: () => void;
}

/** Full-screen click-to-enlarge viewer with zoom, rotation, multi-file nav, and PDF fallback. */
export function PaymentAttachmentLightbox({
  payload,
  onClose,
}: PaymentAttachmentLightboxProps) {
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    if (!payload) return;
    const bounded = Math.min(
      Math.max(0, payload.initialIndex),
      Math.max(0, payload.urls.length - 1)
    );
    setIndex(bounded);
    setZoom(1);
    setRotation(0);
    setImgError(false);
  }, [payload]);

  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setImgError(false);
  }, [index]);

  const total = payload?.urls.length ?? 0;

  useEffect(() => {
    if (!payload || total === 0) return;

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (total > 1 && e.key === "ArrowLeft") {
        e.preventDefault();
        setIndex((i) => (i - 1 + total) % total);
      } else if (total > 1 && e.key === "ArrowRight") {
        e.preventDefault();
        setIndex((i) => (i + 1) % total);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)));
      } else if (e.key === "-") {
        e.preventDefault();
        setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)));
      } else if (e.key === "0") {
        e.preventDefault();
        setZoom(1);
        setRotation(0);
      }
    };

    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [payload, total, onClose]);

  if (!payload || total === 0) return null;

  const currentUrl = payload.urls[index] ?? payload.urls[0];
  const showPdfFrame = isPdfUrl(currentUrl) || imgError;

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/85 backdrop-blur-sm flex flex-col"
      onClick={onClose}
    >
      {/* Top Bar */}
      <div
        className="px-4 py-2.5 bg-black/60 border-b border-white/10 flex flex-wrap items-center justify-between gap-3 text-white shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {payload.title && (
            <span className="text-sm font-bold text-white truncate">
              {payload.title}
            </span>
          )}
          {payload.subtitle && (
            <span className="text-xs text-white/70 truncate">
              {payload.subtitle}
            </span>
          )}
          {total > 1 && (
            <span className="px-2 py-0.5 rounded-full bg-white/15 text-[11px] font-mono font-semibold text-white shrink-0">
              {index + 1} / {total}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!showPdfFrame && (
            <>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.25).toFixed(2)))}
                title="Zoom out (-)"
                className="h-8 w-8 flex items-center justify-center rounded-md bg-white/10 hover:bg-white/20 text-white transition-colors"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom(1);
                  setRotation(0);
                }}
                title="Reset zoom & rotation (0)"
                className="h-8 px-2 rounded-md bg-white/10 hover:bg-white/20 text-xs font-mono font-semibold text-white transition-colors"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
                title="Zoom in (+)"
                className="h-8 w-8 flex items-center justify-center rounded-md bg-white/10 hover:bg-white/20 text-white transition-colors"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                title="Rotate 90°"
                className="h-8 w-8 flex items-center justify-center rounded-md bg-white/10 hover:bg-white/20 text-white transition-colors"
              >
                <RotateCw className="w-4 h-4" />
              </button>
            </>
          )}
          <a
            href={currentUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open in new tab"
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-md bg-white/10 hover:bg-white/20 text-xs font-medium text-white transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Open</span>
          </a>
          <a
            href={currentUrl}
            download
            title="Download"
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-md bg-white/10 hover:bg-white/20 text-xs font-medium text-white transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Download</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            title="Close (Esc)"
            className="h-8 w-8 flex items-center justify-center rounded-md bg-white/15 hover:bg-white/25 text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Viewer */}
      <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center p-4 relative">
        {total > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i - 1 + total) % total);
              }}
              title="Previous (←)"
              className="fixed left-4 top-1/2 -translate-y-1/2 z-10 h-10 w-10 rounded-full bg-black/60 hover:bg-black/80 border border-white/20 text-white flex items-center justify-center shadow-lg transition-colors"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIndex((i) => (i + 1) % total);
              }}
              title="Next (→)"
              className="fixed right-4 top-1/2 -translate-y-1/2 z-10 h-10 w-10 rounded-full bg-black/60 hover:bg-black/80 border border-white/20 text-white flex items-center justify-center shadow-lg transition-colors"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </>
        )}

        {showPdfFrame ? (
          <iframe
            src={currentUrl}
            title="Payment attachment"
            onClick={(e) => e.stopPropagation()}
            className="w-[92vw] max-w-5xl h-[82vh] bg-white rounded-lg shadow-2xl border border-white/10"
          />
        ) : (
          <img
            src={currentUrl}
            alt="Payment attachment"
            onClick={(e) => {
              e.stopPropagation();
              setZoom((z) => (z === 1 ? 1.75 : 1));
            }}
            onError={() => setImgError(true)}
            style={{ transform: `scale(${zoom}) rotate(${rotation}deg)` }}
            className="max-h-[82vh] max-w-[90vw] object-contain rounded shadow-2xl transition-transform duration-150 cursor-zoom-in select-none"
          />
        )}
      </div>
    </div>
  );
}
