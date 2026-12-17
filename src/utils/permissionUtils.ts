import type { Employee, PermissionKey, NavTab, StockItem, Transaction } from "../types";
import { matchesLineMulti, matchesExactOrTokenMulti } from "./filterUtils.js";

export const PERMISSION_DEFINITIONS: Array<{
  key: PermissionKey;
  label: string;
  category: "เมนูหลัก (Navigation Tabs)" | "สิทธิ์การดำเนินการ (Actions)";
  description: string;
}> = [
  {
    key: "viewDashboard",
    label: "ดูแดชบอร์ดภาพรวม",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้าแดชบอร์ดสรุปยอด มูลค่าสต็อก และภาพรวมคลัง",
  },
  {
    key: "viewStock",
    label: "ดูรายการสต็อก (Stock List)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้ารายการสินค้าคงเหลือ ค้นหา และตรวจสอบจำนวน",
  },
  {
    key: "viewTransactions",
    label: "ดูรายการเบิกจ่าย (Transactions)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้ารายการประวัติการรับเข้า-เบิกจ่ายสินค้าทั้งหมด",
  },
  {
    key: "viewAlerts",
    label: "ดูเตือนสั่งซื้อ (Low Stock Alerts)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้ารายการสินค้าที่สต็อกต่ำกว่าเกณฑ์ Min Stock",
  },
  {
    key: "viewForecast",
    label: "ดูพยากรณ์สั่งซื้อ (Forecast)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้าพยากรณ์ความต้องการและแผนการสั่งซื้อสินค้า",
  },
  {
    key: "purchaseOrders",
    label: "ดูและสร้างใบสั่งซื้อ (Purchase Orders)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้าระบบใบสั่งซื้อ รายการสั่งซื้อ และประวัติใบสั่งซื้อ",
  },
  {
    key: "reports",
    label: "ดูรายงาน & สถิติ (Reports)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้ารายงานสรุปยอดเบิกจ่ายแยกตามไลน์และหมวดหมู่",
  },
  {
    key: "receive",
    label: "บันทึกรับเข้าสินค้า (Receive / In)",
    category: "สิทธิ์การดำเนินการ (Actions)",
    description: "มีสิทธิ์บันทึกสินค้าเข้าสต็อกทั้งจากหน้ารับ-จ่ายและปุ่มด่วน",
  },
  {
    key: "issue",
    label: "บันทึกเบิกจ่ายสินค้า (Issue / Out)",
    category: "สิทธิ์การดำเนินการ (Actions)",
    description: "มีสิทธิ์บันทึกการตัดเบิกสินค้าทั้งจากหน้ารับ-จ่ายและปุ่มด่วน",
  },
  {
    key: "addItem",
    label: "เพิ่ม/แก้ไขรายการสินค้า",
    category: "สิทธิ์การดำเนินการ (Actions)",
    description: "เพิ่มสินค้าใหม่ แก้ไขราคาต่อหน่วย หรือข้อมูลสเปกสินค้า",
  },
  {
    key: "importExport",
    label: "นำเข้า / ส่งออก Excel & CSV",
    category: "สิทธิ์การดำเนินการ (Actions)",
    description: "ดาวน์โหลดไฟล์ Excel หรือส่งออกข้อมูลตาราง",
  },
  {
    key: "manageOrderStatus",
    label: "จัดการรอบสั่งซื้อ & ติ๊กสถานะ Lot (Order Lot Management)",
    category: "สิทธิ์การดำเนินการ (Actions)",
    description: "สร้าง/บันทึกเลขที่ Lot สั่งซื้อ, ติ๊กหมายเหตุสั่งซื้อ, และล้างรอบสั่งซื้อ (หน้าเตือนสั่งซื้อ & พยากรณ์)",
  },
  {
    key: "managePurchaseOrders",
    label: "อนุมัติ & เปลี่ยนสถานะใบสั่งซื้อ (PO & Lot Status Management)",
    category: "สิทธิ์การดำเนินการ (Actions)",
    description: "อนุมัติใบสั่งซื้อ (Approved), ยืนยันออก Lot (Confirm), และตรวจรับสินค้า (Received)",
  },
  {
    key: "employees",
    label: "จัดการพนักงาน & สิทธิ์ (Employees)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้าจัดการรายชื่อพนักงาน กำหนดสิทธิ์ และรหัสผ่าน",
  },
  {
    key: "backup",
    label: "ชีท & สำรองข้อมูล (Backup)",
    category: "เมนูหลัก (Navigation Tabs)",
    description: "เข้าถึงหน้าสำรองข้อมูล กู้คืน และซิงค์ Google Sheets",
  },
];

/**
 * Check if a user has a specific permission
 */
export function hasPermission(
  user: Employee | null | undefined,
  perm: PermissionKey
): boolean {
  if (!user) return false;
  if (user.role === "admin") return true;
  if (!user.perms) return false;

  // Explicit check
  if (typeof user.perms[perm] === "boolean") {
    return user.perms[perm];
  }

  // Fallback for legacy "view" permission
  if (
    perm === "viewDashboard" ||
    perm === "viewStock" ||
    perm === "viewTransactions" ||
    perm === "viewAlerts" ||
    perm === "viewForecast"
  ) {
    return user.perms.view !== false;
  }

  // Fallback for manageOrderStatus: if not explicitly defined, default to true for managers or staff with warehouse actions
  if (perm === "manageOrderStatus") {
    if (user.role === "manager" || user.perms.receive || user.perms.issue || user.perms.addItem) {
      return true;
    }
  }

  return Boolean(user.perms[perm]);
}

/**
 * Check if user can access a specific navigation tab
 */
export function canAccessTab(
  user: Employee | null | undefined,
  tab: NavTab
): boolean {
  if (!user) return false;
  if (user.role === "admin") return true;

  switch (tab) {
    case "dashboard":
      return hasPermission(user, "viewDashboard") || hasPermission(user, "view");
    case "stock":
      return hasPermission(user, "viewStock") || hasPermission(user, "view");
    case "transactions":
      return hasPermission(user, "viewTransactions");
    case "movement":
      return hasPermission(user, "receive") || hasPermission(user, "issue");
    case "alerts":
      return hasPermission(user, "viewAlerts") || hasPermission(user, "view");
    case "emailAlerts":
      return hasPermission(user, "viewAlerts") || hasPermission(user, "view");
    case "forecast":
      return hasPermission(user, "viewForecast") || hasPermission(user, "view");
    case "purchaseOrders":
      return (
        hasPermission(user, "purchaseOrders") ||
        hasPermission(user, "managePurchaseOrders") ||
        hasPermission(user, "viewAlerts") ||
        hasPermission(user, "viewForecast") ||
        hasPermission(user, "manageOrderStatus") ||
        hasPermission(user, "view")
      );
    case "monthlyUsage":
      return (
        hasPermission(user, "viewAlerts") ||
        hasPermission(user, "viewForecast") ||
        hasPermission(user, "reports") ||
        hasPermission(user, "view")
      );
    case "reports":
      return hasPermission(user, "reports");
    case "employees":
      return hasPermission(user, "employees");
    case "backup":
      return hasPermission(user, "backup");
    case "settings":
      return false; // Admins are already allowed above
    default:
      return true;
  }
}

/**
 * Robust line matcher that handles trimming and multi-department tokens without leaking
 */
export function isLineAllowed(
  line: string | undefined | null,
  allowedLines: string[] | undefined | null
): boolean {
  if (!allowedLines || allowedLines.length === 0 || allowedLines.includes("ALL")) {
    return true;
  }
  if (!line || !line.trim()) {
    // Unassigned lines are only visible if user has ALL lines
    return false;
  }

  return matchesLineMulti(line, allowedLines);
}

/**
 * Robust supplier matcher
 */
export function isSupplierAllowed(
  supplier: string | undefined | null,
  allowedSuppliers: string[] | undefined | null,
  hasExplicitLineMatch = false
): boolean {
  if (!allowedSuppliers || allowedSuppliers.length === 0 || allowedSuppliers.includes("ALL")) {
    return true;
  }
  const clean = typeof supplier === "string" ? supplier.trim() : "";
  if (!clean || clean === "-") {
    // Items that do not have a supplier recorded in Google Sheets (e.g. อุปกรณ์สำนักงาน, อะไหล่เย็บ)
    // should remain visible if the item's production line is explicitly permitted for the user.
    return hasExplicitLineMatch;
  }

  return matchesExactOrTokenMulti(clean, allowedSuppliers);
}

/**
 * Check if a user has any explicit line or supplier restriction configured
 */
export function hasExplicitDataScope(user: Employee | null | undefined): boolean {
  if (!user) return false;
  const hasLineScope =
    Array.isArray(user.allowedLines) &&
    user.allowedLines.length > 0 &&
    !user.allowedLines.includes("ALL");
  const hasSupplierScope =
    Array.isArray(user.allowedSuppliers) &&
    user.allowedSuppliers.length > 0 &&
    !user.allowedSuppliers.includes("ALL");
  return hasLineScope || hasSupplierScope;
}

/**
 * Filter items by user's line and supplier permissions
 */
export function getScopedStockItems(
  items: StockItem[],
  user: Employee | null | undefined
): StockItem[] {
  if (!user || !hasExplicitDataScope(user)) return items;

  return items.filter((item) => {
    const lineOk = isLineAllowed(item.line, user.allowedLines);
    if (!lineOk) return false;
    const supOk = isSupplierAllowed(item.supplier, user.allowedSuppliers, true);
    return supOk;
  });
}

/**
 * Filter transactions by user's line and supplier permissions
 * Uses fallback to item master if transaction line is not explicitly stamped
 */
export function getScopedTransactions(
  transactions: Transaction[],
  items: StockItem[],
  user: Employee | null | undefined
): Transaction[] {
  if (!user || !hasExplicitDataScope(user)) return transactions;

  const itemMap = new Map<string, { lines: string; suppliers: string }>();
  for (const it of items) {
    const key = String(it.barcode || "").trim().toLowerCase();
    if (!key) continue;
    const existing = itemMap.get(key);
    if (!existing) {
      itemMap.set(key, {
        lines: it.line || "",
        suppliers: it.supplier || "",
      });
    } else {
      if (it.line && !existing.lines.includes(it.line)) {
        existing.lines = existing.lines ? `${existing.lines},${it.line}` : it.line;
      }
      if (it.supplier && !existing.suppliers.includes(it.supplier)) {
        existing.suppliers = existing.suppliers ? `${existing.suppliers},${it.supplier}` : it.supplier;
      }
    }
  }

  return transactions.filter((tx) => {
    const bKey = String(tx.barcode || "").trim().toLowerCase();
    const masterMeta = itemMap.get(bKey);
    const effectiveLine = tx.line?.trim() || masterMeta?.lines || "";
    const effectiveSupplier = masterMeta?.suppliers || "";

    const lineOk = isLineAllowed(effectiveLine, user.allowedLines);
    if (!lineOk) return false;
    const supOk = isSupplierAllowed(effectiveSupplier, user.allowedSuppliers, true);
    return supOk;
  });
}

