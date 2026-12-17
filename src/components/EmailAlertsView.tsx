import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  Mail,
  Send,
  Calendar,
  Clock,
  CheckCircle2,
  AlertCircle,
  Eye,
  Plus,
  Edit2,
  Trash2,
  RefreshCw,
  ShieldCheck,
  Users,
  Layers,
  History,
  X,
  Info,
  Sparkles,
  Play,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type {
  Employee,
  StockItem,
  EmailAlertSchedule,
  EmailAlertLog,
  EmailSenderStatus,
} from "../types";
import {
  fetchEmailSenderStatus,
  fetchEmailAlertSchedules,
  saveEmailAlertSchedule,
  deleteEmailAlertSchedule,
  previewEmailAlert,
  sendTestEmailAlert,
  runDueEmailAlertsNow,
  fetchEmailAlertLogs,
} from "../api";
import { isLineAllowed, isSupplierAllowed } from "../utils/permissionUtils";

interface EmailAlertsViewProps {
  currentUser: Employee;
  employees: Employee[];
  items: StockItem[];
  availableLines: string[];
  availableSuppliers: string[];
  onRefreshEmployees?: () => Promise<void> | void;
  cancelledBarcodeSet?: Set<string>;
}

const DAY_OPTIONS = [
  { value: 1, short: "จ.", full: "วันจันทร์" },
  { value: 2, short: "อ.", full: "วันอังคาร" },
  { value: 3, short: "พ.", full: "วันพุธ" },
  { value: 4, short: "พฤ.", full: "วันพฤหัสบดี" },
  { value: 5, short: "ศ.", full: "วันศุกร์" },
  { value: 6, short: "ส.", full: "วันเสาร์" },
  { value: 0, short: "อา.", full: "วันอาทิตย์" },
];

const formatDaysThai = (days: number[]): string => {
  if (!days || days.length === 0) return "ยังไม่ระบุวัน";
  if (days.length === 7) return "ทุกวัน";
  const sorted = [...days].sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));
  if (sorted.length === 5 && sorted.join(",") === "1,2,3,4,5") {
    return "ทุกวันทำการ (จ.-ศ.)";
  }
  return sorted
    .map((d) => DAY_OPTIONS.find((opt) => opt.value === d)?.full || "")
    .filter(Boolean)
    .join(", ");
};

const formatThaiDateTime = (iso?: string | null): string => {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleString("th-TH", {
      timeZone: "Asia/Bangkok",
      day: "2-digit",
      month: "short",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
};

export const EmailAlertsView: React.FC<EmailAlertsViewProps> = ({
  currentUser,
  employees,
  items,
  availableLines,
  availableSuppliers,
  onRefreshEmployees,
  cancelledBarcodeSet,
}) => {
  const canManageAll =
    currentUser.role === "admin" ||
    currentUser.role === "manager" ||
    Boolean(currentUser.perms?.employees);

  const [senderStatus, setSenderStatus] = useState<EmailSenderStatus | null>(null);
  const [schedules, setSchedules] = useState<EmailAlertSchedule[]>([]);
  const [logs, setLogs] = useState<EmailAlertLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeSubTab, setActiveSubTab] = useState<"schedules" | "logs">("schedules");
  const [showSenderGuide, setShowSenderGuide] = useState(false);

  // Notice banner
  const [notice, setNotice] = useState<{
    type: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const showNotice = useCallback(
    (message: string, type: "success" | "error" | "info" = "info") => {
      setNotice({ message, type });
      window.setTimeout(() => {
        setNotice((prev) => (prev?.message === message ? null : prev));
      }, 5000);
    },
    []
  );

  // Editor state
  const [editingDraft, setEditingDraft] = useState<{
    id?: string;
    employeeId: string;
    employeeName: string;
    recipientEmail: string;
    enabled: boolean;
    daysOfWeek: number[];
    sendTime: string;
    allowedLines: string[];
    allowedSuppliers: string[];
    includeOutOfStock: boolean;
    includeMustBuy: boolean;
    excludeOrdered: boolean;
  } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [runningDue, setRunningDue] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Preview modal state
  const [previewModal, setPreviewModal] = useState<{
    loading: boolean;
    recipientEmail: string;
    employeeName: string;
    subject: string;
    html: string;
    outOfStockCount: number;
    mustBuyCount: number;
    totalItems: number;
    totalEstimatedCost: number;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [statusData, schedData, logData] = await Promise.all([
        fetchEmailSenderStatus(),
        fetchEmailAlertSchedules(currentUser),
        fetchEmailAlertLogs(currentUser),
      ]);
      setSenderStatus(statusData);
      setSchedules(schedData);
      setLogs(logData);
      if (statusData && !statusData.configured) {
        setShowSenderGuide(true);
      }
    } catch (err: any) {
      showNotice(err?.message || "ไม่สามารถโหลดข้อมูลการแจ้งเตือนอีเมลได้", "error");
    } finally {
      setLoading(false);
    }
  }, [currentUser, showNotice]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Helper to count matching items locally for instant feedback
  const countMatchingItems = useCallback(
    (cfg: {
      allowedLines: string[];
      allowedSuppliers: string[];
      includeOutOfStock: boolean;
      includeMustBuy: boolean;
    }) => {
      let outCount = 0;
      let buyCount = 0;
      const hasLineScope =
        cfg.allowedLines.length > 0 && !cfg.allowedLines.includes("ALL");
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const bKey = String(it.barcode || "").trim().toLowerCase();
        if (bKey && cancelledBarcodeSet?.has(bKey)) continue;
        if (!isLineAllowed(it.line, cfg.allowedLines)) continue;
        if (!isSupplierAllowed(it.supplier, cfg.allowedSuppliers, hasLineScope)) continue;
        const bal = it.currentBalance ?? 0;
        const min = it.minStock ?? 0;
        if (bal <= 0) {
          if (cfg.includeOutOfStock) outCount++;
        } else if (min > 0 && bal <= min) {
          if (cfg.includeMustBuy) buyCount++;
        }
      }
      return { outCount, buyCount, total: outCount + buyCount };
    },
    [items, cancelledBarcodeSet]
  );

  const scheduleByEmployeeId = useMemo(() => {
    const map = new Map<string, EmailAlertSchedule>();
    schedules.forEach((s) => map.set(s.employeeId, s));
    return map;
  }, [schedules]);

  // Employees visible in this screen
  const visibleEmployees = useMemo(() => {
    if (canManageAll) return employees;
    const self = employees.find((e) => e.id === currentUser.id) || currentUser;
    return [self];
  }, [canManageAll, employees, currentUser]);

  // Lines & Suppliers selectable in editor
  const selectableLines = useMemo(() => {
    if (
      canManageAll ||
      !currentUser.allowedLines ||
      currentUser.allowedLines.length === 0 ||
      currentUser.allowedLines.includes("ALL")
    ) {
      return availableLines;
    }
    return availableLines.filter((l) => isLineAllowed(l, currentUser.allowedLines));
  }, [canManageAll, currentUser, availableLines]);

  const selectableSuppliers = useMemo(() => {
    if (
      canManageAll ||
      !currentUser.allowedSuppliers ||
      currentUser.allowedSuppliers.length === 0 ||
      currentUser.allowedSuppliers.includes("ALL")
    ) {
      return availableSuppliers;
    }
    return availableSuppliers.filter((s) =>
      isSupplierAllowed(s, currentUser.allowedSuppliers, false)
    );
  }, [canManageAll, currentUser, availableSuppliers]);

  const openEditorForEmployee = (emp: Employee) => {
    const existing = scheduleByEmployeeId.get(emp.id);
    if (existing) {
      setEditingDraft({
        id: existing.id,
        employeeId: existing.employeeId,
        employeeName: existing.employeeName,
        recipientEmail: existing.recipientEmail,
        enabled: existing.enabled,
        daysOfWeek: existing.daysOfWeek.length > 0 ? existing.daysOfWeek : [1],
        sendTime: existing.sendTime || "08:00",
        allowedLines: existing.allowedLines || [],
        allowedSuppliers: existing.allowedSuppliers || [],
        includeOutOfStock: existing.includeOutOfStock !== false,
        includeMustBuy: existing.includeMustBuy !== false,
        excludeOrdered: existing.excludeOrdered !== false,
      });
    } else {
      setEditingDraft({
        employeeId: emp.id,
        employeeName: emp.name,
        recipientEmail: emp.email || "",
        enabled: true,
        daysOfWeek: [1], // Default: ทุกวันจันทร์
        sendTime: "08:00",
        allowedLines: emp.allowedLines || [],
        allowedSuppliers: emp.allowedSuppliers || [],
        includeOutOfStock: true,
        includeMustBuy: true,
        excludeOrdered: true,
      });
    }
  };

  const handleToggleDay = (dayVal: number) => {
    if (!editingDraft) return;
    const exists = editingDraft.daysOfWeek.includes(dayVal);
    const next = exists
      ? editingDraft.daysOfWeek.filter((d) => d !== dayVal)
      : [...editingDraft.daysOfWeek, dayVal];
    setEditingDraft({ ...editingDraft, daysOfWeek: next });
  };

  const handleToggleLine = (line: string) => {
    if (!editingDraft) return;
    const exists = editingDraft.allowedLines.includes(line);
    const next = exists
      ? editingDraft.allowedLines.filter((l) => l !== line)
      : [...editingDraft.allowedLines, line];
    setEditingDraft({ ...editingDraft, allowedLines: next });
  };

  const handleToggleSupplier = (sup: string) => {
    if (!editingDraft) return;
    const exists = editingDraft.allowedSuppliers.includes(sup);
    const next = exists
      ? editingDraft.allowedSuppliers.filter((s) => s !== sup)
      : [...editingDraft.allowedSuppliers, sup];
    setEditingDraft({ ...editingDraft, allowedSuppliers: next });
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDraft) return;
    if (!editingDraft.recipientEmail.trim()) {
      showNotice("กรุณากรอกอีเมลผู้รับ", "error");
      return;
    }
    if (editingDraft.daysOfWeek.length === 0) {
      showNotice("กรุณาเลือกวันส่งอีเมลอย่างน้อย 1 วัน (เช่น วันจันทร์)", "error");
      return;
    }
    if (!editingDraft.includeOutOfStock && !editingDraft.includeMustBuy) {
      showNotice("กรุณาเลือกสถานะสต็อกอย่างน้อย 1 อย่าง (หมดสต็อก หรือ ต้องซื้อ)", "error");
      return;
    }

    setIsSaving(true);
    try {
      const saved = await saveEmailAlertSchedule(currentUser, editingDraft);
      setSchedules((prev) => [saved, ...prev.filter((s) => s.id !== saved.id)]);
      setEditingDraft(null);
      showNotice(
        `บันทึกตารางส่งเมลอัตโนมัติให้คุณ ${saved.employeeName} (${saved.recipientEmail}) เรียบร้อยแล้ว`,
        "success"
      );
      if (onRefreshEmployees) onRefreshEmployees();
    } catch (err: any) {
      showNotice(err?.message || "บันทึกการตั้งค่าไม่สำเร็จ", "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleQuickToggleEnabled = async (sched: EmailAlertSchedule) => {
    try {
      const saved = await saveEmailAlertSchedule(currentUser, {
        ...sched,
        enabled: !sched.enabled,
      });
      setSchedules((prev) => prev.map((s) => (s.id === saved.id ? saved : s)));
      showNotice(
        `${saved.enabled ? "เปิด" : "ปิด"}การส่งอีเมลอัตโนมัติให้คุณ ${saved.employeeName} แล้ว`,
        "info"
      );
    } catch (err: any) {
      showNotice(err?.message || "อัปเดตสถานะไม่สำเร็จ", "error");
    }
  };

  const handleDeleteSchedule = async (sched: EmailAlertSchedule) => {
    setDeletingId(sched.id);
    try {
      await deleteEmailAlertSchedule(currentUser, sched.id);
      setSchedules((prev) => prev.filter((s) => s.id !== sched.id));
      showNotice(`ลบตารางแจ้งเตือนของคุณ ${sched.employeeName} เรียบร้อยแล้ว`, "info");
    } catch (err: any) {
      showNotice(err?.message || "ลบไม่สำเร็จ", "error");
    } finally {
      setDeletingId(null);
    }
  };

  const handleOpenPreview = async (draftOrSched: Partial<EmailAlertSchedule>) => {
    setPreviewModal({
      loading: true,
      recipientEmail: draftOrSched.recipientEmail || "-",
      employeeName: draftOrSched.employeeName || currentUser.name,
      subject: "",
      html: "",
      outOfStockCount: 0,
      mustBuyCount: 0,
      totalItems: 0,
      totalEstimatedCost: 0,
    });

    try {
      const res = await previewEmailAlert(currentUser, draftOrSched);
      setPreviewModal({
        loading: false,
        recipientEmail: draftOrSched.recipientEmail || "-",
        employeeName: draftOrSched.employeeName || currentUser.name,
        ...res,
      });
    } catch (err: any) {
      setPreviewModal(null);
      showNotice(err?.message || "ไม่สามารถสร้างตัวอย่างอีเมลได้", "error");
    }
  };

  const handleSendTest = async (sched: EmailAlertSchedule) => {
    setSendingId(sched.id);
    try {
      const result = await sendTestEmailAlert(currentUser, sched.id);
      showNotice(
        `ส่งอีเมลถึง ${sched.recipientEmail} สำเร็จ (หมดสต็อก ${result.outOfStockCount} · ต้องซื้อ ${result.mustBuyCount} รายการ)`,
        "success"
      );
      await loadAll();
    } catch (err: any) {
      showNotice(err?.message || "ส่งอีเมลไม่สำเร็จ", "error");
      await loadAll();
    } finally {
      setSendingId(null);
    }
  };

  const handleRunDueNow = async () => {
    setRunningDue(true);
    try {
      const summary = await runDueEmailAlertsNow(currentUser);
      if (summary.triggered === 0) {
        showNotice(
          `ตรวจสอบแล้ว ${summary.checked} ตาราง ยังไม่มีรายการที่ถึงกำหนดส่งในวันนี้ (หรือส่งไปแล้ววันนี้)`,
          "info"
        );
      } else {
        const sentCount = summary.results.filter((r) => r.status === "sent").length;
        const errCount = summary.results.filter((r) => r.status === "error").length;
        showNotice(
          `รันรอบแจ้งเตือนแล้ว ${summary.triggered} รายการ (ส่งสำเร็จ ${sentCount}${errCount > 0 ? `, ผิดพลาด ${errCount}` : ""})`,
          errCount > 0 ? "error" : "success"
        );
      }
      await loadAll();
    } catch (err: any) {
      showNotice(err?.message || "ไม่สามารถสั่งรันรอบส่งอัตโนมัติได้", "error");
    } finally {
      setRunningDue(false);
    }
  };

  const draftLiveCounts = useMemo(() => {
    if (!editingDraft) return null;
    return countMatchingItems(editingDraft);
  }, [editingDraft, countMatchingItems]);

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Floating Notice Toast */}
      {notice && (
        <div
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-2.5 px-4 py-3 rounded-2xl shadow-xl border text-xs font-bold max-w-md ${
            notice.type === "success"
              ? "bg-emerald-600 text-white border-emerald-500"
              : notice.type === "error"
              ? "bg-rose-600 text-white border-rose-500"
              : "bg-slate-900 text-white border-slate-700"
          }`}
        >
          {notice.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{notice.message}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="ml-1 p-0.5 rounded-lg hover:bg-white/20 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Email Preview Modal */}
      {previewModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-bold text-sky-700">
                  <Mail className="w-4 h-4" />
                  <span>ตัวอย่างอีเมลแจ้งเตือนสต็อก (Email Preview)</span>
                </div>
                <h3 className="text-sm font-black text-slate-900 truncate mt-0.5">
                  {previewModal.loading ? "กำลังสร้างตัวอย่างจากข้อมูลสต็อกล่าสุด..." : previewModal.subject}
                </h3>
                <p className="text-[11px] text-slate-500">
                  ถึง: {previewModal.employeeName} ({previewModal.recipientEmail})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!previewModal.loading && (
              <div className="flex flex-wrap items-center gap-3 px-6 py-2.5 bg-white border-b border-slate-100 text-xs">
                <span className="px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 font-bold">
                  หมดสต็อก: {previewModal.outOfStockCount.toLocaleString()} รายการ
                </span>
                <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 font-bold">
                  ต้องซื้อ: {previewModal.mustBuyCount.toLocaleString()} รายการ
                </span>
                <span className="px-2.5 py-1 rounded-full bg-sky-100 text-sky-800 font-bold">
                  รวม: {previewModal.totalItems.toLocaleString()} รายการ (ประมาณ ฿
                  {previewModal.totalEstimatedCost.toLocaleString()})
                </span>
              </div>
            )}

            <div className="flex-1 bg-slate-100 overflow-hidden min-h-[420px]">
              {previewModal.loading ? (
                <div className="h-full flex items-center justify-center py-20 text-xs text-slate-500 gap-2">
                  <RefreshCw className="w-4 h-4 animate-spin text-sky-600" />
                  <span>กำลังดึงรายการสต็อกต้องซื้อและหมดสต็อก...</span>
                </div>
              ) : (
                <iframe
                  title="Stock Email Preview"
                  srcDoc={previewModal.html}
                  sandbox=""
                  className="w-full h-[65vh] border-0 bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Top Header & Sender Status */}
      <div className="liquid-glass rounded-3xl p-5 sm:p-6 border border-white/70 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="p-3 rounded-2xl bg-sky-500/10 text-sky-600 border border-sky-500/20 shrink-0">
              <Mail className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-black text-slate-900 tracking-tight">
                แจ้งเตือนสต็อกทางอีเมลอัตโนมัติ (Scheduled Email Alerts)
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                ส่งสรุปรายการสถานะ <strong>หมดสต็อก</strong> และ <strong>ต้องซื้อ</strong> แยกตามส่วนงานของแต่ละคนอัตโนมัติตามวันที่กำหนด (เช่น ทุกวันจันทร์)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold border border-slate-200 shadow-2xs cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>รีเฟรช</span>
            </button>

            {canManageAll && (
              <button
                type="button"
                onClick={handleRunDueNow}
                disabled={runningDue}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-60"
                title="ตรวจสอบตารางที่ถึงกำหนดส่งในวันนี้และส่งทันที"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{runningDue ? "กำลังตรวจสอบ..." : "รันรอบส่งที่ถึงกำหนดตอนนี้"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Sender Email Status Banner */}
        <div
          className={`rounded-2xl p-4 border ${
            senderStatus?.configured
              ? "bg-emerald-50/80 border-emerald-200 text-emerald-950"
              : "bg-amber-50/90 border-amber-200 text-amber-950"
          }`}
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div
                className={`p-2 rounded-xl shrink-0 ${
                  senderStatus?.configured
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-amber-100 text-amber-700"
                }`}
              >
                {senderStatus?.configured ? (
                  <ShieldCheck className="w-5 h-5" />
                ) : (
                  <Info className="w-5 h-5" />
                )}
              </div>
              <div className="text-xs space-y-0.5">
                <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                  <span>
                    {senderStatus?.configured
                      ? "ระบบอีเมลผู้ส่งพร้อมทำงานอัตโนมัติ"
                      : "ยังไม่ได้ผูกบัญชีอีเมลผู้ส่ง (ต้องตั้งค่าใน Secrets 1 ครั้ง)"}
                  </span>
                  {senderStatus?.configured && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-200/80 text-emerald-900 text-[10px] font-bold">
                      {senderStatus.provider === "gmail-smtp"
                        ? "Gmail SMTP"
                        : senderStatus.provider === "resend"
                        ? "Resend API"
                        : "SMTP"}
                    </span>
                  )}
                </div>
                <div className="text-slate-600">
                  {senderStatus?.configured ? (
                    <>
                      อีเมลผู้ส่ง:{" "}
                      <span className="font-mono font-bold text-slate-900">
                        {senderStatus.senderAddress}
                      </span>{" "}
                      · ตัวตั้งเวลาอัตโนมัติทำงานทุก 1 นาที ({senderStatus.serverTimeBangkok})
                    </>
                  ) : (
                    <>
                      สามารถตั้งตารางวัน-เวลาและดูตัวอย่างอีเมลได้ทันที และเพิ่มอีเมลผู้ส่งฟรี (แนะนำ Gmail App Password ฟรี 500 ฉบับ/วัน หรือ Resend ฟรี 3,000 ฉบับ/เดือน) เพื่อให้ระบบส่งเข้ากล่องจดหมายจริงอัตโนมัติ
                    </>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowSenderGuide((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/90 hover:bg-white text-slate-800 border border-slate-200 text-xs font-bold shrink-0 self-start md:self-center cursor-pointer"
            >
              <span>วิธีตั้งค่าอีเมลผู้ส่ง (ฟรี)</span>
              {showSenderGuide ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {showSenderGuide && (
            <div className="mt-4 pt-4 border-t border-slate-200/80 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-xl bg-white/90 border border-slate-200/80 space-y-2">
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-sky-600" />
                  <span>วิธีที่ 1 (แนะนำ · ฟรี 500 ฉบับ/วัน): ใช้ Gmail เป็นผู้ส่ง</span>
                </div>
                <ol className="list-decimal list-inside space-y-1 text-slate-600 leading-relaxed">
                  <li>
                    เลือกบัญชี Gmail ที่จะใช้ส่ง (เช่น <span className="font-mono font-semibold text-slate-800">naruecha.psy@gmail.com</span> หรือสมัคร Gmail กลางของแผนก เช่น <span className="font-mono font-semibold text-slate-800">pasaya.stock.alert@gmail.com</span>)
                  </li>
                  <li>
                    เปิด 2-Step Verification ในบัญชี Google แล้วสร้าง <strong>App Password</strong> (รหัสผ่านแอป 16 หลัก) ที่ <span className="font-mono text-sky-700">myaccount.google.com/apppasswords</span>
                  </li>
                  <li>
                    ไปที่เมนู <strong>Settings → Secrets</strong> ของแอปนี้ แล้วเพิ่มเพียง 2 ค่า:
                    <div className="mt-1 p-2 rounded-lg bg-slate-900 text-sky-200 font-mono text-[11px]">
                      <div>SMTP_USER = อีเมล Gmail ผู้ส่ง</div>
                      <div>SMTP_PASS = รหัสผ่านแอป 16 หลัก</div>
                    </div>
                  </li>
                </ol>
              </div>

              <div className="p-3.5 rounded-xl bg-white/90 border border-slate-200/80 space-y-2">
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Mail className="w-4 h-4 text-indigo-600" />
                  <span>วิธีที่ 2 (ฟรี 3,000 ฉบับ/เดือน): ใช้ Resend หรือ SMTP บริษัท</span>
                </div>
                <ul className="list-disc list-inside space-y-1 text-slate-600 leading-relaxed">
                  <li>
                    <strong>Resend API:</strong> สมัครฟรีที่ <span className="font-mono text-indigo-700">resend.com</span> แล้วเพิ่ม <span className="font-mono font-semibold">RESEND_API_KEY</span> (และ <span className="font-mono font-semibold">EMAIL_FROM</span>) ใน <strong>Settings → Secrets</strong>
                  </li>
                  <li>
                    <strong>SMTP บริษัท / Brevo / Outlook:</strong> เพิ่ม <span className="font-mono font-semibold">SMTP_HOST</span>, <span className="font-mono font-semibold">SMTP_PORT</span>, <span className="font-mono font-semibold">SMTP_USER</span>, <span className="font-mono font-semibold">SMTP_PASS</span> และ <span className="font-mono font-semibold">SMTP_FROM</span> ใน Secrets
                  </li>
                  <li>
                    รหัสผ่านและ API Key ถูกเก็บปลอดภัยบนเซิร์ฟเวอร์เท่านั้น ไม่เปิดเผยในหน้าเว็บ
                  </li>
                </ul>
              </div>
            </div>
          )}
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center gap-2 p-1 bg-slate-100/80 rounded-2xl border border-slate-200/60 w-full sm:w-fit">
          <button
            type="button"
            onClick={() => setActiveSubTab("schedules")}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              activeSubTab === "schedules"
                ? "bg-slate-900 text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>
              ตารางแจ้งเตือนรายบุคคล ({schedules.filter((s) => s.enabled).length} เปิดใช้งาน)
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab("logs")}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              activeSubTab === "logs"
                ? "bg-slate-900 text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>ประวัติการส่งอีเมล ({logs.length})</span>
          </button>
        </div>
      </div>

      {/* Inline Schedule Editor Modal/Card */}
      {editingDraft && (
        <form
          onSubmit={handleSaveSchedule}
          className="liquid-glass rounded-3xl p-6 border-2 border-sky-300/80 shadow-lg space-y-5 animate-in fade-in duration-150"
        >
          <div className="flex items-center justify-between pb-4 border-b border-slate-200/80">
            <div>
              <span className="text-[11px] font-bold text-sky-700 uppercase tracking-wider">
                ตั้งค่าตารางส่งอีเมลอัตโนมัติ
              </span>
              <h2 className="text-lg font-black text-slate-900">
                คุณ {editingDraft.employeeName}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setEditingDraft(null)}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Recipient Email */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                อีเมลผู้รับ (ของพนักงานคนนี้) <span className="text-rose-600">*</span>
              </label>
              <input
                type="email"
                required
                value={editingDraft.recipientEmail}
                onChange={(e) =>
                  setEditingDraft({ ...editingDraft, recipientEmail: e.target.value })
                }
                placeholder="เช่น name@pasaya.com หรือ name@gmail.com"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-slate-300 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>

            {/* Send Time (Thailand ICT) */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-sky-600" />
                <span>เวลาส่งอัตโนมัติ (เวลาไทย)</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="time"
                  value={editingDraft.sendTime}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, sendTime: e.target.value })
                  }
                  className="flex-1 px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
                {["08:00", "09:00", "13:00"].map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setEditingDraft({ ...editingDraft, sendTime: t })}
                    className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border cursor-pointer ${
                      editingDraft.sendTime === t
                        ? "bg-sky-600 text-white border-sky-600"
                        : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {/* Active Toggle */}
            <div className="flex flex-col justify-center">
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                สถานะการทำงานอัตโนมัติ
              </label>
              <label className="inline-flex items-center gap-2.5 p-2.5 rounded-xl bg-white border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingDraft.enabled}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, enabled: e.target.checked })
                  }
                  className="w-4 h-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span className="text-xs font-bold text-slate-800">
                  {editingDraft.enabled
                    ? "เปิดใช้งานส่งอีเมลอัตโนมัติตามกำหนด"
                    : "ปิดชั่วคราว (ไม่ส่งอัตโนมัติ)"}
                </span>
              </label>
            </div>
          </div>

          {/* Days of Week Picker */}
          <div className="p-4 rounded-2xl bg-slate-50/90 border border-slate-200/80 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-indigo-600" />
                <span>เลือกวันที่ต้องการรับแจ้งเตือน (เลือกได้หลายวัน):</span>
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingDraft({ ...editingDraft, daysOfWeek: [1] })}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                >
                  ทุกวันจันทร์
                </button>
                <button
                  type="button"
                  onClick={() => setEditingDraft({ ...editingDraft, daysOfWeek: [1, 4] })}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                >
                  จันทร์ &amp; พฤหัสฯ
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setEditingDraft({ ...editingDraft, daysOfWeek: [1, 2, 3, 4, 5] })
                  }
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                >
                  จ.-ศ. (ทุกวันทำการ)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setEditingDraft({ ...editingDraft, daysOfWeek: [0, 1, 2, 3, 4, 5, 6] })
                  }
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                >
                  ทุกวัน
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-2">
              {DAY_OPTIONS.map((d) => {
                const selected = editingDraft.daysOfWeek.includes(d.value);
                return (
                  <button
                    key={d.value}
                    type="button"
                    onClick={() => handleToggleDay(d.value)}
                    className={`py-2.5 px-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      selected
                        ? "bg-indigo-600 text-white border-indigo-600 shadow-xs"
                        : "bg-white text-slate-600 border-slate-200 hover:border-indigo-300"
                    }`}
                  >
                    <div className="sm:hidden">{d.short}</div>
                    <div className="hidden sm:block">{d.full}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Section / Lines & Suppliers Scope */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-white/90 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-sky-600" />
                  <span>ส่วนงาน / ไลน์ที่ต้องการแจ้งเตือน</span>
                </span>
                {canManageAll && (
                  <button
                    type="button"
                    onClick={() => setEditingDraft({ ...editingDraft, allowedLines: [] })}
                    className="text-[11px] font-bold text-sky-700 hover:underline cursor-pointer"
                  >
                    เลือกทุกไลน์
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                {editingDraft.allowedLines.length === 0
                  ? "กำลังแจ้งเตือนทุกไลน์ (คลิกเลือกเฉพาะไลน์ด้านล่างเพื่อกรอง)"
                  : `เลือกไว้ ${editingDraft.allowedLines.length} ส่วนงาน/ไลน์`}
              </p>
              <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pt-1">
                {selectableLines.map((line) => {
                  const active = editingDraft.allowedLines.includes(line);
                  return (
                    <button
                      key={line}
                      type="button"
                      onClick={() => handleToggleLine(line)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        active
                          ? "bg-sky-600 text-white border-sky-600"
                          : "bg-slate-50 text-slate-700 border-slate-200 hover:border-sky-300"
                      }`}
                    >
                      {line}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white/90 border border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">
                  Supplier ที่ต้องการแจ้งเตือน (ไม่บังคับ)
                </span>
                {canManageAll && (
                  <button
                    type="button"
                    onClick={() => setEditingDraft({ ...editingDraft, allowedSuppliers: [] })}
                    className="text-[11px] font-bold text-sky-700 hover:underline cursor-pointer"
                  >
                    เลือกทุก Supplier
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-500">
                {editingDraft.allowedSuppliers.length === 0
                  ? "กำลังแจ้งเตือนทุก Supplier ในส่วนงานที่เลือก"
                  : `เลือกไว้ ${editingDraft.allowedSuppliers.length} Supplier`}
              </p>
              <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pt-1">
                {selectableSuppliers.map((sup) => {
                  const active = editingDraft.allowedSuppliers.includes(sup);
                  return (
                    <button
                      key={sup}
                      type="button"
                      onClick={() => handleToggleSupplier(sup)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                        active
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300"
                      }`}
                    >
                      {sup}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Stock Status Criteria + Live Matching Summary */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-4 rounded-2xl bg-sky-50/70 border border-sky-200/80">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="inline-flex items-center gap-2 font-bold text-rose-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingDraft.includeOutOfStock}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, includeOutOfStock: e.target.checked })
                  }
                  className="rounded border-rose-300 text-rose-600 focus:ring-rose-500"
                />
                <span>แจ้งเตือนสถานะ หมดสต็อก</span>
              </label>

              <label className="inline-flex items-center gap-2 font-bold text-amber-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingDraft.includeMustBuy}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, includeMustBuy: e.target.checked })
                  }
                  className="rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                />
                <span>แจ้งเตือนสถานะ ต้องซื้อ (≤ Min)</span>
              </label>

              <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editingDraft.excludeOrdered}
                  onChange={(e) =>
                    setEditingDraft({ ...editingDraft, excludeOrdered: e.target.checked })
                  }
                  className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>ข้ามรายการที่ติ๊ก "สั่งซื้อแล้ว" ใน Lot</span>
              </label>
            </div>

            {draftLiveCounts && (
              <div className="flex items-center gap-2 text-xs font-bold shrink-0">
                <span className="text-slate-600">รายการที่เข้าเกณฑ์ตอนนี้:</span>
                <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                  หมดสต็อก {draftLiveCounts.outCount}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                  ต้องซื้อ {draftLiveCounts.buyCount}
                </span>
              </div>
            )}
          </div>

          {/* Form Buttons */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => handleOpenPreview(editingDraft)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-bold cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 text-sky-600" />
              <span>ดูตัวอย่างอีเมล</span>
            </button>

            <button
              type="button"
              onClick={() => setEditingDraft(null)}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              ยกเลิก
            </button>

            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-md cursor-pointer disabled:opacity-60"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{isSaving ? "กำลังบันทึก..." : "บันทึกการตั้งค่าแจ้งเตือน"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Sub-tab 1: Per-Person Schedules */}
      {activeSubTab === "schedules" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {visibleEmployees.map((emp) => {
            const sched = scheduleByEmployeeId.get(emp.id);
            const liveCounts = countMatchingItems({
              allowedLines: sched?.allowedLines ?? emp.allowedLines ?? [],
              allowedSuppliers: sched?.allowedSuppliers ?? emp.allowedSuppliers ?? [],
              includeOutOfStock: sched ? sched.includeOutOfStock : true,
              includeMustBuy: sched ? sched.includeMustBuy : true,
            });

            const displayLines = sched?.allowedLines ?? emp.allowedLines ?? [];
            const displaySuppliers = sched?.allowedSuppliers ?? emp.allowedSuppliers ?? [];

            return (
              <div
                key={emp.id}
                className={`liquid-glass rounded-3xl p-5 border transition-all flex flex-col justify-between gap-4 ${
                  sched?.enabled
                    ? "border-sky-200/90 shadow-sm"
                    : "border-white/70 opacity-95"
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-black text-slate-900">{emp.name}</h3>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                          {emp.department || emp.role.toUpperCase()}
                        </span>
                        {sched ? (
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              sched.enabled
                                ? "bg-emerald-100 text-emerald-800 border-emerald-200"
                                : "bg-slate-100 text-slate-500 border-slate-200"
                            }`}
                          >
                            {sched.enabled ? "เปิดส่งอัตโนมัติ" : "ปิดชั่วคราว"}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                            ยังไม่ตั้งค่าอีเมล
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-600 mt-1 flex items-center gap-1.5 font-mono">
                        <Mail className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                        <span>
                          {sched?.recipientEmail || emp.email || "ยังไม่ได้ระบุอีเมลผู้รับ"}
                        </span>
                      </div>
                    </div>

                    {sched && (
                      <button
                        type="button"
                        onClick={() => handleQuickToggleEnabled(sched)}
                        className={`px-3 py-1 rounded-xl text-[11px] font-bold border transition-colors cursor-pointer shrink-0 ${
                          sched.enabled
                            ? "bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200"
                            : "bg-slate-100 hover:bg-slate-200 text-slate-600 border-slate-200"
                        }`}
                      >
                        {sched.enabled ? "ปิดชั่วคราว" : "เปิดใช้งาน"}
                      </button>
                    )}
                  </div>

                  {/* Schedule & Scope Info */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs bg-white/80 rounded-2xl p-3 border border-slate-200/70">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">
                        รอบส่งอัตโนมัติ
                      </span>
                      <div className="font-bold text-indigo-800 mt-0.5">
                        {sched
                          ? `${formatDaysThai(sched.daysOfWeek)} · ${sched.sendTime} น.`
                          : "ยังไม่ได้กำหนดวันส่ง"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">
                        ส่งล่าสุด
                      </span>
                      <div className="font-medium text-slate-700 mt-0.5">
                        {sched?.lastSentAt ? formatThaiDateTime(sched.lastSentAt) : "ยังไม่เคยส่ง"}
                        {sched?.lastStatus === "error" && (
                          <span className="ml-1.5 text-[10px] text-rose-600 font-bold">
                            (ผิดพลาด)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="sm:col-span-2 pt-1.5 border-t border-slate-100">
                      <span className="text-[10px] font-bold text-slate-400 uppercase block">
                        ส่วนงาน / ไลน์ &amp; Supplier ที่ดูแล
                      </span>
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        {displayLines.length > 0 && !displayLines.includes("ALL") ? (
                          displayLines.map((l) => (
                            <span
                              key={l}
                              className="px-2 py-0.5 rounded-lg bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-semibold"
                            >
                              {l}
                            </span>
                          ))
                        ) : (
                          <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600 text-[11px] font-semibold">
                            ทุกไลน์
                          </span>
                        )}
                        {displaySuppliers.length > 0 && !displaySuppliers.includes("ALL") && (
                          <span className="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-semibold">
                            Supplier: {displaySuppliers.join(", ")}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Live Alert Items Badge */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="px-2.5 py-1 rounded-xl bg-rose-50 text-rose-800 border border-rose-200 font-bold">
                      หมดสต็อก: {liveCounts.outCount.toLocaleString()}
                    </span>
                    <span className="px-2.5 py-1 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 font-bold">
                      ต้องซื้อ: {liveCounts.buyCount.toLocaleString()}
                    </span>
                    {sched?.lastError && (
                      <span className="text-[11px] text-rose-600 truncate max-w-full">
                        ล่าสุด: {sched.lastError}
                      </span>
                    )}
                  </div>
                </div>

                {/* Card Footer Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200/70">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditorForEmployee(emp)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                    >
                      {sched ? <Edit2 className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                      <span>{sched ? "แก้ไขตาราง" : "ตั้งค่าส่งเมล"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleOpenPreview(
                          sched || {
                            employeeId: emp.id,
                            employeeName: emp.name,
                            recipientEmail: emp.email || "-",
                            allowedLines: emp.allowedLines || [],
                            allowedSuppliers: emp.allowedSuppliers || [],
                            includeOutOfStock: true,
                            includeMustBuy: true,
                            excludeOrdered: true,
                          }
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-bold cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 text-sky-600" />
                      <span>ดูตัวอย่าง</span>
                    </button>
                  </div>

                  {sched && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleSendTest(sched)}
                        disabled={sendingId === sched.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-2xs cursor-pointer disabled:opacity-60"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>{sendingId === sched.id ? "กำลังส่ง..." : "ส่งทันที"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteSchedule(sched)}
                        disabled={deletingId === sched.id}
                        className="p-1.5 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                        title="ลบตารางแจ้งเตือนนี้"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Sub-tab 2: Delivery History Logs */}
      {activeSubTab === "logs" && (
        <div className="liquid-glass rounded-3xl p-5 border border-white/70 shadow-sm">
          <h2 className="text-sm font-black text-slate-900 mb-3 flex items-center gap-2">
            <History className="w-4 h-4 text-sky-600" />
            <span>ประวัติการส่งอีเมลแจ้งเตือนล่าสุด</span>
          </h2>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                  <th className="py-2.5 px-3 whitespace-nowrap">วัน-เวลา (ไทย)</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">ผู้รับ / อีเมล</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap">รูปแบบ</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap">หมดสต็อก</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap">ต้องซื้อ</th>
                  <th className="py-2.5 px-3 text-center whitespace-nowrap">สถานะ</th>
                  <th className="py-2.5 px-3">รายละเอียด</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">
                      {formatThaiDateTime(log.sentAt)}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-bold text-slate-800">{log.employeeName}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {log.recipientEmail}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          log.trigger === "scheduled"
                            ? "bg-indigo-100 text-indigo-800"
                            : "bg-sky-100 text-sky-800"
                        }`}
                      >
                        {log.trigger === "scheduled" ? "อัตโนมัติ" : "ส่งทันที"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono font-bold text-rose-700">
                      {log.outOfStockCount}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono font-bold text-amber-700">
                      {log.mustBuyCount}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          log.status === "sent"
                            ? "bg-emerald-100 text-emerald-800"
                            : log.status === "skipped_empty"
                            ? "bg-slate-100 text-slate-600"
                            : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {log.status === "sent"
                          ? "ส่งสำเร็จ"
                          : log.status === "skipped_empty"
                          ? "ข้าม (ไม่มีสินค้าขาด)"
                          : "ผิดพลาด"}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-xs truncate">
                      {log.errorMessage ? (
                        <span className="text-rose-600">{log.errorMessage}</span>
                      ) : (
                        log.subject
                      )}
                    </td>
                  </tr>
                ))}

                {logs.length === 0 && (
                  <tr>
                    <td colSpan={7} className="text-center py-10 text-slate-400">
                      ยังไม่มีประวัติการส่งอีเมลแจ้งเตือน
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
