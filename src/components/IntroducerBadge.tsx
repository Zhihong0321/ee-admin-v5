"use client";

type Introducer = { name?: string | null; phone?: string | null; email?: string | null } | null | undefined;

export default function IntroducerBadge({ introducer, compact = false }: { introducer: Introducer; compact?: boolean }) {
  const primary = introducer?.name?.trim() || introducer?.phone?.trim() || "Not linked";
  const isLinked = Boolean(introducer?.name?.trim() || introducer?.phone?.trim() || introducer?.email?.trim());

  if (compact) {
    if (!isLinked) {
      return (
        <div className="rounded-lg border border-secondary-200 bg-white px-3 py-2 flex items-center justify-between text-xs">
          <span className="text-[10px] font-bold uppercase tracking-wider text-secondary-400">Introducer</span>
          <span className="text-secondary-400 italic">Not linked</span>
        </div>
      );
    }

    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-800 shrink-0">Introducer</span>
          <span className="text-xs font-bold text-secondary-900 truncate" title={primary}>{primary}</span>
        </div>
        {(introducer?.name?.trim() && introducer.phone?.trim()) || introducer?.email?.trim() ? (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-secondary-600">
            {introducer?.name?.trim() && introducer.phone?.trim() ? (
              <span>{introducer.phone}</span>
            ) : null}
            {introducer?.email?.trim() ? (
              <span className="break-all">{introducer.email}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm shadow-sm">
      <span className="shrink-0 font-extrabold uppercase tracking-wide text-amber-900">Introducer</span>
      <span className="font-semibold text-secondary-900">{primary}</span>
      {introducer?.name?.trim() && introducer.phone?.trim() ? (
        <span className="text-secondary-700">{introducer.phone}</span>
      ) : null}
      {introducer?.email?.trim() ? (
        <span className="break-all text-secondary-600">{introducer.email}</span>
      ) : null}
    </div>
  );
}
