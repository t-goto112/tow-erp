// Completion is independent of unused zero-quantity process placeholders.
export function isRoutingLotCompleted(lot: {
    status: string;
    orders?: { status: string } | null;
    lot_processes?: { input_quantity: number; completed_quantity: number; loss_qty: number; status: string; processes: { is_active: boolean } | null }[];
}): boolean {
    if (["cancelled", "canceled"].includes(lot.status) || ["cancelled", "canceled"].includes(lot.orders?.status || "")) return false;
    const active = (lot.lot_processes || []).filter(p => p.processes?.is_active);
    if (active.some(p => (p.input_quantity || 0) - (p.completed_quantity || 0) - (p.loss_qty || 0) > 0)) return false;
    if (lot.status === "completed") return true;
    return active.length > 0 && (lot.orders?.status === "completed" || active.every(p => p.status === "completed"));
}
