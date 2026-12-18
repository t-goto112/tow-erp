"use client";

import React, { useState, useMemo, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Box, Layers, Edit2, Check, Loader2, MapPin, Download } from "lucide-react";
import { showToast } from "@/components/Toast";
import Modal from "@/components/Modal";
import { useSupabaseData, SupabaseInventory, SupabaseLot } from "@/lib/useSupabaseData";
import { adjustInventory, updateWarehouse } from "@/lib/services/inventoryService";

const japanDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" });

function day(value?: string | null) {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : japanDay.format(date);
}

const dateLabels = { completed: "完了日", registered: "登録日" };
type DateField = keyof typeof dateLabels;
type DateSort = { field: DateField; direction: "ascending" | "descending" | "none" };

export default function InventoryPage() {
    const [dateField, setDateField] = useState<DateField>("completed");
    const [dateFrom, setDateFrom] = useState("");
    const [dateTo, setDateTo] = useState("");
    const filtering = Boolean(dateFrom || dateTo);
    const [dateSort, setDateSort] = useState<Record<string, DateSort>>({});
    const [tab, setTab] = useState<"stock" | "wip">("stock");
    const { inventory, lots, loading, profile, refresh, warehouses } = useSupabaseData();
    const router = useRouter();
    const canEdit = profile?.role === 'admin' || (profile?.permissions?.inventory?.edit === true);

    // 閲覧権限がない場合はアクセスブロック
    useEffect(() => {
        if (!loading && profile && profile.role !== 'admin' && profile.permissions?.inventory?.view === false) {
            router.replace("/");
        }
    }, [loading, profile, router]);

    if (!loading && profile && profile.role !== 'admin' && profile.permissions?.inventory?.view === false) {
        return null;
    }

    const [adjustItem, setAdjustItem] = useState<SupabaseInventory | null>(null);
    const [warehouseEditItem, setWarehouseEditItem] = useState<SupabaseInventory | null>(null);
    const [newWarehouse, setNewWarehouse] = useState("");
    const [adjAmount, setAdjAmount] = useState("");
    const [adjMode, setAdjMode] = useState<"plus" | "minus">("minus");
    const [adjReason, setAdjReason] = useState("棚卸による差異修正");
    const [adjTargetWarehouse, setAdjTargetWarehouse] = useState("");
    const [loadingAction, setLoadingAction] = useState(false);

    const handleAdjust = async () => {
        if (!adjustItem || !adjAmount) return;
        try {
            if (adjMode === "plus" && adjReason === "販売・発送") {
                const confirmed = window.confirm("指定の数分だけ計上されていた売り上げが減り、受注残が増えますがよろしいですか？");
                if (!confirmed) return;
            }

            setLoadingAction(true);
            const amount = Number(adjAmount) * (adjMode === "plus" ? 1 : -1);
            
            if (adjReason === "倉庫の移動" && !adjTargetWarehouse) {
                showToast("error", "移動先の倉庫を指定してください");
                setLoadingAction(false);
                return;
            }

            const result = await adjustInventory(adjustItem.id, amount, adjReason, adjustItem.product_id, adjTargetWarehouse) as any;
            
            let message = `在庫を ${amount > 0 ? '+' : ''}${amount} 修正しました`;
            if (result.amount > 0) {
                message += ` (受注残 ¥${result.amount.toLocaleString()} 分が復元されました)`;
            }
            showToast("success", message);
            setAdjustItem(null);
            setAdjAmount("");
            setAdjTargetWarehouse("");
            refresh();
        } catch (err: any) {
            console.error(err);
            showToast("error", "在庫の更新に失敗しました");
        } finally {
            setLoadingAction(false);
        }
    };

    const handleUpdateWarehouse = async () => {
        if (!warehouseEditItem) return;
        try {
            setLoadingAction(true);
            await updateWarehouse(warehouseEditItem.id, newWarehouse);
            showToast("success", `倉庫を「${newWarehouse || "未設定"}」に更新しました`);
            setWarehouseEditItem(null);
            setNewWarehouse("");
            refresh();
        } catch (err: any) {
            console.error(err);
            showToast("error", "倉庫の更新に失敗しました");
        } finally {
            setLoadingAction(false);
        }
    };

    // 完成品在庫（ロット記載なし、同製品を集約、数量0は非表示）
    const stockItems = useMemo(() => {
        const grouped: Record<string, SupabaseInventory & { registered: string }> = {};
        inventory.filter((i: SupabaseInventory) => (i.item_type === "finished" || i.item_type === "parts") && i.quantity > 0).forEach((i: SupabaseInventory) => {
            const prodCode = i.products?.product_code || "";
            const prodName = i.products?.name || "不明な製品";
            const location = i.location || "未設定";
            const key = `${prodCode}-${prodName}-${i.item_type}-${location}-${i.part_label || ''}`; // コード、名前、タイプ、倉庫、パーツ名でグループ化
            const registered = day((i as SupabaseInventory & { created_at?: string }).created_at);
            if (grouped[key]) {
                grouped[key].quantity += i.quantity;
                if (registered > grouped[key].registered) grouped[key].registered = registered;
            } else {
                grouped[key] = { ...i, registered };
            }
        });
        
        // 数量0を除外し、商品コード＞商品名＞倉庫名＞数量の優先順位で昇順にソート(自然順)
        return Object.values(grouped)
            .filter(i => i.quantity > 0)
            .sort((a, b) => {
                const codeA = (a.products as any)?.code || (a.products as any)?.product_code || "";
                const codeB = (b.products as any)?.code || (b.products as any)?.product_code || "";
                const codeCmp = codeA.localeCompare(codeB, undefined, { numeric: true });
                if (codeCmp !== 0) return codeCmp;
                
                const nameA = a.products?.name || "";
                const nameB = b.products?.name || "";
                const nameCmp = nameA.localeCompare(nameB, undefined, { numeric: true });
                if (nameCmp !== 0) return nameCmp;
                
                // 種別（完成品 / パーツ）でまとまるようにソート条件を追加
                const typeA = a.item_type || "";
                const typeB = b.item_type || "";
                const typeCmp = typeA.localeCompare(typeB, undefined, { numeric: true });
                if (typeCmp !== 0) return typeCmp;
                
                const locA = a.location || "";
                const locB = b.location || "";
                const locCmp = locA.localeCompare(locB, undefined, { numeric: true });
                if (locCmp !== 0) return locCmp;
                
                return a.quantity - b.quantity;
            });
    }, [inventory]);

    // 仕掛品: ロットごとにどの工程にいくつあるか
    const wipByLot = useMemo(() => {
        // ロット自体が完了していても、受注が完了していない（または仕掛中に戻った）場合は表示する
        if (tab !== "wip") return [];
        return lots.filter(l => l.orders?.status !== "completed" || l.status !== "completed").map(lot => {
            const sort = dateSort[lot.id];
            const processList = lot.lot_processes ? [...lot.lot_processes].sort((a: any, b: any) => (a.processes?.group_index || 0) - (b.processes?.group_index || 0) || (a.processes?.sort_order || 0) - (b.processes?.sort_order || 0)) : [];
            const rows = processList.map(proc => {
                let latest = "";
                let registered = "";
                for (const delivery of proc.lot_process_deliveries ?? []) {
                    const entry = day(delivery.delivery_date);
                    const finish = day(delivery.completion_date);
                    if (entry > registered) registered = entry;
                    if (finish > latest) latest = finish;
                }
                if (!registered) registered = day((proc as typeof proc & { started_at?: string }).started_at);
                const completed = latest || (proc.status === "completed"
                    ? day((proc as typeof proc & { completed_at?: string }).completed_at) : "");
                return { proc, completed, registered };
            }).filter(row => {
                const date = row[dateField];
                return !filtering || (date && (!dateFrom || date >= dateFrom) && (!dateTo || date <= dateTo));
            });
            if (sort && sort.direction !== "none") {
                rows.sort((left, right) => {
                    const a = left[sort.field], b = right[sort.field];
                    if (!a || !b) return Number(!a) - Number(!b);
                    return sort.direction === "ascending" ? a.localeCompare(b) : b.localeCompare(a);
                });
            }
            return { lot, rows, sort };
        }).filter(({ rows }) => !filtering || rows.length > 0);
    }, [lots, tab, dateField, dateFrom, dateTo, filtering, dateSort]);

    const handleExportCSV = () => {
        const stock = tab === "stock";
        const headers = stock
            ? ["商品コード", "商品", "種別・パーツ名", "数量", "倉庫", "登録日"]
            : ["ロット番号", "商品", "受注数", "工程", "外注先", "現在数", "完了数", "完了日", "登録日", "ロス", "状態"];
        const data = stock
            ? stockItems.map(item => [
                (item.products as { product_code?: string } | null)?.product_code, item.products?.name,
                item.item_type === "finished" ? "完成品" : item.part_label || "仕掛パーツ",
                item.quantity, item.location || "未設定", item.registered
            ])
            : wipByLot.flatMap(({ lot, rows }) => rows.map(({ proc, completed, registered }) => [
                lot.lot_number, lot.products?.name, lot.quantity, proc.processes?.name,
                proc.subcontractors?.name || "自社", Math.max(0, proc.input_quantity || 0),
                proc.completed_quantity, completed, registered, Math.max(0, proc.loss_qty || 0),
                proc.status === "completed" ? "完了" : proc.status === "in_progress" ? "仕掛" : "未着手"
            ]));

        const quote = (value: unknown) => {
            const text = String(value ?? "");
            const safe = typeof value === "string" && /^\s*[=+@-]/.test(text) ? "'" + text : text;
            return '"' + safe.replace(/"/g, '""') + '"';
        };
        const csv = [headers.join(","), ...data.map(row => row.map(quote).join(","))].join("\r\n");
        const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8;" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "inventory_" + tab + "_" + japanDay.format(new Date()) + ".csv";
        link.click();
        URL.revokeObjectURL(link.href);
        showToast("success", "CSVをダウンロードしました");
    };

    if (loading) {
        return <div className="flex h-full items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-blue-500" /></div>;
    }

    return (
        <div className="space-y-4 animate-in fade-in duration-300">
            <div className="flex flex-wrap items-center gap-3">
                <div className="flex gap-1 bg-white rounded-xl p-1 border border-slate-200 shadow-sm w-fit">
                    <button onClick={() => setTab("stock")} className={`px-4 py-1.5 rounded-lg text-sm font-bold transition flex items-center gap-1.5 ${tab === "stock" ? "bg-blue-600 text-white shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
                        <Box size={14} /> 完成品在庫
                    </button>
                    <button onClick={() => setTab("wip")} className={`px-4 py-1.5 rounded-lg text-sm font-bold transition flex items-center gap-1.5 ${tab === "wip" ? "bg-blue-600 text-white shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
                        <Layers size={14} /> 仕掛品
                    </button>
                </div>
                <button type="button" onClick={handleExportCSV} className="ml-auto flex items-center gap-1 px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg text-xs font-bold hover:bg-slate-200 transition">
                    <Download size={14} /> CSV出力
                </button>
            </div>

            {/* 完成品在庫（ロット記載なし） */}
            {tab === "stock" && (
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                    <div className="overflow-x-auto">
                    <table className="w-full text-sm min-w-[600px]">
                        <thead className="bg-slate-50 text-[10px] text-slate-400 uppercase tracking-widest font-bold">
                            <tr><th className="px-4 py-3 text-left">商品コード</th><th className="px-4 py-3 text-left">商品</th><th className="px-4 py-3 text-right">数量</th><th className="px-4 py-3 text-left">倉庫</th><th className="px-4 py-3 text-left">登録日</th><th className="px-4 py-3"></th></tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100/60">
                            {stockItems.map((item, index) => (
                                <tr key={item.id || index} className="border-b border-slate-50 hover:bg-slate-50 transition-all group">
                                    <td className="px-4 py-3 font-mono text-xs text-slate-400">{item.products?.product_code}</td>
                                    <td className="px-4 py-3 min-w-0">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="font-bold text-slate-700 truncate">{item.products?.name}</span>
                                            <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${item.item_type === 'finished' ? 'bg-emerald-50 text-emerald-600 border border-emerald-100' : 'bg-blue-50 text-blue-600 border border-blue-100'}`}>
                                                {item.item_type === 'finished' ? '完成品' : (item.part_label || '仕掛パーツ')}
                                            </span>
                                        </div>
                                    </td>
                                    <td className="px-4 py-3 text-right font-black text-lg">
                                        <div className="flex items-center justify-end gap-1">
                                            {item.quantity}
                                            {canEdit && (
                                                <button onClick={() => { setAdjustItem(item); setAdjAmount(""); }} className="opacity-0 group-hover:opacity-100 transition-opacity text-slate-400 hover:text-blue-600">
                                                    <Edit2 size={10} />
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3 text-xs text-slate-400 group cursor-pointer"
                                        onClick={() => {
                                            if (!canEdit) return;
                                            setWarehouseEditItem(item);
                                            setNewWarehouse(item.location || "");
                                        }}>
                                        <div className="flex items-center gap-1 hover:text-blue-600 transition">
                                            <MapPin size={10} className="text-slate-300" />
                                            <span>{item.location || "未設定"}</span>
                                            {canEdit && <Edit2 size={8} className="opacity-0 group-hover:opacity-100 ml-1" />}
                                        </div>
                                    </td>
                                    <td className="px-4 py-3 whitespace-nowrap text-slate-500">{item.registered || "—"}</td>
                                    <td className="px-4 py-3 text-right">
                                    </td>
                                </tr>
                            ))}
                            {stockItems.length === 0 && <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-400">完成品在庫はありません</td></tr>}
                        </tbody>
                    </table>
                    </div>
                </div>
            )}

            {/* 仕掛品: ロットごとに工程別数量表示 */}
            {tab === "wip" && (
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <select aria-label="絞り込み対象日" value={dateField} onChange={e => setDateField(e.target.value as DateField)} className="border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-xs font-bold text-slate-600">
                            <option value="completed">完了日</option>
                            <option value="registered">登録日</option>
                        </select>
                        <input type="date" aria-label={dateLabels[dateField] + "の開始日"} value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-xs" />
                        <span className="text-slate-400">〜</span>
                        <input type="date" aria-label={dateLabels[dateField] + "の終了日"} value={dateTo} onChange={e => setDateTo(e.target.value)} className="border border-slate-200 rounded-lg px-2 py-1.5 bg-white text-xs" />
                        {filtering && <button type="button" className="text-blue-600 hover:underline" onClick={() => { setDateFrom(""); setDateTo(""); }}>クリア</button>}
                    </div>
                    {wipByLot.map(({ lot, rows, sort }) => {
                        return (
                            <div key={lot.id} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
                                <div className="flex flex-wrap items-center gap-2 mb-3">
                                    <span className="font-mono text-xs md:text-sm font-bold text-blue-600 shrink-0">{lot.lot_number}</span>
                                    <span className="text-[10px] md:text-xs text-slate-500 truncate max-w-[150px] md:max-w-none">{lot.products?.name}</span>
                                    <span className="text-[9px] md:text-[10px] text-slate-400 font-bold ml-auto shrink-0">受注数 {lot.quantity}個</span>
                                </div>
                                {/* 工程別テーブル */}
                                <div className="bg-slate-50 rounded-xl overflow-x-auto border border-slate-100">
                                    <table className="w-full text-xs min-w-[500px]">
                                        <thead>
                                            <tr className="text-[9px] text-slate-400 uppercase font-bold">
                                                <th className="px-3 py-2 text-left">工程</th>
                                                <th className="px-3 py-2 text-left">外注先</th>
                                                <th className="px-3 py-2 text-right">現在数</th>
                                                <th className="px-3 py-2 text-right">完了数</th>
                                                {(["completed", "registered"] as const).map(field => {
                                                    const direction = sort?.field === field ? sort.direction : "none";
                                                    return (
                                                        <th key={field} className="px-3 py-2 text-left whitespace-nowrap" aria-sort={direction}>
                                                            <button type="button" onClick={() => setDateSort(prev => ({
                                                                ...prev,
                                                                [lot.id]: { field, direction: direction === "none" ? "ascending" : direction === "ascending" ? "descending" : "none" }
                                                            }))}>
                                                                {dateLabels[field]} <span aria-hidden="true">{direction === "ascending" ? "↑" : direction === "descending" ? "↓" : "↕"}</span>
                                                            </button>
                                                        </th>
                                                    );
                                                })}
                                                <th className="px-3 py-2 text-right">ロス</th>
                                                <th className="px-3 py-2 text-center">状態</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {rows.map(({ proc, completed, registered }) => (
                                                <tr key={proc.id} className={proc.status === "in_progress" ? "bg-blue-50/50" : ""}>
                                                    <td className="px-3 py-2 font-bold text-slate-700">{(proc as any).processes?.name}</td>
                                                    <td className="px-3 py-2 text-slate-500">{proc.subcontractors?.name || "自社"}</td>
                                                    <td className="px-3 py-2 text-right font-bold">{(proc as any).input_quantity > 0 ? <span className="text-blue-600">{(proc as any).input_quantity}</span> : <span className="text-slate-300">0</span>}</td>
                                                    <td className="px-3 py-2 text-right font-bold text-emerald-600">{proc.completed_quantity}</td>
                                                    <td className="px-3 py-2 whitespace-nowrap text-slate-500">{completed || "—"}</td>
                                                    <td className="px-3 py-2 whitespace-nowrap text-slate-500">{registered || "—"}</td>
                                                    <td className="px-3 py-2 text-right">{(proc as any).loss_qty > 0 ? <span className="text-red-500 font-bold">{(proc as any).loss_qty}</span> : <span className="text-slate-300">0</span>}</td>
                                                    <td className="px-3 py-2 text-center text-[10px] font-bold">
                                                        {proc.status === "completed" ? <span className="text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded">完了</span> :
                                                            proc.status === "in_progress" ? <span className="text-blue-600 bg-blue-50 px-2 py-0.5 rounded">仕掛</span> :
                                                                <span className="text-slate-400 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded">未着手</span>}
                                                    </td>
                                                </tr>
                                            ))}
                                            {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-4 text-center text-slate-400">工程レコードがありません</td></tr>}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        );
                    })}
                    {wipByLot.length === 0 && <div className="text-center py-20 bg-white rounded-xl border border-dashed border-slate-200"><p className="text-sm text-slate-400">仕掛品はありません</p></div>}
                </div>
            )}

            {/* 在庫修正モーダル */}
            <Modal open={!!adjustItem} onClose={() => setAdjustItem(null)} title="在庫数量の調整" subtitle={`${adjustItem?.products?.product_code} — ${adjustItem?.products?.name}`} width="max-w-xl">
                {adjustItem && (
                    <div className="space-y-5">
                        <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-400 uppercase">現在の在庫</span>
                            <span className="text-2xl font-black text-slate-800">{adjustItem.quantity}<span className="text-xs text-slate-400 ml-1">個</span></span>
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">増減量（数値は正の数で入力）</label>
                            <input type="number" value={adjAmount} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAdjAmount(e.target.value)} placeholder="0" className="input-base text-xl font-black text-blue-600 mb-3" />
                            
                            <div className="flex gap-2">
                                <button onClick={() => setAdjMode("plus")} className={`flex-1 py-3 rounded-xl font-bold border-2 transition-all flex items-center justify-center gap-1.5 ${adjMode === "plus" ? "bg-blue-600 text-white border-blue-600 shadow-md" : "bg-white text-blue-600 border-blue-100 hover:border-blue-200"}`}>
                                    増やす
                                </button>
                                <button onClick={() => setAdjMode("minus")} className={`flex-1 py-3 rounded-xl font-bold border-2 transition-all flex items-center justify-center gap-1.5 ${adjMode === "minus" ? "bg-red-600 text-white border-red-600 shadow-md" : "bg-white text-red-600 border-red-100 hover:border-red-200"}`}>
                                    減らす
                                </button>
                            </div>
                        </div>
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">理由物</label>
                            <select value={adjReason} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setAdjReason(e.target.value)} className="select-base">
                                <option>棚卸による差異修正</option>
                                <option>販売・発送・返品</option>
                                <option>倉庫の移動</option>
                                <option>破損・廃棄</option>
                                <option>入力ミスの訂正</option>
                                <option>その他</option>
                            </select>
                        </div>
                        
                        {adjReason === "倉庫の移動" && (
                            <div className="animate-in slide-in-from-top-2 duration-200">
                                <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">移動先 倉庫名 / 場所 <span className="text-red-500">*</span></label>
                                <input type="text" list="wh-list-transfer" value={adjTargetWarehouse} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAdjTargetWarehouse(e.target.value)} placeholder="例：第2倉庫 B列" className="input-base text-sm border-blue-200 focus:border-blue-500 bg-blue-50/30" />
                                <datalist id="wh-list-transfer">
                                    {warehouses.map(w => <option key={w.id} value={w.name} />)}
                                </datalist>
                                <p className="text-[10px] text-slate-500 mt-1.5 ml-1">※自動的に元の場所から減算し、移動先へ反映（合算・新規登録）されます。</p>
                            </div>
                        )}

                        <button onClick={handleAdjust} disabled={loadingAction || !adjAmount || (adjReason === "倉庫の移動" && !adjTargetWarehouse)}
                            className="w-full bg-blue-600 text-white font-black py-4 rounded-2xl shadow-xl shadow-blue-600/20 hover:bg-blue-700 active:scale-[0.98] transition-all disabled:bg-slate-300 flex items-center justify-center gap-2">
                            {loadingAction ? <Loader2 className="w-5 h-5 animate-spin" /> : <><Check className="w-5 h-5" /> 修正を確定する</>}
                        </button>
                    </div>
                )}
            </Modal>

            {/* 倉庫編集モーダル */}
            <Modal open={!!warehouseEditItem} onClose={() => setWarehouseEditItem(null)} title="保管場所の変更" subtitle={warehouseEditItem?.products?.name} width="max-w-xl">
                {warehouseEditItem && (
                    <div className="space-y-5">
                        <div>
                            <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">倉庫名</label>
                            <input type="text" list="wh-list-inventory" value={newWarehouse} onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNewWarehouse(e.target.value)} placeholder="例：第1倉庫 A列" className="input-base text-sm" />
                            <datalist id="wh-list-inventory">
                                {warehouses.map(w => <option key={w.id} value={w.name} />)}
                            </datalist>
                        </div>
                        <button onClick={handleUpdateWarehouse} disabled={loadingAction}
                            className="w-full bg-blue-600 text-white font-black py-3 rounded-2xl shadow-xl shadow-blue-600/20 hover:bg-blue-700 active:scale-[0.98] transition-all disabled:bg-slate-300 flex items-center justify-center gap-2">
                            {loadingAction ? <Loader2 className="w-5 h-5 animate-spin" /> : <><Check className="w-5 h-5" /> 保存する</>}
                        </button>
                    </div>
                )}
            </Modal>
        </div>
    );
}
