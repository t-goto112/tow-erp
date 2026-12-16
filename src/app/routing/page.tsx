"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowLeft, AlertTriangle, Loader2, Check, ClipboardList, Box, Layers } from "lucide-react";
import { showToast } from "@/components/Toast";
import ConfirmDialog from "@/components/ConfirmDialog";
import { useSupabaseData, SupabaseLot, SupabaseLotProcess } from "@/lib/useSupabaseData";
import { moveForward, registerWip, moveBack, moveToInventory, shipAndInvoice, restoreLoss, confirmLoss as confirmLossService } from "@/lib/services/routingService";

import { isRoutingLotCompleted } from "@/lib/routingLotStatus";

export default function RoutingPage() {
    const { lots, productGroups, inventory, processes, subcontractors, warehouses, processRates, loading: dataLoading, profile, refresh } = useSupabaseData();
    const router = useRouter();
    const canEdit = profile?.role === 'admin' || (profile?.permissions?.routing?.edit === true);

    // 閲覧権限がない場合はアクセスブロック
    useEffect(() => {
        if (!dataLoading && profile && profile.role !== 'admin' && profile.permissions?.routing?.view === false) {
            router.replace("/");
        }
    }, [dataLoading, profile, router]);

    const [lotTab, setLotTab] = useState<"wip" | "completed">("wip");
    const [selectedLotId, setSelectedLotId] = useState("");
    const [selectedProcessId, setSelectedProcessId] = useState("");

    // 次工程
    const [fwdQty, setFwdQty] = useState("");
    const [fwdDeliveryDate, setFwdDeliveryDate] = useState("");
    const [fwdDueDate, setFwdDueDate] = useState("");
    const [fwdCompletionDate, setFwdCompletionDate] = useState("");
    const [fwdOverride, setFwdOverride] = useState("");
    const [fwdNextSub, setFwdNextSub] = useState("");

    // 仕掛登録 (V7)
    const [wipQty, setWipQty] = useState("");
    const [wipDeliveryDate, setWipDeliveryDate] = useState("");
    const [wipDueDate, setWipDueDate] = useState("");
    const [wipSub, setWipSub] = useState("");
    const [wipOverride, setWipOverride] = useState("");

    // 差戻し
    const [backQty, setBackQty] = useState("");
    const [backDate, setBackDate] = useState("");
    const [backDueDate, setBackDueDate] = useState("");
    const [backPrevSub, setBackPrevSub] = useState("");

    const [showConfirmLoss, setShowConfirmLoss] = useState(false);
    const [loading, setLoading] = useState(false);
    const [restoreQty, setRestoreQty] = useState("");
    const [showRestoreLoss, setShowRestoreLoss] = useState(false);
    const restoreBusy = useRef(false);
    const restoreRequest = useRef<{ key: string; id: string } | null>(null);

    // 最終工程の分岐
    const [shipMode, setShipMode] = useState<"inventory" | "ship" | null>(null);
    const [warehouseName, setWarehouseName] = useState("本社倉庫");

    const activeLots = lots.filter(l =>
        !["cancelled", "canceled"].includes(l.status) &&
        !["cancelled", "canceled"].includes(l.orders?.status || "") &&
        (lotTab === "completed" ? isRoutingLotCompleted(l) : !isRoutingLotCompleted(l))
    );
    const selectedLot = activeLots.find(l => l.id === selectedLotId) || null;
    
    const restoreOnly = selectedLot ? isRoutingLotCompleted(selectedLot) : false;

    // Group lot_processes by process_id + subcontractor_id to handle mismatch
    const lotGroupedProcs = useMemo(() => {
        if (!selectedLot) return [];
        const grouped: Record<string, { id: string; process_id: string; subcontractor_id: string | null; input_quantity: number; completed_quantity: number; loss_qty: number; label: string; records: any[]; group_index: number; part_label: string | null }> = {};
        const rawProcs = (selectedLot.lot_processes || []).filter(p => p.processes?.is_active).sort((a, b) => 
            (a.processes?.group_index || 0) - (b.processes?.group_index || 0) || 
            (a.processes?.sort_order || 0) - (b.processes?.sort_order || 0)
        );

        rawProcs.forEach(p => {
            const key = `${p.process_id}-${p.subcontractor_id}`;
            if (!grouped[key]) {
                grouped[key] = {
                    id: p.id,
                    process_id: p.process_id,
                    subcontractor_id: p.subcontractor_id,
                    input_quantity: p.input_quantity || 0,
                    completed_quantity: p.completed_quantity || 0,
                    loss_qty: p.loss_qty || 0,
                    label: `${p.processes?.name || "不明"} — ${p.subcontractors?.name || "未定"}`,
                    records: [p],
                    group_index: p.processes?.group_index || 0,
                    part_label: (p.processes as any)?.part_label || null
                };
            } else {
                grouped[key].input_quantity += (p.input_quantity || 0);
                grouped[key].completed_quantity += (p.completed_quantity || 0);
                grouped[key].loss_qty += (p.loss_qty || 0);
                grouped[key].records.push(p);
            }
        });
        return Object.values(grouped);
    }, [selectedLot, restoreOnly]);

    // Use a grouping-based selection instead of a single record ID
    const selectedGroup = lotGroupedProcs.find(g => g.id === selectedProcessId) || null;
    const selectedProc = selectedGroup?.records[0] || null; // For templates/metadata
    const selectedProcCurrentQty = selectedGroup ? (selectedGroup.input_quantity - selectedGroup.completed_quantity - selectedGroup.loss_qty) : 0;

    const restoreQuantity = Number(restoreQty);
    const validRestoreQuantity = !!selectedGroup?.subcontractor_id && Number.isSafeInteger(restoreQuantity) && restoreQuantity > 0 && restoreQuantity <= (selectedGroup?.loss_qty || 0);

    useEffect(() => {
        setRestoreQty(selectedGroup?.loss_qty ? String(selectedGroup.loss_qty) : "");
        setShowRestoreLoss(false);
    }, [selectedLotId, selectedProcessId, selectedGroup?.loss_qty]);

    const handleRestoreLoss = async () => {
        if (!canEdit || !selectedLot || !selectedGroup || !validRestoreQuantity || loading || restoreBusy.current) return;
        restoreBusy.current = true;
        setLoading(true);
        try {
            const key = JSON.stringify([selectedLot.id, selectedGroup.id, restoreQuantity]);
            if (restoreRequest.current?.key !== key) {
                restoreRequest.current = { key, id: crypto.randomUUID() };
            }
            await restoreLoss(selectedLot.id, selectedGroup.id, restoreQuantity, restoreRequest.current.id);
            restoreRequest.current = null;
            setLotTab("wip");
            setShowRestoreLoss(false);
            setSelectedProcessId("");
            showToast("success", `${restoreQuantity}個をロスから戻しました`);
            await refresh();
        } catch (e: any) {
            // 応答が途切れた場合も、同じ引数の再送には同じIDを使う。
            showToast("error", e.message || "ロスから戻せませんでした。再度お試しください");
        } finally {
            restoreBusy.current = false;
            setLoading(false);
        }
    };

    const isFirstProcessForWip = selectedProc?.processes?.sort_order === 1;
    const needsWipRegistration = isFirstProcessForWip;

    const orderedTemplates = processes.filter(p => p.product_id === selectedLot?.product_id && p.group_index === selectedProc?.processes?.group_index).sort((a, b) => a.sort_order - b.sort_order);
    const nextTemplate = orderedTemplates.find(p => p.sort_order > (selectedProc?.processes?.sort_order ?? Infinity));
    const prevTemplate = [...orderedTemplates].reverse().find(p => p.sort_order < (selectedProc?.processes?.sort_order ?? -Infinity));

    // 選択中工程の外注先
    const currentProcessSubs = useMemo(() => {
        if (!selectedLot || !selectedProc || !selectedProc.process_id) return [];
        const result: any[] = [];
        const seen = new Set();
        processRates.filter(r => r.process_id === selectedProc.process_id).forEach(r => {
            if (!r.subcontractors || seen.has(r.subcontractor_id)) return;
            seen.add(r.subcontractor_id);
            result.push({ ...r.subcontractors, unitPrice: r.unit_price, id: r.subcontractor_id });
        });
        return result;
    }, [selectedLot, selectedProc, processRates]);

    // 次工程の外注先候補
    const nextProcessSubs = useMemo(() => {
        if (!selectedLot || !selectedProc || !selectedProc.processes) return [];
        const productProcs = processes.filter(p => p.product_id === selectedLot.product_id && p.group_index === selectedProc.processes!.group_index).sort((a, b) => a.sort_order - b.sort_order);
        const nextTpl = productProcs.find(t => t.sort_order > selectedProc.processes!.sort_order);
        if (!nextTpl) return [];
        const result: any[] = [];
        const seen = new Set();
        processRates.filter(r => r.process_id === nextTpl.id).forEach(r => {
            if (!r.subcontractors || seen.has(r.subcontractor_id)) return;
            seen.add(r.subcontractor_id);
            result.push({ ...r.subcontractors, unitPrice: r.unit_price, id: r.subcontractor_id, process_id: nextTpl.id });
        });
        return result;
    }, [selectedLot, selectedProc, processes, processRates]);

    // 前工程の外注先候補
    const prevProcessSubs = useMemo(() => {
        if (!selectedLot || !selectedProc || !selectedProc.processes) return [];
        const productProcs = processes.filter(p => p.product_id === selectedLot.product_id && p.group_index === selectedProc.processes!.group_index).sort((a, b) => b.sort_order - a.sort_order);
        const prevTpl = productProcs.find(t => t.sort_order < selectedProc.processes!.sort_order);
        if (!prevTpl) return [];
        const result: any[] = [];
        const seen = new Set();
        processRates.filter(r => r.process_id === prevTpl.id).forEach(r => {
            if (!r.subcontractors || seen.has(r.subcontractor_id)) return;
            seen.add(r.subcontractor_id);
            result.push({ ...r.subcontractors, unitPrice: r.unit_price, id: r.subcontractor_id, process_id: prevTpl.id });
        });
        return result;
    }, [selectedLot, selectedProc, processes, processRates]);

    const defaultNextSub = nextProcessSubs.length === 1 ? nextProcessSubs[0].name : "";
    const defaultPrevSub = prevProcessSubs.length === 1 ? prevProcessSubs[0].name : "";
    const defaultCurrentSub = currentProcessSubs.length === 1 ? currentProcessSubs[0].name : "";

    // 選択変更時に初期化。再取得でオブジェクトが変わっても編集中の入力は保持する。
    useEffect(() => {
        const today = new Date().toISOString().split("T")[0];
        if (selectedLot) {
            setFwdQty(""); setFwdCompletionDate(today); setFwdDeliveryDate(today); setFwdDueDate(today); setFwdOverride(""); setFwdNextSub("");
            setBackQty(""); setBackDate(today); setBackDueDate(today); setBackPrevSub("");
            setWipQty(selectedLot.total_quantity.toString()); setWipDeliveryDate(today); setWipDueDate(today); setWipSub(""); setWipOverride("");
            setShipMode(null);
            // 外注先が1つしかない場合は固定
            if (defaultNextSub) setFwdNextSub(defaultNextSub);
            if (defaultPrevSub) setBackPrevSub(defaultPrevSub);
            if (defaultCurrentSub) setWipSub(defaultCurrentSub);
        }
    }, [selectedLotId, selectedProcessId, selectedLot?.total_quantity, defaultNextSub, defaultPrevSub, defaultCurrentSub]);

    const handleForward = async () => {
        if (!canEdit || restoreOnly || !selectedLot || !selectedProc || !fwdQty) return;
        
        const nextSubId = fwdNextSub ? nextProcessSubs.find(s => s.name === fwdNextSub)?.id : undefined;
        // 外注先が複数ある場合のバリデーション
        if (nextProcessSubs.length > 1 && !fwdNextSub) {
            showToast("error", "次工程の外注先を選択してください");
            return;
        }

        setLoading(true);
        try {
            await moveForward(selectedLot.id, selectedProc.id, Number(fwdQty), fwdCompletionDate, fwdDeliveryDate, fwdDueDate, nextTemplate?.id, nextSubId, fwdOverride ? Number(fwdOverride) : undefined);
            showToast("success", `${fwdQty}個を次工程へ送りました`);
            setFwdQty("");
            refresh();
        } catch (e: any) {
            showToast("error", e.message || "エラー");
        } finally {
            setLoading(false);
        }
    };

    const handleRegisterWip = async () => {
        if (!canEdit || restoreOnly || !selectedLot || !selectedProc) return;
        if (currentProcessSubs.length > 0 && !wipSub) {
            showToast("error", "外注先を選択してください");
            return;
        }
        setLoading(true);
        try {
            // Find subcontractor ID by name
            const subId = currentProcessSubs.find(s => s.name === wipSub)?.id || '';
            await registerWip(selectedLot.id, selectedProc.id, Number(wipQty), wipDeliveryDate, wipDueDate, subId, wipOverride ? Number(wipOverride) : undefined);
            showToast("success", "仕掛品として登録しました");
            refresh();
        } catch (e: any) {
            showToast("error", e.message || "エラー");
        } finally {
            setLoading(false);
        }
    };

    const handleBack = async () => {
        if (!canEdit || restoreOnly || !selectedLot || !selectedProc || !prevTemplate) return;
        if (!Number.isFinite(Number(backQty)) || Number(backQty) <= 0 || Number(backQty) > selectedProcCurrentQty) {
            showToast("error", `差戻数量は現在数（${selectedProcCurrentQty}個）以下の正の数を入力してください`);
            return;
        }
        
        const subId = prevProcessSubs.find(s => s.name === backPrevSub)?.id;
        // 外注先が複数ある場合のバリデーション
        if (prevProcessSubs.length > 1 && !backPrevSub) {
            showToast("error", "戻り先の外注先を選択してください");
            return;
        }

        setLoading(true);
        try {
            await moveBack(selectedLot.id, selectedProc.id, Number(backQty), backDate, backDueDate, prevTemplate.id, subId);
            showToast("warning", `${backQty}個を前工程へ差戻しました`);
            setBackQty(""); setBackDate(""); setBackDueDate("");
            refresh();
        } catch (e: any) {
            showToast("error", e.message || "エラー");
        } finally {
            setLoading(false);
        }
    };

    const handleMoveToInventory = async () => {
        if (!canEdit || restoreOnly || !selectedLot || !selectedProc) return;
        setLoading(true);
        try {
            await moveToInventory(selectedLot.id, selectedProc.id, Number(fwdQty), warehouseName, fwdCompletionDate, selectedLot.product_id);
            showToast("success", `${fwdQty}個を${warehouseName}へ移動しました`);
            setFwdQty("");
            setShipMode(null);
            refresh();
        } catch (e: any) {
            showToast("error", e.message || "エラー");
        } finally {
            setLoading(false);
        }
    };

    const handleShip = async () => {
        if (!canEdit || restoreOnly || !selectedLot || !selectedProc) return;
        setLoading(true);
        try {
            await shipAndInvoice(selectedLot.id, selectedProc.id, Number(fwdQty), selectedLot.order_id);
            showToast("success", `${fwdQty}個を出荷し、売上を計上しました`);
            setFwdQty("");
            setShipMode(null);
            refresh();
        } catch (e: any) {
            showToast("error", e.message || "エラー");
        } finally {
            setLoading(false);
        }
    };



    const handleConfirmLoss = async () => {
        if (!canEdit || restoreOnly || !selectedLot || !selectedProc) return;
        try {
            const r = await confirmLossService(selectedLot.id, selectedProc.id);
            setShowConfirmLoss(false);
            showToast("success", `${r.lossQty}個をロスとして確定しました`);
            refresh();
        } catch (e: any) {
            showToast("error", e.message || "エラー");
        }
    };

    // グループ内の最終工程か判定
    const isLastProcess = useMemo(() => {
        if (!selectedLot || !selectedProc || !selectedProc.processes) return false;
        const hasNext = processes.some(t => t.product_id === selectedLot.product_id && t.group_index === selectedProc.processes!.group_index && t.sort_order > selectedProc.processes!.sort_order);
        return !hasNext;
    }, [selectedLot, selectedProc, processes]);

    // 次工程への移行が可能か（次工程候補が存在し、完了していないか）
    // 次工程を一つに絞るか、すでに複製されている場合はUIにどう出すか。RoutingPageの現在のUIでは、
    // moveForward の際に fwdNextSub で指定した外注情報に基づき、次工程を自動的に複製/合流するため、
    // 次工程が存在するかは hasNext に依存する。

    if (!dataLoading && profile && profile.role !== 'admin' && profile.permissions?.routing?.view === false) {
        return null;
    }

    return (
        <div className="space-y-5 animate-in fade-in duration-300">
            <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-200 shadow-sm w-fit">
                <button disabled={loading} onClick={() => { if (lotTab !== "wip") { setLotTab("wip"); setSelectedLotId(""); setSelectedProcessId(""); setShowRestoreLoss(false); setShowConfirmLoss(false); } }} className={`px-4 py-1.5 rounded-lg text-sm font-bold transition flex items-center gap-1.5 ${lotTab === "wip" ? "bg-blue-600 text-white shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
                    <Layers size={14} /> 仕掛中
                </button>
                <button disabled={loading} onClick={() => { if (lotTab !== "completed") { setLotTab("completed"); setSelectedLotId(""); setSelectedProcessId(""); setShowRestoreLoss(false); setShowConfirmLoss(false); } }} className={`px-4 py-1.5 rounded-lg text-sm font-bold transition flex items-center gap-1.5 ${lotTab === "completed" ? "bg-blue-600 text-white shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
                    <Box size={14} /> 完成済
                </button>
            </div>
            {/* ロット・工程選択 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">ロット</label>
                    <select value={selectedLotId} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { setSelectedLotId(e.target.value); setSelectedProcessId(""); }}
                        disabled={!canEdit || loading}
                        className={`select-base ${!canEdit ? 'opacity-50 cursor-not-allowed bg-slate-100' : ''}`}>
                        <option value="">{canEdit ? '選択してください' : '閲覧のみ（選択不可）'}</option>
                        {productGroups.map(g => {
                            const groupLots = activeLots.filter(l => l.products?.group_id === g.id);
                            if (groupLots.length === 0) return null;
                            return (
                                <optgroup key={g.id} label={g.name}>
                                    {groupLots.map(l => (
                                        <option key={l.id} value={l.id}>{l.lot_number} — {l.products?.name} ({l.total_quantity}個){isRoutingLotCompleted(l) ? "（ロス復活のみ）" : ""}</option>
                                    ))}
                                </optgroup>
                            );
                        })}
                        {(() => {
                            const unclassifiedLots = activeLots.filter(l => !l.products?.group_id);
                            if (unclassifiedLots.length === 0) return null;
                            return (
                                <optgroup label="未分類">
                                    {unclassifiedLots.map(l => (
                                        <option key={l.id} value={l.id}>{l.lot_number} — {l.products?.name} ({l.total_quantity}個){isRoutingLotCompleted(l) ? "（ロス復活のみ）" : ""}</option>
                                    ))}
                                </optgroup>
                            );
                        })()}
                    </select>
                </div>
                {selectedLot && (
                    <div>
                        <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">工程</label>
                        <select value={selectedProcessId} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSelectedProcessId(e.target.value)}
                            disabled={loading} className="select-base">
                            <option value="">選択してください</option>
                            {Object.entries(
                                lotGroupedProcs.reduce((acc, g) => {
                                    const groupName = g.group_index === 0 ? "メイン工程" : (g.part_label || `パーツ工程 (グループ ${g.group_index})`);
                                    if (!acc[groupName]) acc[groupName] = [];
                                    acc[groupName].push(g);
                                    return acc;
                                }, {} as Record<string, typeof lotGroupedProcs>)
                            ).map(([groupName, procs]) => (
                                <optgroup key={groupName} label={groupName}>
                                    {procs.map((g) => (
                                        <option key={g.id} value={g.id}>
                                            {g.label} (現在:{g.input_quantity - g.completed_quantity - g.loss_qty})
                                        </option>
                                    ))}
                                </optgroup>
                            ))}
                        </select>
                    </div>
                )}
            </div>

            {!restoreOnly && selectedProc && (needsWipRegistration || (isFirstProcessForWip && selectedProcCurrentQty > 0)) && (
                <div className="bg-white rounded-2xl border border-blue-100 shadow-sm p-4 md:p-6 space-y-4 animate-in slide-in-from-top-4 duration-500">
                    <div className="flex items-center gap-3 border-b border-blue-50 pb-4">
                        <div className="bg-blue-600 p-2 rounded-lg text-white"><Loader2 className="w-5 h-5" /></div>
                        <div>
                            <h3 className="font-black text-slate-800 tracking-tight">工程の仕掛登録 (投入)</h3>
                            <p className="text-xs text-slate-400 font-bold uppercase tracking-wider">Register WIP - {selectedProc.processes?.name}</p>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4">
                        <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">追加投入数量</label><input type="number" value={wipQty} onChange={e => setWipQty(e.target.value)} className="input-base" /></div>
                        <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">受注日 (参考)</label><input type="date" value={selectedLot?.created_at?.split('T')[0]} disabled className="input-base bg-slate-50 text-slate-400" /></div>
                        <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">着手日 *</label><input type="date" value={wipDeliveryDate} onChange={e => setWipDeliveryDate(e.target.value)} className="input-base" /></div>
                        <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">工程完了予定日 *</label><input type="date" value={wipDueDate} onChange={e => setWipDueDate(e.target.value)} className="input-base" /></div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">外注先</label>
                            <select value={wipSub} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setWipSub(e.target.value)} className="select-base">
                                <option value="">選択してください</option>
                                {currentProcessSubs.map((s: any) => <option key={s.name} value={s.name}>{s.name} (標準:¥{s.unitPrice})</option>)}
                            </select>
                        </div>
                        <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">特値 (任意)</label><input type="number" value={wipOverride} onChange={e => setWipOverride(e.target.value)} placeholder="空欄=標準単価" className="input-base" /></div>
                    </div>

                    {canEdit && (
                        <button onClick={handleRegisterWip} disabled={loading || !wipQty || !wipDeliveryDate || !wipDueDate || !wipSub}
                            className="w-full bg-blue-600 text-white font-black py-4 rounded-xl shadow-lg shadow-blue-600/20 hover:bg-blue-700 active:scale-[0.98] transition-all disabled:bg-slate-300 flex items-center justify-center gap-2">
                            {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : <>仕掛登録を確定</>}
                        </button>
                    )}
                </div>
            )}

            {selectedProc && (selectedProc.status !== "pending" || (selectedGroup?.loss_qty || 0) > 0 || (isFirstProcessForWip && selectedProcCurrentQty > 0)) && (
                <>
                    {/* 現工程ステータス */}
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
                        <div className="grid grid-cols-4 gap-4 text-center">
                            <div><p className="text-[10px] font-bold text-slate-400">現在数</p><p className="text-2xl font-black text-slate-800">{selectedProcCurrentQty}</p></div>
                            <div><p className="text-[10px] font-bold text-slate-400">完了数</p><p className="text-2xl font-black text-emerald-600">{selectedGroup?.completed_quantity || 0}</p></div>
                            <div><p className="text-[10px] font-bold text-slate-400">ロス</p><p className="text-2xl font-black text-red-500">{selectedGroup?.loss_qty || 0}</p></div>
                            <div><p className="text-[10px] font-bold text-slate-400">単価</p><p className="text-2xl font-black"><span className="text-slate-600">¥{(selectedProc as any).unit_price_override || currentProcessSubs.find(s => s.id === selectedProc.subcontractor_id)?.unitPrice || 0}</span></p></div>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {/* 次工程へ送る */}
                        {!restoreOnly && <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 md:p-5 space-y-3">
                            <h4 className="font-bold text-sm text-slate-800 flex items-center gap-2"><ArrowRight className="w-4 h-4 text-blue-500" /> 次工程へ送る</h4>
                            <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">数量</label><input type="number" value={fwdQty} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFwdQty(e.target.value)} max={selectedProcCurrentQty} className="input-base" placeholder={`最大 ${selectedProcCurrentQty}`} /></div>
                            <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">現工程完了日 *</label><input type="date" value={fwdCompletionDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFwdCompletionDate(e.target.value)} className="input-base" /></div>
                            {!isLastProcess && (
                                <>
                                    <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">次工程搬入日 *</label><input type="date" value={fwdDeliveryDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFwdDeliveryDate(e.target.value)} className="input-base" /></div>
                                    <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">次工程完了予定日 *</label><input type="date" value={fwdDueDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFwdDueDate(e.target.value)} className="input-base" /></div>
                                </>
                            )}
                            {/* 外注先選択 */}
                            {!isLastProcess && nextProcessSubs.length > 0 && (
                                <div>
                                    <label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">次工程 外注先</label>
                                    {nextProcessSubs.length === 1 ? (
                                        <input type="text" value={nextProcessSubs[0].name} disabled className="input-base bg-slate-50 text-slate-500" />
                                    ) : (
                                        <select value={fwdNextSub} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setFwdNextSub(e.target.value)} className="select-base">
                                            <option value="">選択</option>
                                            {nextProcessSubs.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                                        </select>
                                    )}
                                </div>
                            )}
                            <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">特値 (任意)</label><input type="number" value={fwdOverride} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFwdOverride(e.target.value)} placeholder="空欄=標準単価" className="input-base" /></div>

                            {isLastProcess ? (
                                <div className="pt-2 space-y-3 border-t border-slate-100 mt-2">
                                    <div className="flex gap-2">
                                        <button onClick={() => setShipMode("inventory")} className={`flex-1 py-3 rounded-xl text-xs font-bold border-2 transition-all ${shipMode === "inventory" ? "border-blue-500 bg-blue-50 text-blue-700" : "border-slate-100 bg-slate-50 text-slate-500 hover:border-slate-200"}`}>在庫へ移動</button>
                                        {selectedProc.processes?.group_index === 0 && (
                                            <button onClick={() => setShipMode("ship")} className={`flex-1 py-3 rounded-xl text-xs font-bold border-2 transition-all ${shipMode === "ship" ? "border-emerald-500 bg-emerald-50 text-emerald-700" : "border-slate-100 bg-slate-50 text-slate-500 hover:border-slate-200"}`}>発送・納品</button>
                                        )}
                                    </div>

                                    {shipMode === "inventory" && (
                                        <div className="animate-in slide-in-from-top-2 duration-200">
                                            <div className="space-y-4">
                                                <div>
                                                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">保管倉庫 / 場所</label>
                                                    <input list="warehouse-list" value={warehouseName} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setWarehouseName(e.target.value)} placeholder="倉庫名または保管場所を入力" className="input-base" />
                                                    <datalist id="warehouse-list">
                                                        {/* マスタの倉庫名 */}
                                                        {warehouses.map(w => <option key={w.id} value={w.name} />)}
                                                        {/* 既存在庫の場所をサジェスト */}
                                                        {Array.from(new Set(inventory.map(i => i.location).filter(Boolean))).map(loc => (
                                                            <option key={loc} value={loc || ""} />
                                                        ))}
                                                    </datalist>
                                                </div>
                                                {canEdit && (
                                                    <button onClick={handleMoveToInventory} disabled={loading || !fwdQty || !fwdCompletionDate}
                                                        className="w-full bg-blue-600 text-white font-bold py-3 rounded-2xl shadow-lg shadow-blue-600/20 hover:bg-blue-700 active:scale-[0.98] transition-all disabled:bg-slate-300 flex items-center justify-center gap-2 text-sm">
                                                        {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <><Check className="w-4 h-4" /> 在庫へ移動を確定</>}
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {shipMode === "ship" && (
                                        <div className="animate-in slide-in-from-top-2 duration-200">
                                            <p className="text-[10px] text-slate-500 mb-3 bg-emerald-50 p-2 rounded-lg border border-emerald-100">受注残と連動し、出荷枚数を更新します。売上が自動計上されます。</p>
                                            {canEdit && (
                                                <button onClick={handleShip} disabled={loading || !fwdQty || !fwdCompletionDate}
                                                    className="w-full bg-emerald-600 text-white font-bold py-3 rounded-2xl shadow-lg shadow-emerald-600/20 hover:bg-emerald-700 active:scale-[0.98] transition-all disabled:bg-slate-300 flex items-center justify-center gap-2 text-sm">
                                                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <><Check className="w-4 h-4" /> 発送・売上計上を確定</>}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>
                            ) : canEdit && (
                                <button onClick={handleForward} disabled={loading || !fwdQty || !fwdCompletionDate || !fwdDeliveryDate || !fwdDueDate}
                                    className="w-full bg-blue-600 text-white font-bold py-3 rounded-2xl shadow-lg shadow-blue-600/20 hover:bg-blue-700 active:scale-[0.98] transition-all disabled:bg-slate-300 flex items-center justify-center gap-2 text-sm">
                                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <><ArrowRight className="w-4 h-4" /> 次工程へ送る</>}
                                </button>
                            )}
                        </div>}

                        {/* 差戻し + ロス */}
                        <div className="space-y-4">
                            {!restoreOnly && prevTemplate && (
                                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 md:p-5 space-y-3">
                                    <h4 className="font-bold text-sm text-slate-800 flex items-center gap-2"><ArrowLeft className="w-4 h-4 text-amber-500" /> 差戻し</h4>
                                    <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">数量</label><input type="number" value={backQty} onChange={(e: React.ChangeEvent<HTMLInputElement>) => { const value = e.target.value; setBackQty(value === "" ? "" : String(Math.min(Math.max(0, Number(value)), Math.max(0, selectedProcCurrentQty)))); }} min={0} max={Math.max(0, selectedProcCurrentQty)} className="input-base" /></div>
                                    <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">差戻し日 *</label><input type="date" value={backDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBackDate(e.target.value)} className="input-base" /></div>
                                    <div><label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">前工程完了予定日 *</label><input type="date" value={backDueDate} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setBackDueDate(e.target.value)} className="input-base" /></div>
                                    {/* 前工程 外注先選択 */}
                                    {prevProcessSubs.length > 0 && (
                                        <div>
                                            <label className="block text-[10px] font-black text-slate-400 mb-1 whitespace-nowrap">前工程 外注先</label>
                                            {prevProcessSubs.length === 1 ? (
                                                <input type="text" value={prevProcessSubs[0].name} disabled className="input-base bg-slate-50 text-slate-500" />
                                            ) : (
                                                <select value={backPrevSub} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setBackPrevSub(e.target.value)} className="select-base">
                                                    <option value="">選択</option>
                                                    {prevProcessSubs.map(s => <option key={s.name} value={s.name}>{s.name} (¥{s.unitPrice})</option>)}
                                                </select>
                                            )}
                                        </div>
                                    )}
                                    {canEdit && (
                                        <button onClick={handleBack} disabled={loading || !backQty || !Number.isFinite(Number(backQty)) || Number(backQty) <= 0 || Number(backQty) > selectedProcCurrentQty || !backDate || !backDueDate}
                                            className="w-full bg-amber-500 text-white font-bold py-3 rounded-2xl shadow-lg shadow-amber-500/20 hover:bg-amber-600 active:scale-[0.98] transition-all disabled:bg-slate-300 flex items-center justify-center gap-2 text-sm">
                                            <ArrowLeft className="w-4 h-4" /> 差戻す
                                        </button>
                                    )}
                                </div>
                            )}

                            {!restoreOnly && selectedProcCurrentQty > 0 && (
                                <div className="bg-white rounded-2xl border border-red-100 shadow-sm p-4 md:p-5 space-y-3">
                                    <h4 className="font-bold text-sm text-red-600 flex items-center gap-2"><AlertTriangle className="w-4 h-4" /> ロス確定</h4>
                                    <p className="text-xs text-slate-500">現在数 {selectedProcCurrentQty}個 を廃棄(ロス)として確定します。</p>
                                    {canEdit && (
                                        <button onClick={() => setShowConfirmLoss(true)} className="w-full bg-red-500 text-white font-bold py-3 rounded-2xl shadow-lg shadow-red-500/20 hover:bg-red-600 active:scale-[0.98] transition-all text-sm">ロス確定</button>
                                    )}
                                </div>
                            )}
                            {canEdit && (selectedGroup?.loss_qty || 0) > 0 && (
                                <div className="bg-white rounded-2xl border border-red-100 shadow-sm p-4 md:p-5 space-y-3">
                                    <h4 className="font-bold text-sm text-red-600">ロスから戻す</h4>
                                    <p className="text-xs text-slate-500">ロス {selectedGroup?.loss_qty}個 のうち、指定した数量をこの工程の現在数へ戻します。</p>
                                    {!selectedGroup?.subcontractor_id && <p className="text-xs text-red-600">外注先が未設定のため、ロスから戻せません。</p>}
                                    <label className="block text-xs text-slate-500">戻す数量
                                        <input type="number" min={1} max={selectedGroup?.loss_qty} step={1} value={restoreQty}
                                            onChange={e => setRestoreQty(e.target.value)} disabled={loading} className="input-base mt-1" />
                                    </label>
                                    <button onClick={() => setShowRestoreLoss(true)} disabled={loading || !validRestoreQuantity}
                                        className="w-full bg-amber-500 text-white font-bold py-3 rounded-2xl hover:bg-amber-600 disabled:bg-slate-300 text-sm">ロスから戻す</button>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* 操作履歴 */}
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 md:p-5">
                        <h4 className="font-bold text-sm text-slate-800 mb-3">操作履歴</h4>
                        <div className="space-y-2 max-h-40 overflow-y-auto pr-2">
                            {(() => {
                                const deliveries = selectedProc?.lot_process_deliveries || [];
                                if (deliveries.length === 0) {
                                    return <p className="text-xs text-slate-400">履歴はありません</p>;
                                }
                                return [...deliveries].sort((a: any, b: any) => new Date(b.created_at || b.delivery_date || 0).getTime() - new Date(a.created_at || a.delivery_date || 0).getTime()).map((d: any, idx: number) => (
                                    <div key={d.id || idx} className="bg-slate-50 p-3 rounded-xl border border-slate-100 flex items-center justify-between">
                                        <div>
                                            <p className="text-xs font-bold text-slate-700">
                                                {d.completion_date ? "納入 (完了)" : "投入 (発注/着手)"}
                                            </p>
                                            <p className="text-[10px] text-slate-500 mt-0.5">
                                                {d.delivery_date} {d.due_date ? `(納期: ${d.due_date})` : ""}
                                            </p>
                                        </div>
                                        <div className="text-right">
                                            <span className="font-bold text-sm text-blue-600">{d.qty}</span>
                                            <span className="text-[10px] text-slate-500 ml-1">個</span>
                                            {d.completion_date && (
                                                <p className="text-[10px] text-emerald-600 mt-0.5 font-medium">
                                                    {d.completion_date} 完了
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                ));
                            })()}
                        </div>
                    </div>
                </>
            )}

            <ConfirmDialog open={showRestoreLoss && canEdit && !!selectedGroup} onClose={() => { if (!restoreBusy.current) setShowRestoreLoss(false); }} onConfirm={handleRestoreLoss}
                title="ロスから戻しますか？" message={`${selectedGroup?.label || ""} のロスから ${restoreQuantity}個を戻します。復元後の現在数は ${selectedProcCurrentQty + restoreQuantity}個です。`} confirmLabel="ロスから戻す" />
            <ConfirmDialog open={showConfirmLoss} onClose={() => setShowConfirmLoss(false)} onConfirm={handleConfirmLoss}
                title="ロスを確定しますか？" message={`${selectedProcCurrentQty}個を廃棄として記録します。`} confirmLabel="ロス確定" danger />
        </div>
    );
}
