import { Inter } from "next/font/google";
import "../globals.css";
import { Sidebar } from "@/components/Sidebar";
import { getUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await getUser();
  const hasEditRequestAccess = Boolean(
    user &&
      (user.role === "owner" ||
        user.isAdmin === true ||
        (user.tags || []).some((t) => ["admin", "finance"].includes(t.toLowerCase())))
  );

  let pendingEditRequestsCount = 0;
  if (hasEditRequestAccess) {
    try {
      const res = await db.execute(
        sql`SELECT COUNT(*)::int AS cnt FROM invoice_edit_request WHERE status = 'pending'`
      );
      pendingEditRequestsCount = Number(res.rows[0]?.cnt ?? 0) || 0;
    } catch {
      pendingEditRequestsCount = 0;
    }
  }

  return (
    <div className={`${inter.variable} flex min-h-screen bg-secondary-50`}>
      <Sidebar user={user} pendingEditRequestsCount={pendingEditRequestsCount} />
      <main className="flex-1 min-w-0 ml-0 lg:ml-64 p-4 pt-20 sm:p-6 lg:p-8 lg:pt-8">
        {children}
      </main>
    </div>
  );
}
