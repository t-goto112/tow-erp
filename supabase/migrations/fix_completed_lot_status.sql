-- Run after restore_loss.sql. Safe to re-run.
BEGIN;
LOCK TABLE public.lots, public.orders, public.lot_processes, public.processes IN SHARE ROW EXCLUSIVE MODE;
CREATE OR REPLACE FUNCTION public.sync_routing_status(p_lot_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE v_lot public.lots%ROWTYPE; v_order uuid; v_all boolean; v_any boolean; v_has_wip boolean; v_order_status text;
BEGIN
  PERFORM public.loss_require_editor('routing_work');
  SELECT * INTO v_lot FROM public.lots WHERE id=p_lot_id FOR UPDATE;
  IF NOT FOUND OR v_lot.status='cancelled' THEN RETURN; END IF;
  v_order:=(to_jsonb(v_lot)->>'order_id')::uuid;
  IF v_order IS NULL THEN SELECT order_id INTO v_order FROM public.order_items WHERE id=v_lot.order_item_id; END IF;
  SELECT status INTO v_order_status FROM public.orders WHERE id=v_order FOR UPDATE;
  SELECT count(*)>0 AND bool_and(lp.status='completed'),bool_or(lp.status IN ('in_progress','completed')),bool_or(coalesce(lp.input_quantity,0)-coalesce(lp.completed_quantity,0)-coalesce(lp.loss_qty,0)>0)
    INTO v_all,v_any,v_has_wip FROM public.lot_processes lp JOIN public.processes p ON p.id=lp.process_id
    WHERE lp.lot_id=p_lot_id AND p.is_active;
  IF NOT coalesce(v_has_wip,false) AND (v_all OR (v_order_status='completed' AND v_any IS NOT NULL)) THEN
    UPDATE public.lots SET status='completed' WHERE id=p_lot_id;
  ELSIF v_any OR v_has_wip THEN
    UPDATE public.lots SET status='in_progress' WHERE id=p_lot_id AND status IN ('created','pending','completed');
    UPDATE public.orders SET status='in_progress' WHERE id=v_order AND status IN ('pending','created','completed')
      AND EXISTS(SELECT 1 FROM public.order_items WHERE order_id=v_order AND coalesce(shipped_quantity,0)<quantity);
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.sync_routing_status(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sync_routing_status(uuid) TO authenticated;


-- Only the four inspected lots; no quantities, process rows or orders are edited.
UPDATE public.lots l SET status='completed'
WHERE l.id IN (
 'd0f45374-703a-4e03-baf4-d9678a549bd2'::uuid,
 '6939bdbd-3a93-4488-9984-61a7b2426220'::uuid,
 'b326267a-ea4c-4c42-84ea-34c1e6d9665c'::uuid,
 'e088d4a0-5292-4a24-b1ed-bb381ce5d761'::uuid
)
AND l.status='in_progress'
AND EXISTS(SELECT 1 FROM public.orders o WHERE o.id=l.order_id AND o.status='completed')
AND EXISTS(SELECT 1 FROM public.lot_processes lp JOIN public.processes p ON p.id=lp.process_id WHERE lp.lot_id=l.id AND p.is_active)
AND NOT EXISTS(SELECT 1 FROM public.lot_processes lp JOIN public.processes p ON p.id=lp.process_id
 WHERE lp.lot_id=l.id AND p.is_active AND coalesce(lp.input_quantity,0)-coalesce(lp.completed_quantity,0)-coalesce(lp.loss_qty,0)>0)
RETURNING l.id,l.lot_number,l.status;

COMMIT;

SELECT id,lot_number,status FROM public.lots WHERE id IN (
 'd0f45374-703a-4e03-baf4-d9678a549bd2'::uuid,
 '6939bdbd-3a93-4488-9984-61a7b2426220'::uuid,
 'b326267a-ea4c-4c42-84ea-34c1e6d9665c'::uuid,
 'e088d4a0-5292-4a24-b1ed-bb381ce5d761'::uuid
) ORDER BY lot_number;
