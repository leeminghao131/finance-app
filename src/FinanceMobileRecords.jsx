import React, { useEffect, useState } from "react";
import FinanceOverlay from "./FinanceOverlay.jsx";
import { useFinanceLanguage } from "./FinanceLanguageLayer.jsx";
import { builtInFinanceCategory } from "./financeLanguage.js";

const FIELDS = [
  ["date", "Date"],
  ["category", "Category"],
  ["method", "Method"],
  ["amount", "Amount (RM)"],
  ["note", "Note"],
];
const recordCurrencyFormatter = new Intl.NumberFormat("en-MY", { style: "currency", currency: "MYR" });
const currency = (amount) => recordCurrencyFormatter.format(Number(amount || 0));
const methodOf = (record) => record.method || "TNG";
const builtInCategories = new Set(["饮食", "教育", "住房", "日用", "交通", "娱乐", "运动", "医疗", "美容", "Salary", "Allowance", "Part-time", "Gift", "Others"]);
const builtInMethods = new Set(["BANK", "CASH", "TNG", "GRAB PAY", "BANK IN", "DEBIT CARD", "ONLINE BANK IN"]);

export default function FinanceMobileRecords({ records, onUpdate, onDelete, onEditFx=()=>{}, onEditSplit=()=>{}, categoryOptionsFor, methodOptionsFor, getActivityLabel=()=>"" }) {
  const { language } = useFinanceLanguage();
  const [editingId, setEditingId] = useState(null);
  const editTriggerRef = React.useRef(null);
  const [field, setField] = useState("date");
  const [draft, setDraft] = useState("");
  const [editVersion,setEditVersion] = useState(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const record = records.find((item) => item.id === editingId);
  const fieldValue = (item, key) => key === "method" ? methodOf(item) : item[key] ?? "";

  useEffect(() => {
    if (editingId && !record) setEditingId(null);
  }, [editingId, record]);

  function startEdit(item) {
    setEditingId(item.id);
    setEditVersion(item.version);
    setField("date");
    setDraft(item.date || "");
    setConfirmDelete(null);
  }

  function chooseField(item, next) {
    if (saving) return;
    setField(next);
    setDraft(String(fieldValue(item, next)));
  }

  async function saveField() {
    if (!record || saving) return;
    if (String(fieldValue(record, field)) === draft && Number(editVersion)===Number(record.version)) return;
    setSaving(true);
    try {
      // Capture the version from when editing STARTED, not a newer cloud refresh.
      const updated=await onUpdate(record.id, field, draft, editVersion);
      if(updated?.version)setEditVersion(updated.version);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mh-mobile-records mt-3 space-y-3 md:hidden">
      {records.map((item) => (
        <article key={item.id} className="mh-record-card rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${item.type === "income" ? "bg-green-100 text-green-800" : "bg-red-100 text-red-800"}`}>
                {item.source==="activity-split"?(language==="zh"?"分账支出":"Split Expense"):item.type === "income" ? "Income" : "Expense"}
              </span>
              <p className="mt-2 font-mono text-xs text-slate-500">{item.date}</p>
            </div>
            <div className="text-right">
              <strong className={`mh-record-amount block text-lg ${item.type === "income" ? "text-green-700" : "text-red-700"}`}>
                {item.type === "income" ? "+" : "−"}{currency(item.amount)}
              </strong>
              {item.fx_currency&&<p className="text-xs text-slate-600" data-i18n-ignore>{item.fx_currency} {item.fx_amount}</p>}
            </div>
          </div>
          <div className="mt-3 grid min-w-0 grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <div className="min-w-0"><p className="text-xs text-slate-500">Category</p><p className="break-words font-semibold text-slate-800" data-i18n-ignore>{builtInCategories.has(item.category) ? builtInFinanceCategory(item.category, language) : item.category}</p></div>
            <div className="min-w-0"><p className="text-xs text-slate-500">Method</p><p className="break-words font-semibold text-slate-800" data-i18n-ignore>{builtInMethods.has(methodOf(item)) ? builtInFinanceCategory(methodOf(item), language) : methodOf(item)}</p></div>
          </div>
          <div className="mt-3 min-w-0 border-t border-slate-100 pt-3">
            <p className="text-xs text-slate-500">Note</p>
            <p className="whitespace-pre-wrap break-words text-sm text-slate-700" data-i18n-ignore>{item.note || "—"}</p>
            {item.type==="expense"&&getActivityLabel(item.id)&&<span data-i18n-ignore
              className="mt-1 inline-flex max-w-full break-words rounded-full bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-900">
              🎒 {getActivityLabel(item.id)}
            </span>}
          </div>
          {item.source==="activity-split"?<button type="button" onClick={()=>onEditSplit(item)} className="mt-3 min-h-11 w-full rounded-xl border px-3 py-2 font-semibold">{language==="zh"?"编辑／删除分账":"Edit / remove split"}</button>:<div className="mt-4 flex gap-3 border-t border-slate-100 pt-3">
            {item.fx_currency&&<button type="button" aria-haspopup="dialog" onClick={e=>onEditFx(item,e.currentTarget)}
              className="mh-touch rounded-xl border border-blue-300 px-3 text-xs font-bold text-blue-700">FX Edit</button>}
            <button type="button" onClick={event => { editTriggerRef.current = event.currentTarget; startEdit(item); }} className="mh-modal-trigger mh-touch flex-1 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-bold text-white">Edit</button>
            <button type="button" onClick={() => setConfirmDelete(confirmDelete === item.id ? null : item.id)}
              className="mh-touch flex-1 rounded-xl border border-red-200 bg-white px-4 py-2.5 text-sm font-bold text-red-700">
              Delete
            </button>
          </div>}
          {item.source!=="activity-split"&&confirmDelete === item.id && (
            <div className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3" role="group" aria-label="Confirm delete record">
              <p className="mb-3 text-sm font-semibold text-red-800">Move this record to Recycle Bin?</p>
              <div className="flex gap-2">
                <button type="button" className="mh-touch flex-1 rounded-lg bg-red-700 px-3 py-2 text-sm font-bold text-white"
                  onClick={async () => { setConfirmDelete(null); await onDelete(item.id); }}>Confirm</button>
                <button type="button" className="mh-touch flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"
                  onClick={() => setConfirmDelete(null)}>Cancel</button>
              </div>
            </div>
          )}
        </article>
      ))}
      <FinanceOverlay open={!!record} onClose={() => { if (!saving) setEditingId(null); }} title="Edit Transaction" widthClass="max-w-lg" triggerRef={editTriggerRef}>
        {record && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              {FIELDS.map(([key, label]) => (
                <button key={key} type="button" onClick={() => chooseField(record, key)} aria-pressed={field === key}
                  disabled={saving} className={`mh-touch rounded-xl border px-3 py-2 text-sm font-semibold ${field === key ? "border-slate-800 bg-slate-900 text-white" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
                  {label}
                </button>
              ))}
            </div>
            <label className="block text-sm font-bold text-slate-700">
              {FIELDS.find(([key]) => key === field)?.[1]}
              {field === "category" || field === "method" ? (
                <select className="mh-record-input mt-2 w-full rounded-xl border border-slate-300 bg-white p-3 text-base"
                  value={draft} onChange={(e) => setDraft(e.target.value)} disabled={saving}>
                  {Array.from(new Set([String(fieldValue(record, field)), ...(field === "category" ? categoryOptionsFor(record.type) : methodOptionsFor(record.type))])).map((option) => <option key={option} value={option}>{(field === "category" ? builtInCategories.has(option) : builtInMethods.has(option)) ? builtInFinanceCategory(option, language) : option}</option>)}
                </select>
              ) : field === "note" ? (
                <textarea rows={4} className="mh-record-input mt-2 w-full rounded-xl border border-slate-300 p-3 text-base"
                  value={draft} onChange={(e) => setDraft(e.target.value)} disabled={saving} />
              ) : (
                <input type={field === "date" ? "date" : "text"} inputMode={field === "amount" ? "decimal" : "text"}
                  className="mh-record-input mt-2 w-full rounded-xl border border-slate-300 p-3 text-base"
                  value={draft} onChange={(e) => setDraft(e.target.value)} disabled={saving} />
              )}
            </label>
            {record.fx_currency&&(field==="amount"||field==="date")&&<p className="text-xs font-bold text-amber-700">Use FX Edit to update the original foreign-currency amount or date.</p>}

            {record&&editVersion!==null&&Number(editVersion)!==Number(record.version)&&
              <p role="alert" className="text-sm font-semibold text-amber-700">This record changed on another device. Close and reopen to review the new version; your old draft was not saved.</p>}
            <div className="flex gap-3">
              <button type="button" onClick={saveField} disabled={saving || (record.fx_currency&&(field==="amount"||field==="date")) || (editVersion!==null&&Number(editVersion)!==Number(record.version)) || draft === String(fieldValue(record, field))}
                className="mh-touch flex-1 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white disabled:opacity-50">
                {saving ? "Saving..." : "Save field"}
              </button>
              <button type="button" onClick={() => setEditingId(null)} disabled={saving}
                className="mh-touch rounded-xl border border-slate-300 px-4 py-3 text-sm font-bold disabled:opacity-50">Close</button>
            </div>
          </div>
        )}
      </FinanceOverlay>
    </div>
  );
}
