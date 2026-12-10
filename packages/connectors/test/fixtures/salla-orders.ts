/** SYNTHETIC Salla order, shaped after docs.salla.dev orders/list.md (List Orders example response). */
export function sallaOrder(id: number, over: Record<string, unknown> = {}) {
  return {
    id, external_reference_id: null, reference_id: 900000 + id,
    urls: { customer: `https://store.example.test/account/orders/${id}`, admin: `https://admin.example.test/orders/order/${id}` },
    total: { amount: 100, currency: "SAR" },
    exchange_rate: { base_currency: "SAR", exchange_currency: "SAR", rate: "1.00000000" },
    scope_exchange_rate: null,
    date: { date: "2026-01-01 10:00:00.000000", timezone_type: 3, timezone: "Asia/Riyadh" },
    source: "store",
    status: { id: 1, name: "قيد التنفيذ", slug: "in_progress", customized: { id: 2, name: "قيد التنفيذ" } },
    draft: false, read: true, can_cancel: false, can_reorder: false, payment_method: "credit_card",
    payment_methods: [{ amount: "100.00", payment_method: "credit_card", transaction_reference: "TESTTXN0001" }],
    payment_actions: {
      refund_action: {
        refunded_transactions: [], pending_refund_amount: null, has_refund_amount: false,
        paid_amount: { amount: 100, currency: "SAR" }, refund_amount: { amount: 0, currency: "SAR" },
      },
    },
    items: [{ name: "Test Product", quantity: 1, thumbnail: "https://cdn.example.test/p.png" }],
    customer: {
      id: 77, full_name: "Test Customer", first_name: "Test", last_name: "Customer", mobile: 500000000, mobile_code: "+966",
      email: "customer@example.test", gender: "female", birthday: { date: "1990-01-01 00:00:00.000000", timezone_type: 3, timezone: "Asia/Riyadh" },
      city: "Test City", country: "Test Country", avatar: "https://cdn.example.test/avatar.png",
    },
    ...over,
  };
}

/** One List Orders page as Salla returns it. */
export function sallaPage(data: unknown[], page: number, totalPages: number, total: number) {
  return {
    status: 200, success: true, data,
    pagination: { count: data.length, total, perPage: 30, currentPage: page, totalPages, links: page < totalPages ? { next: `https://api.example.test/orders?page=${page + 1}` } : {} },
  };
}
