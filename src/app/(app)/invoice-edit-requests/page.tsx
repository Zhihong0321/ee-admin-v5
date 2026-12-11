import { getInvoiceEditRequests } from "./actions";
import InvoiceEditRequestsClient from "./invoice-edit-requests-client";

export const dynamic = "force-dynamic";

export default async function InvoiceEditRequestsPage() {
  const initial = await getInvoiceEditRequests({
    status: "pending",
    page: 1,
    pageSize: 30,
  });

  return (
    <InvoiceEditRequestsClient
      initialRows={initial.rows}
      initialCounts={initial.counts}
      initialTotal={initial.total}
      initialPageSize={initial.pageSize}
      initialError={initial.success ? undefined : initial.error}
    />
  );
}
