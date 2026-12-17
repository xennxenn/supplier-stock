import fs from "fs";
import path from "path";
import nodemailer from "nodemailer";
import {
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  type Firestore,
} from "firebase/firestore";
import type {
  StockItem,
  OrderStatus,
  CancelledItem,
  EmailAlertSchedule,
  EmailAlertLog,
  EmailSenderStatus,
} from "../src/types";
import { isLineAllowed, isSupplierAllowed } from "../src/utils/permissionUtils.js";

export const THAI_DAY_NAMES = [
  "อาทิตย์",
  "จันทร์",
  "อังคาร",
  "พุธ",
  "พฤหัสบดี",
  "ศุกร์",
  "เสาร์",
];

const EMAIL_REGEX = /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@<>()[\]\\,;:"']{2,}$/;

export function isValidEmail(email: unknown): email is string {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 120) return false;
  if (/[\r\n]/.test(trimmed)) return false;
  return EMAIL_REGEX.test(trimmed);
}

export function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface BangkokTimeInfo {
  dateKey: string; // YYYY-MM-DD
  dayOfWeek: number; // 0=Sun..6=Sat
  hour: number;
  minute: number;
  minutesOfDay: number;
  formattedDateTime: string;
  thaiDateLabel: string;
}

export function getBangkokTime(now = new Date()): BangkokTimeInfo {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hourNum = parseInt(get("hour"), 10) % 24;
  const minuteNum = parseInt(get("minute"), 10) || 0;
  const weekdayStr = get("weekday");
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const dayOfWeek = weekdayMap[weekdayStr] ?? 0;
  const dateKey = `${year}-${month}-${day}`;

  const thaiDateLabel = new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);

  const hh = String(hourNum).padStart(2, "0");
  const mm = String(minuteNum).padStart(2, "0");

  return {
    dateKey,
    dayOfWeek,
    hour: hourNum,
    minute: minuteNum,
    minutesOfDay: hourNum * 60 + minuteNum,
    formattedDateTime: `${dateKey} ${hh}:${mm} น. (ICT)`,
    thaiDateLabel,
  };
}

export function parseSendTimeToMinutes(sendTime: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(String(sendTime || "").trim());
  if (!m) return 8 * 60;
  const h = Math.min(23, Math.max(0, parseInt(m[1], 10)));
  const min = Math.min(59, Math.max(0, parseInt(m[2], 10)));
  return h * 60 + min;
}

function normalizeSmtpHost(rawHost: string): string {
  let host = (rawHost || "").trim();
  if (!host) return "";
  host = host.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").trim().toLowerCase();
  // Strip accidental port suffix if user wrote host:port
  host = host.replace(/:\d+$/, "");
  // Auto-correct common Gmail website URL mistakes to Gmail SMTP host
  if (
    host === "gmail.com" ||
    host === "www.gmail.com" ||
    host === "mail.google.com" ||
    host === "google.com"
  ) {
    return "smtp.gmail.com";
  }
  return host;
}

export function getSenderStatus(): EmailSenderStatus {
  const smtpUser = (process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  const smtpHost = normalizeSmtpHost(process.env.SMTP_HOST || "");
  const smtpFrom = (process.env.SMTP_FROM || "").trim();
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const emailFrom = (process.env.EMAIL_FROM || "").trim();

  const bkk = getBangkokTime();

  if (smtpUser && smtpPass) {
    const isGmail =
      !smtpHost ||
      smtpHost.includes("gmail.com") ||
      smtpUser.toLowerCase().endsWith("@gmail.com");
    return {
      configured: true,
      provider: isGmail ? "gmail-smtp" : "smtp",
      senderAddress: smtpFrom || `PASAYA Stock Alert <${smtpUser}>`,
      timezone: "Asia/Bangkok (UTC+7)",
      serverTimeBangkok: bkk.formattedDateTime,
      schedulerRunning: true,
      cronProtected: Boolean((process.env.CRON_SECRET || "").trim()),
    };
  }

  if (resendKey) {
    return {
      configured: true,
      provider: "resend",
      senderAddress: emailFrom || smtpFrom || "PASAYA Stock Alert <onboarding@resend.dev>",
      timezone: "Asia/Bangkok (UTC+7)",
      serverTimeBangkok: bkk.formattedDateTime,
      schedulerRunning: true,
      cronProtected: Boolean((process.env.CRON_SECRET || "").trim()),
    };
  }

  return {
    configured: false,
    provider: "none",
    senderAddress: null,
    timezone: "Asia/Bangkok (UTC+7)",
    serverTimeBangkok: bkk.formattedDateTime,
    schedulerRunning: true,
    cronProtected: Boolean((process.env.CRON_SECRET || "").trim()),
  };
}

export interface AlertStockRow {
  barcode: string;
  name: string;
  line: string;
  supplier: string;
  unit: string;
  currentBalance: number;
  minStock: number;
  shortage: number;
  unitCost: number;
  estimatedCost: number;
  alertType: "out" | "must_buy";
  isOrdered: boolean;
  lotNumber: string;
}

export function filterAlertItemsForSchedule(
  stockItems: StockItem[],
  orderStatuses: OrderStatus[],
  schedule: Pick<
    EmailAlertSchedule,
    "allowedLines" | "allowedSuppliers" | "includeOutOfStock" | "includeMustBuy" | "excludeOrdered"
  >,
  cancelledBarcodes?: Set<string>
): {
  outOfStock: AlertStockRow[];
  mustBuy: AlertStockRow[];
  allRows: AlertStockRow[];
  totalEstimatedCost: number;
} {
  const orderMap = new Map<string, OrderStatus>();
  for (const os of orderStatuses) {
    if (os && os.barcode && os.isOrdered) {
      orderMap.set(String(os.barcode).trim().toLowerCase(), os);
    }
  }

  const outOfStock: AlertStockRow[] = [];
  const mustBuy: AlertStockRow[] = [];

  for (const item of stockItems) {
    const bKey = String(item.barcode || "").trim().toLowerCase();
    // 0. Skip discontinued / cancelled items
    if (bKey && cancelledBarcodes && cancelledBarcodes.has(bKey)) continue;

    // 1. Section / line scope filter
    if (!isLineAllowed(item.line, schedule.allowedLines)) continue;

    // 2. Supplier scope filter
    const hasLineRestriction =
      Array.isArray(schedule.allowedLines) &&
      schedule.allowedLines.length > 0 &&
      !schedule.allowedLines.includes("ALL");
    if (!isSupplierAllowed(item.supplier, schedule.allowedSuppliers, hasLineRestriction)) {
      continue;
    }

    const balance = Number(item.currentBalance ?? 0);
    const minStock = Number(item.minStock ?? 0);

    let alertType: "out" | "must_buy" | null = null;
    if (balance <= 0) {
      if (schedule.includeOutOfStock) alertType = "out";
    } else if (minStock > 0 && balance <= minStock) {
      if (schedule.includeMustBuy) alertType = "must_buy";
    }

    if (!alertType) continue;

    const orderInfo = orderMap.get(bKey);
    const isOrdered = Boolean(orderInfo?.isOrdered);

    if (schedule.excludeOrdered && isOrdered) continue;

    const targetQty = Math.max(minStock, 1);
    const shortage = Math.max(1, Math.ceil(targetQty - Math.max(0, balance)));
    const unitCost = Number(item.unitCost ?? 0);
    const row: AlertStockRow = {
      barcode: item.barcode || "-",
      name: item.name || "-",
      line: item.line || "-",
      supplier: item.supplier || "-",
      unit: item.unit || "ชิ้น",
      currentBalance: balance,
      minStock,
      shortage,
      unitCost,
      estimatedCost: Math.round(shortage * unitCost),
      alertType,
      isOrdered,
      lotNumber: orderInfo?.lotNumber || "",
    };

    if (alertType === "out") outOfStock.push(row);
    else mustBuy.push(row);
  }

  outOfStock.sort((a, b) => b.estimatedCost - a.estimatedCost || a.line.localeCompare(b.line, "th"));
  mustBuy.sort((a, b) => b.estimatedCost - a.estimatedCost || a.line.localeCompare(b.line, "th"));

  const allRows = [...outOfStock, ...mustBuy];
  const totalEstimatedCost = allRows.reduce((sum, r) => sum + r.estimatedCost, 0);

  return { outOfStock, mustBuy, allRows, totalEstimatedCost };
}

export function buildAlertEmailContent(
  schedule: EmailAlertSchedule,
  filtered: ReturnType<typeof filterAlertItemsForSchedule>,
  appUrl?: string
): { subject: string; html: string; text: string } {
  const bkk = getBangkokTime();
  const outCount = filtered.outOfStock.length;
  const buyCount = filtered.mustBuy.length;
  const totalCount = filtered.allRows.length;

  const lineSummary =
    schedule.allowedLines && schedule.allowedLines.length > 0 && !schedule.allowedLines.includes("ALL")
      ? schedule.allowedLines.join(", ")
      : "ทุกส่วนงาน / ทุกไลน์";

  const supplierSummary =
    schedule.allowedSuppliers &&
    schedule.allowedSuppliers.length > 0 &&
    !schedule.allowedSuppliers.includes("ALL")
      ? schedule.allowedSuppliers.join(", ")
      : "ทุก Supplier";

  const subject = `[แจ้งเตือนสต็อก] หมดสต็อก ${outCount} · ต้องซื้อ ${buyCount} รายการ (${lineSummary}) - ${bkk.dateKey}`;

  const safeUrl =
    appUrl && /^https?:\/\//i.test(appUrl) ? appUrl : "";

  // Group all rows by Supplier so each Supplier has its own clear table
  const UNSPECIFIED_SUPPLIER = "ไม่ระบุ Supplier";
  interface SupplierGroup {
    supplier: string;
    rows: AlertStockRow[];
    outCount: number;
    buyCount: number;
    estimatedCost: number;
  }

  const groupMap = new Map<string, SupplierGroup>();
  for (const row of filtered.allRows) {
    const rawSup = String(row.supplier || "").trim();
    const supName = !rawSup || rawSup === "-" ? UNSPECIFIED_SUPPLIER : rawSup;
    let grp = groupMap.get(supName);
    if (!grp) {
      grp = { supplier: supName, rows: [], outCount: 0, buyCount: 0, estimatedCost: 0 };
      groupMap.set(supName, grp);
    }
    grp.rows.push(row);
    if (row.alertType === "out") grp.outCount += 1;
    else grp.buyCount += 1;
    grp.estimatedCost += row.estimatedCost;
  }

  // Sort supplier groups: specified suppliers first (alphabetical Thai, or urgent first — alphabetical makes procurement lookup super easy, unspecified last)
  const supplierGroups = Array.from(groupMap.values()).sort((a, b) => {
    if (a.supplier === UNSPECIFIED_SUPPLIER && b.supplier !== UNSPECIFIED_SUPPLIER) return 1;
    if (b.supplier === UNSPECIFIED_SUPPLIER && a.supplier !== UNSPECIFIED_SUPPLIER) return -1;
    return a.supplier.localeCompare(b.supplier, "th");
  });

  // Within each supplier group, show "หมดสต็อก" first, then "ต้องซื้อ", sorted by cost desc
  for (const grp of supplierGroups) {
    grp.rows.sort((a, b) => {
      if (a.alertType !== b.alertType) return a.alertType === "out" ? -1 : 1;
      return b.estimatedCost - a.estimatedCost || a.name.localeCompare(b.name, "th");
    });
  }

  const MAX_TOTAL_ROWS = 220;
  let renderedRowCount = 0;
  let hiddenCount = 0;

  // Compact Supplier Summary Table at top (when 2+ suppliers)
  const supplierOverviewHtml =
    supplierGroups.length > 1
      ? `<div style="margin-bottom:20px;border:1px solid #cbd5e1;border-radius:12px;overflow:hidden;">
          <div style="background:#f1f5f9;padding:10px 14px;font-size:12px;font-weight:800;color:#0f172a;border-bottom:1px solid #cbd5e1;">
            สรุปรายการแยกตาม Supplier (${supplierGroups.length.toLocaleString()} ราย)
          </div>
          <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;font-size:12px;">
            <thead>
              <tr style="background:#f8fafc;color:#475569;border-bottom:1px solid #e2e8f0;font-size:11px;">
                <th style="padding:7px 10px;text-align:left;">Supplier</th>
                <th style="padding:7px 8px;text-align:center;">หมดสต็อก</th>
                <th style="padding:7px 8px;text-align:center;">ต้องซื้อ</th>
                <th style="padding:7px 8px;text-align:right;">รวม</th>
                <th style="padding:7px 10px;text-align:right;">ประมาณการ</th>
              </tr>
            </thead>
            <tbody>
              ${supplierGroups
                .map(
                  (grp, gIdx) => `
                <tr style="border-bottom:1px solid #f1f5f9;background:${gIdx % 2 === 0 ? "#ffffff" : "#f8fafc"};">
                  <td style="padding:7px 10px;font-weight:700;color:#0f172a;">${gIdx + 1}. ${escapeHtml(grp.supplier)}</td>
                  <td style="padding:7px 8px;text-align:center;font-weight:700;color:${grp.outCount > 0 ? "#be123c" : "#94a3b8"};">${grp.outCount.toLocaleString()}</td>
                  <td style="padding:7px 8px;text-align:center;font-weight:700;color:${grp.buyCount > 0 ? "#b45309" : "#94a3b8"};">${grp.buyCount.toLocaleString()}</td>
                  <td style="padding:7px 8px;text-align:right;font-weight:700;color:#0369a1;">${grp.rows.length.toLocaleString()}</td>
                  <td style="padding:7px 10px;text-align:right;font-family:monospace;color:#334155;">฿${grp.estimatedCost.toLocaleString()}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`
      : "";

  // Individual table card per Supplier
  const supplierTablesHtml = supplierGroups
    .map((grp, gIdx) => {
      const remainingBudget = Math.max(0, MAX_TOTAL_ROWS - renderedRowCount);
      const visibleRows = grp.rows.slice(0, remainingBudget);
      const groupHidden = Math.max(0, grp.rows.length - visibleRows.length);
      renderedRowCount += visibleRows.length;
      hiddenCount += groupHidden;

      const rowsHtml = visibleRows
        .map((r, idx) => {
          const statusBadge =
            r.alertType === "out"
              ? `<span style="display:inline-block;padding:3px 8px;border-radius:999px;background:#ffe4e6;color:#be123c;font-weight:700;font-size:11px;white-space:nowrap;">หมดสต็อก</span>`
              : `<span style="display:inline-block;padding:3px 8px;border-radius:999px;background:#fef3c7;color:#b45309;font-weight:700;font-size:11px;white-space:nowrap;">ต้องซื้อ</span>`;

          const orderedTag = r.isOrdered
            ? `<div style="font-size:10px;color:#047857;margin-top:2px;">สั่งแล้ว${r.lotNumber ? ` (${escapeHtml(r.lotNumber)})` : ""}</div>`
            : "";

          return `
            <tr style="border-bottom:1px solid #e2e8f0;background:${idx % 2 === 0 ? "#ffffff" : "#f8fafc"};">
              <td style="padding:8px 6px;text-align:center;color:#64748b;font-size:12px;">${idx + 1}</td>
              <td style="padding:8px 8px;font-family:monospace;font-size:12px;color:#0f172a;white-space:nowrap;">${escapeHtml(r.barcode)}</td>
              <td style="padding:8px 8px;font-size:12px;color:#0f172a;font-weight:600;">${escapeHtml(r.name)}</td>
              <td style="padding:8px 8px;font-size:12px;color:#334155;">${escapeHtml(r.line)}</td>
              <td style="padding:8px 8px;text-align:center;">${statusBadge}${orderedTag}</td>
              <td style="padding:8px 8px;text-align:right;font-family:monospace;font-weight:700;color:${r.currentBalance <= 0 ? "#be123c" : "#b45309"};">${r.currentBalance.toLocaleString()} ${escapeHtml(r.unit)}</td>
              <td style="padding:8px 8px;text-align:right;font-family:monospace;color:#475569;">${r.minStock.toLocaleString()}</td>
              <td style="padding:8px 8px;text-align:right;font-family:monospace;font-weight:700;color:#0369a1;">${r.shortage.toLocaleString()}</td>
            </tr>`;
        })
        .join("");

      const groupSummaryBadges = [
        grp.outCount > 0
          ? `<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#ffe4e6;color:#9f1239;font-size:11px;font-weight:700;margin-left:6px;">หมดสต็อก ${grp.outCount}</span>`
          : "",
        grp.buyCount > 0
          ? `<span style="display:inline-block;padding:2px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;margin-left:6px;">ต้องซื้อ ${grp.buyCount}</span>`
          : "",
      ]
        .filter(Boolean)
        .join("");

      return `
        <div style="margin-bottom:20px;border:1px solid #cbd5e1;border-radius:12px;overflow:hidden;">
          <div style="background:#0f172a;color:#ffffff;padding:11px 16px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
              <tr>
                <td style="font-size:14px;font-weight:800;color:#ffffff;">
                  ${gIdx + 1}. Supplier: ${escapeHtml(grp.supplier)}
                  ${groupSummaryBadges}
                </td>
                <td style="text-align:right;font-size:12px;color:#bae6fd;font-weight:700;white-space:nowrap;">
                  รวม ${grp.rows.length.toLocaleString()} รายการ · ฿${grp.estimatedCost.toLocaleString()}
                </td>
              </tr>
            </table>
          </div>
          ${
            visibleRows.length > 0
              ? `<div style="overflow-x:auto;">
                  <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">
                    <thead>
                      <tr style="background:#f1f5f9;color:#334155;font-size:11px;text-transform:uppercase;border-bottom:2px solid #cbd5e1;">
                        <th style="padding:9px 6px;text-align:center;">#</th>
                        <th style="padding:9px 8px;text-align:left;">บาร์โค้ด</th>
                        <th style="padding:9px 8px;text-align:left;">ชื่อรายการสินค้า</th>
                        <th style="padding:9px 8px;text-align:left;">ไลน์</th>
                        <th style="padding:9px 8px;text-align:center;">สถานะ</th>
                        <th style="padding:9px 8px;text-align:right;">คงเหลือ</th>
                        <th style="padding:9px 8px;text-align:right;">Min</th>
                        <th style="padding:9px 8px;text-align:right;">ขาด/ควรสั่ง</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${rowsHtml}
                    </tbody>
                  </table>
                </div>`
              : ""
          }
          ${
            groupHidden > 0
              ? `<div style="padding:8px 14px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;text-align:center;">
                  ...และอีก ${groupHidden.toLocaleString()} รายการของ ${escapeHtml(grp.supplier)} (ตรวจสอบทั้งหมดได้ในระบบ)
                </div>`
              : ""
          }
        </div>`;
    })
    .join("");

  const html = `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:16px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Noto Sans Thai',sans-serif;color:#0f172a;">
  <div style="max-width:860px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #cbd5e1;">
    <div style="background:linear-gradient(135deg,#0f172a 0%,#0369a1 100%);padding:24px 28px;color:#ffffff;">
      <div style="font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#bae6fd;font-weight:700;">PASAYA ACCESSORIES STOCK ALERT</div>
      <h1 style="margin:6px 0 4px 0;font-size:20px;font-weight:800;">แจ้งเตือนรายการสต็อกต้องสั่งซื้อ &amp; หมดสต็อก (แยกตาม Supplier)</h1>
      <div style="font-size:13px;color:#e2e8f0;">เรียนคุณ ${escapeHtml(schedule.employeeName)} · ${escapeHtml(bkk.thaiDateLabel)}</div>
    </div>

    <div style="padding:20px 28px;">
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 16px;margin-bottom:18px;font-size:12px;color:#334155;">
        <div><strong>ส่วนงาน/ไลน์ที่ดูแล:</strong> ${escapeHtml(lineSummary)}</div>
        <div style="margin-top:4px;"><strong>Supplier:</strong> ${escapeHtml(supplierSummary)} (พบ ${supplierGroups.length.toLocaleString()} Supplier)</div>
        <div style="margin-top:4px;"><strong>เงื่อนไข:</strong> ${schedule.excludeOrdered ? "เฉพาะรายการที่ยังไม่ได้สั่งซื้อ · ไม่รวมรายการที่ยกเลิก" : "รวมทุกรายการที่เข้าเกณฑ์ · ไม่รวมรายการที่ยกเลิก"}</div>
      </div>

      <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:20px;">
        <tr>
          <td width="33%" style="padding-right:8px;">
            <div style="background:#fff1f2;border:1px solid #fecdd3;border-radius:12px;padding:14px;text-align:center;">
              <div style="font-size:11px;color:#9f1239;font-weight:700;">หมดสต็อก (Out of Stock)</div>
              <div style="font-size:26px;font-weight:900;color:#be123c;margin-top:4px;">${outCount.toLocaleString()}</div>
            </div>
          </td>
          <td width="33%" style="padding:0 4px;">
            <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:14px;text-align:center;">
              <div style="font-size:11px;color:#92400e;font-weight:700;">ต้องซื้อ (Low Stock)</div>
              <div style="font-size:26px;font-weight:900;color:#b45309;margin-top:4px;">${buyCount.toLocaleString()}</div>
            </div>
          </td>
          <td width="34%" style="padding-left:8px;">
            <div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;padding:14px;text-align:center;">
              <div style="font-size:11px;color:#075985;font-weight:700;">รวมทั้งหมด (${supplierGroups.length} Supplier)</div>
              <div style="font-size:22px;font-weight:900;color:#0369a1;margin-top:4px;">${totalCount.toLocaleString()} รายการ</div>
              <div style="font-size:11px;color:#0284c7;">฿${filtered.totalEstimatedCost.toLocaleString()}</div>
            </div>
          </td>
        </tr>
      </table>

      ${
        totalCount > 0
          ? `${supplierOverviewHtml}${supplierTablesHtml}`
          : `<div style="padding:28px;text-align:center;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;color:#065f46;font-weight:700;">
              ไม่พบรายการสินค้าหมดสต็อกหรือต้องสั่งซื้อในส่วนงานที่กำหนดในขณะนี้
            </div>`
      }

      ${
        hiddenCount > 0
          ? `<div style="margin-top:12px;font-size:12px;color:#64748b;text-align:center;">
              แสดง ${renderedRowCount.toLocaleString()} รายการแรก (ยังมีอีก ${hiddenCount.toLocaleString()} รายการ สามารถตรวจสอบทั้งหมดได้ในระบบ)
            </div>`
          : ""
      }

      ${
        safeUrl
          ? `<div style="margin-top:22px;text-align:center;">
              <a href="${escapeHtml(safeUrl)}" style="display:inline-block;padding:12px 24px;border-radius:10px;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;">
                เปิดระบบ Accessories Stock เพื่อสร้างใบสั่งซื้อ
              </a>
            </div>`
          : ""
      }
    </div>

    <div style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:14px 28px;font-size:11px;color:#64748b;text-align:center;">
      อีเมลนี้ส่งโดยระบบแจ้งเตือนสต็อกอัตโนมัติ (PASAYA Accessories Stock) · เวลาประเทศไทย ${escapeHtml(bkk.formattedDateTime)}
    </div>
  </div>
</body>
</html>`;

  const textLines = [
    `แจ้งเตือนรายการสต็อกต้องสั่งซื้อ & หมดสต็อก (${bkk.thaiDateLabel})`,
    `เรียนคุณ ${schedule.employeeName}`,
    `ส่วนงาน: ${lineSummary} | Supplier: ${supplierSummary}`,
    `สรุป: หมดสต็อก ${outCount} รายการ, ต้องซื้อ ${buyCount} รายการ (รวม ${totalCount} รายการ จาก ${supplierGroups.length} Supplier)`,
    "",
  ];

  supplierGroups.forEach((grp, gIdx) => {
    textLines.push(
      `=== ${gIdx + 1}. Supplier: ${grp.supplier} (หมดสต็อก ${grp.outCount}, ต้องซื้อ ${grp.buyCount}, รวม ${grp.rows.length} รายการ) ===`
    );
    grp.rows.slice(0, 30).forEach((r, i) => {
      textLines.push(
        `  ${i + 1}. [${r.alertType === "out" ? "หมดสต็อก" : "ต้องซื้อ"}] ${r.barcode} - ${r.name} (${r.line}) | คงเหลือ ${r.currentBalance} / Min ${r.minStock} ${r.unit} | ควรสั่ง ${r.shortage}`
      );
    });
    if (grp.rows.length > 30) {
      textLines.push(`  ...และอีก ${grp.rows.length - 30} รายการ`);
    }
    textLines.push("");
  });

  if (safeUrl) textLines.push(`เปิดระบบ: ${safeUrl}`);

  return { subject, html, text: textLines.join("\n") };
}

export async function deliverEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<{ provider: string; messageId?: string }> {
  if (!isValidEmail(params.to)) {
    throw new Error("รูปแบบอีเมลผู้รับไม่ถูกต้อง");
  }

  const smtpUser = (process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  const smtpHost = normalizeSmtpHost(process.env.SMTP_HOST || "");
  const smtpPort = parseInt((process.env.SMTP_PORT || "").trim(), 10);
  const smtpSecureRaw = (process.env.SMTP_SECURE || "").trim().toLowerCase();
  const smtpFrom = (process.env.SMTP_FROM || "").trim();
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const emailFrom = (process.env.EMAIL_FROM || "").trim();

  // 1. SMTP (Gmail App Password / Brevo / Outlook / Company SMTP)
  if (smtpUser && smtpPass) {
    const resolvedHost = smtpHost || "smtp.gmail.com";
    const isGmailHost = resolvedHost.includes("gmail");
    const resolvedPort = !isNaN(smtpPort) && smtpPort > 0 ? smtpPort : 465;
    const resolvedSecure =
      smtpSecureRaw === "true"
        ? true
        : smtpSecureRaw === "false"
        ? false
        : resolvedPort === 465;

    // Google displays 16-char App Passwords with spaces (e.g. "abcd efgh ijkl mnop") — strip spaces automatically
    const normalizedPass = isGmailHost ? smtpPass.replace(/\s+/g, "") : smtpPass;

    const transporter = nodemailer.createTransport({
      host: resolvedHost,
      port: resolvedPort,
      secure: resolvedSecure,
      auth: {
        user: smtpUser,
        pass: normalizedPass,
      },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
    });

    try {
      const info = await transporter.sendMail({
        from: smtpFrom || `PASAYA Stock Alert <${smtpUser}>`,
        to: params.to.trim(),
        subject: params.subject,
        text: params.text,
        html: params.html,
      });

      return {
        provider: isGmailHost ? "gmail-smtp" : "smtp",
        messageId: info.messageId,
      };
    } catch (err: any) {
      const msg = String(err?.message || err || "");
      if (msg.includes("534-5.7.9") || msg.includes("Application-specific password required")) {
        throw new Error(
          "Gmail ปฏิเสธรหัสผ่านปกติ (534-5.7.9): ต้องใช้ App Password 16 หลักแทนรหัสผ่าน Gmail ปกติ — ให้ไปที่ myaccount.google.com/apppasswords สร้างรหัส 16 หลัก แล้วนำมาแทนที่ค่า SMTP_PASS ใน Settings -> Secrets"
        );
      }
      if (msg.includes("535-5.7.8") || msg.includes("Username and Password not accepted")) {
        throw new Error(
          "เข้าสู่ระบบ Gmail SMTP ไม่สำเร็จ (535-5.7.8): กรุณาตรวจสอบว่า SMTP_USER เป็นอีเมล Gmail ที่ตรงกับบัญชีที่สร้าง App Password และ SMTP_PASS เป็นรหัส App Password 16 หลักล่าสุด"
        );
      }
      throw err;
    }
  }

  // 2. Resend REST API
  if (resendKey) {
    const from = emailFrom || smtpFrom || "PASAYA Stock Alert <onboarding@resend.dev>";
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [params.to.trim()],
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
    });

    const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string; error?: string };
    if (!response.ok) {
      throw new Error(body.message || body.error || `Resend API error (${response.status})`);
    }

    return {
      provider: "resend",
      messageId: body.id,
    };
  }

  throw new Error(
    "ยังไม่ได้ตั้งค่าอีเมลผู้ส่งใน Secrets (กรุณาเพิ่ม SMTP_USER และ SMTP_PASS สำหรับ Gmail App Password หรือ RESEND_API_KEY ใน Settings -> Secrets)"
  );
}

export class EmailAlertStore {
  private schedulesFile: string;
  private logsFile: string;
  private cancelledFile: string;

  constructor(private db: Firestore, dataDir: string) {
    this.schedulesFile = path.join(dataDir, "email_alert_schedules.json");
    this.logsFile = path.join(dataDir, "email_alert_logs.json");
    this.cancelledFile = path.join(dataDir, "cancelled_items.json");
  }

  private getCancelledDocId(barcode: string): string {
    const clean = String(barcode || "").trim();
    if (!clean) return "unknown_barcode";
    return clean.replace(/\//g, "_SLASH_");
  }

  async getCancelledItems(): Promise<CancelledItem[]> {
    const map = new Map<string, CancelledItem>();

    if (fs.existsSync(this.cancelledFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.cancelledFile, "utf-8"));
        if (Array.isArray(raw)) {
          for (const item of raw) {
            if (item && item.barcode && item.isCancelled) {
              map.set(String(item.barcode).trim().toLowerCase(), item as CancelledItem);
            }
          }
        }
      } catch (e) {
        console.warn("Failed reading local cancelled items:", e);
      }
    }

    try {
      const snap = await getDocs(collection(this.db, "cancelledItems"));
      const freshList: CancelledItem[] = [];
      snap.docs.forEach((d) => {
        const data = d.data() as CancelledItem;
        if (data && data.barcode && data.isCancelled) {
          freshList.push(data);
        }
      });
      try {
        fs.writeFileSync(this.cancelledFile, JSON.stringify(freshList, null, 2), "utf-8");
      } catch {}
      return freshList;
    } catch (err) {
      console.warn("Could not load cancelledItems from Firestore:", err);
    }

    return Array.from(map.values());
  }

  async getCancelledBarcodeSet(): Promise<Set<string>> {
    const list = await this.getCancelledItems();
    const set = new Set<string>();
    for (const item of list) {
      if (item && item.isCancelled && item.barcode) {
        set.add(String(item.barcode).trim().toLowerCase());
      }
    }
    return set;
  }

  async setCancelledItem(entry: CancelledItem): Promise<CancelledItem> {
    const cleanBarcode = String(entry.barcode || "").trim();
    const key = cleanBarcode.toLowerCase();
    const cleanEntry: CancelledItem = {
      barcode: cleanBarcode,
      name: entry.name ? String(entry.name).slice(0, 240) : "",
      isCancelled: Boolean(entry.isCancelled),
      reason: entry.reason ? String(entry.reason).slice(0, 240) : "",
      cancelledBy: entry.cancelledBy ? String(entry.cancelledBy).slice(0, 120) : "",
      updatedAt: entry.updatedAt || new Date().toISOString(),
    };

    // Update local disk cache
    try {
      let existing: CancelledItem[] = [];
      if (fs.existsSync(this.cancelledFile)) {
        existing = JSON.parse(fs.readFileSync(this.cancelledFile, "utf-8")) || [];
      }
      const without = existing.filter(
        (x) => String(x?.barcode || "").trim().toLowerCase() !== key
      );
      const next = cleanEntry.isCancelled ? [cleanEntry, ...without] : without;
      fs.writeFileSync(this.cancelledFile, JSON.stringify(next, null, 2), "utf-8");
    } catch (e) {
      console.warn("Failed updating local cancelled items:", e);
    }

    // Update Firestore
    try {
      const ref = doc(this.db, "cancelledItems", this.getCancelledDocId(cleanBarcode));
      if (cleanEntry.isCancelled) {
        await setDoc(ref, cleanEntry);
      } else {
        await deleteDoc(ref);
      }
    } catch (err) {
      console.warn("Failed syncing cancelledItem to Firestore:", err);
    }

    return cleanEntry;
  }

  async getSchedules(): Promise<EmailAlertSchedule[]> {
    const map = new Map<string, EmailAlertSchedule>();

    if (fs.existsSync(this.schedulesFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.schedulesFile, "utf-8"));
        if (Array.isArray(raw)) {
          for (const item of raw) {
            if (item && item.id) map.set(item.id, item as EmailAlertSchedule);
          }
        }
      } catch (e) {
        console.warn("Failed reading local email schedules:", e);
      }
    }

    try {
      const snap = await getDocs(collection(this.db, "emailAlertSchedules"));
      snap.docs.forEach((d) => {
        const data = d.data() as EmailAlertSchedule;
        if (data && data.id) map.set(data.id, data);
      });
    } catch (err) {
      console.warn("Could not load emailAlertSchedules from Firestore:", err);
    }

    return Array.from(map.values()).sort((a, b) =>
      (a.employeeName || "").localeCompare(b.employeeName || "", "th")
    );
  }

  async saveSchedule(schedule: EmailAlertSchedule): Promise<EmailAlertSchedule> {
    const clean: EmailAlertSchedule = {
      ...schedule,
      updatedAt: new Date().toISOString(),
    };

    try {
      const existing = await this.getSchedules();
      const merged = [clean, ...existing.filter((s) => s.id !== clean.id)];
      fs.writeFileSync(this.schedulesFile, JSON.stringify(merged, null, 2), "utf-8");
    } catch (e) {
      console.warn("Failed saving email schedule locally:", e);
    }

    try {
      await setDoc(doc(this.db, "emailAlertSchedules", clean.id), clean);
    } catch (err) {
      console.error("Failed saving emailAlertSchedule to Firestore:", err);
    }

    return clean;
  }

  async deleteSchedule(id: string): Promise<void> {
    try {
      if (fs.existsSync(this.schedulesFile)) {
        const raw = JSON.parse(fs.readFileSync(this.schedulesFile, "utf-8"));
        if (Array.isArray(raw)) {
          const remaining = raw.filter((s: EmailAlertSchedule) => s.id !== id);
          fs.writeFileSync(this.schedulesFile, JSON.stringify(remaining, null, 2), "utf-8");
        }
      }
    } catch (e) {
      console.warn("Failed deleting email schedule locally:", e);
    }

    try {
      await deleteDoc(doc(this.db, "emailAlertSchedules", id));
    } catch (err) {
      console.error("Failed deleting emailAlertSchedule from Firestore:", err);
    }
  }

  async getLogs(maxLogs = 100): Promise<EmailAlertLog[]> {
    const map = new Map<string, EmailAlertLog>();

    if (fs.existsSync(this.logsFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.logsFile, "utf-8"));
        if (Array.isArray(raw)) {
          for (const item of raw) {
            if (item && item.id) map.set(item.id, item as EmailAlertLog);
          }
        }
      } catch (e) {
        console.warn("Failed reading local email logs:", e);
      }
    }

    try {
      const snap = await getDocs(collection(this.db, "emailAlertLogs"));
      snap.docs.forEach((d) => {
        const data = d.data() as EmailAlertLog;
        if (data && data.id) map.set(data.id, data);
      });
    } catch (err) {
      console.warn("Could not load emailAlertLogs from Firestore:", err);
    }

    return Array.from(map.values())
      .sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime())
      .slice(0, maxLogs);
  }

  async appendLog(log: EmailAlertLog): Promise<EmailAlertLog> {
    try {
      let existing: EmailAlertLog[] = [];
      if (fs.existsSync(this.logsFile)) {
        existing = JSON.parse(fs.readFileSync(this.logsFile, "utf-8")) || [];
      }
      const next = [log, ...existing.filter((l) => l.id !== log.id)].slice(0, 200);
      fs.writeFileSync(this.logsFile, JSON.stringify(next, null, 2), "utf-8");
    } catch (e) {
      console.warn("Failed writing local email log:", e);
    }

    try {
      await setDoc(doc(this.db, "emailAlertLogs", log.id), log);
    } catch (err) {
      console.warn("Failed writing emailAlertLog to Firestore:", err);
    }

    return log;
  }
}
