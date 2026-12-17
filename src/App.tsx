import React, { Component, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Navbar } from "./components/Navbar";
import { DashboardView } from "./components/DashboardView";
import { StockListView } from "./components/StockListView";
import { TransactionsView } from "./components/TransactionsView";
import { MoveFormView } from "./components/MoveFormView";
import { LowStockAlertsView } from "./components/LowStockAlertsView";
import { ForecastPlanningView } from "./components/ForecastPlanningView";
import { ReportsView } from "./components/ReportsView";
import { EmployeesView } from "./components/EmployeesView";
import { BackupExportView } from "./components/BackupExportView";
import { PurchaseOrdersView } from "./components/PurchaseOrdersView";
import { ThemeSettingsView } from "./components/ThemeSettingsView";
import { MonthlyUsageReport } from "./components/MonthlyUsageReport";
import { EmailAlertsView } from "./components/EmailAlertsView";
import { ItemDetailModal } from "./components/ItemDetailModal";
import { LoginScreen } from "./components/LoginScreen";
import {
  fetchSheetsData,
  saveTransactionOnline,
  fetchEmployeesOnline,
  saveEmployeesOnline,
  syncCancelledItemOnline,
} from "./api";
import {
  db,
  employeesCol,
  cancelledItemsCol,
  doc,
  setDoc,
  deleteDoc,
  getOrderStatusDocId,
  onSnapshot,
  handleFirestoreError,
  OperationType,
} from "./lib/firebase";
import type {
  StockItem,
  Transaction,
  Employee,
  SheetsSyncData,
  BackupEntry,
  NavTab,
  PurchaseOrderItem,
  CancelledItem,
} from "./types";
import { INITIAL_EMPLOYEES } from "./data/defaultEmployees";
import {
  getScopedStockItems,
  getScopedTransactions,
  canAccessTab,
  hasPermission,
  isLineAllowed,
  hasExplicitDataScope,
} from "./utils/permissionUtils";
import {
  loadCachedSheetsData,
  loadCachedSheetsDataSync,
  saveCachedSheetsData,
} from "./utils/cacheStorage";
import { CheckCircle2, AlertCircle, RefreshCw } from "lucide-react";

interface ViewErrorBoundaryProps {
  activeTab: string;
  children: React.ReactNode;
}
interface ViewErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class ViewErrorBoundary extends Component<
  ViewErrorBoundaryProps,
  ViewErrorBoundaryState
> {
  declare props: Readonly<ViewErrorBoundaryProps>;
  declare setState: Component<ViewErrorBoundaryProps, ViewErrorBoundaryState>["setState"];
  state: ViewErrorBoundaryState = { hasError: false, errorMessage: "" };

  static getDerivedStateFromError(error: unknown): ViewErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error("ViewErrorBoundary caught error:", error, info);
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps) {
    if (prevProps.activeTab !== this.props.activeTab && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: "" });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="bg-white rounded-2xl border border-amber-200 p-8 text-center shadow-xs my-6 max-w-xl mx-auto space-y-3">
          <AlertCircle className="w-8 h-8 text-amber-600 mx-auto" />
          <h3 className="text-base font-bold text-slate-900">
            กำลังรีเฟรชการแสดงผลหน้านี้
          </h3>
          <p className="text-xs text-slate-500">
            {this.state.errorMessage || "เกิดข้อผิดพลาดชั่วคราวในการแสดงผล"}
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, errorMessage: "" })}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>โหลดหน้านี้ใหม่</span>
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function isSameEmployeeConfig(a: Employee, b: Employee): boolean {
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.role !== b.role ||
    a.department !== b.department ||
    (a.email || "") !== (b.email || "")
  ) {
    return false;
  }
  const linesA = (a.allowedLines || []).slice().sort().join("|");
  const linesB = (b.allowedLines || []).slice().sort().join("|");
  if (linesA !== linesB) return false;
  const supsA = (a.allowedSuppliers || []).slice().sort().join("|");
  const supsB = (b.allowedSuppliers || []).slice().sort().join("|");
  if (supsA !== supsB) return false;
  const permsA = a.perms || {};
  const permsB = b.perms || {};
  const allKeys = new Set([...Object.keys(permsA), ...Object.keys(permsB)]);
  for (const k of allKeys) {
    if (Boolean(permsA[k]) !== Boolean(permsB[k])) return false;
  }
  return true;
}

function computeDataSignature(data: SheetsSyncData): string {
  const firstTx = data.recentTransactions?.[0];
  const lastTx = data.recentTransactions?.[data.recentTransactions.length - 1];
  return [
    data.stockItems?.length || 0,
    data.recentTransactions?.length || 0,
    data.stats?.totalValue || 0,
    firstTx?.id || "",
    firstTx?.balance || 0,
    lastTx?.id || "",
  ].join("::");
}

const VALID_TABS: Set<NavTab> = new Set([
  "dashboard",
  "stock",
  "transactions",
  "movement",
  "monthlyUsage",
  "alerts",
  "emailAlerts",
  "forecast",
  "purchaseOrders",
  "reports",
  "employees",
  "backup",
  "settings",
]);

export default function App() {
  const initialCached = useMemo(() => loadCachedSheetsDataSync(), []);
  const [activeTab, setActiveTabState] = useState<NavTab>(() => {
    try {
      const saved = sessionStorage.getItem("pasaya_active_tab") as NavTab | null;
      if (saved && VALID_TABS.has(saved)) return saved;
    } catch {}
    return "dashboard";
  });

  const setActiveTab = useCallback((tab: NavTab) => {
    setActiveTabState(tab);
    try {
      sessionStorage.setItem("pasaya_active_tab", tab);
    } catch {}
  }, []);

  const [items, setItems] = useState<StockItem[]>(() => initialCached?.stockItems || []);
  const [transactions, setTransactions] = useState<Transaction[]>(
    () => initialCached?.recentTransactions || []
  );
  const [syncData, setSyncData] = useState<SheetsSyncData | null>(() => initialCached);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(
    () => initialCached?.syncedAt || null
  );
  const [syncError, setSyncError] = useState<string | null>(null);
  const dataSignatureRef = useRef<string>(
    initialCached ? computeDataSignature(initialCached) : ""
  );
  const txCountRef = useRef<number>(initialCached?.recentTransactions?.length || 0);

  // Authentication & Persistent Session in localStorage
  const [employees, setEmployees] = useState<Employee[]>(() => {
    try {
      const saved = localStorage.getItem("pasaya_stock_employees");
      if (saved) {
        const parsed: Employee[] = JSON.parse(saved);
        return parsed.map((emp) => {
          if (emp.id === "emp_admin") {
            const defaultAdmin = INITIAL_EMPLOYEES.find((x) => x.id === "emp_admin");
            if (defaultAdmin) {
              return {
                ...emp,
                username: defaultAdmin.username,
                password: defaultAdmin.password,
                pin: defaultAdmin.pin,
                employeeCode: defaultAdmin.employeeCode,
              };
            }
          }
          return emp;
        });
      }
      return INITIAL_EMPLOYEES;
    } catch {
      return INITIAL_EMPLOYEES;
    }
  });

  const [currentUser, setCurrentUser] = useState<Employee | null>(() => {
    try {
      const saved = localStorage.getItem("pasaya_current_user");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.id) return parsed;
      }
      const sessionSaved = sessionStorage.getItem("pasaya_current_user");
      if (sessionSaved) {
        const parsed = JSON.parse(sessionSaved);
        if (parsed && parsed.id) return parsed;
      }
    } catch {
      // ignore
    }
    return null;
  });

  // Modals & UI States
  const [selectedDetailItem, setSelectedDetailItem] = useState<StockItem | null>(null);
  const [movePrefill, setMovePrefill] = useState<{
    item: StockItem;
    type: "in" | "out";
  } | null>(null);

  // Discontinued / Cancelled items (real-time synced from Firestore across all devices)
  const [cancelledItemsMap, setCancelledItemsMap] = useState<Map<string, CancelledItem>>(
    () => new Map()
  );
  const cancelledBarcodeSet = useMemo(() => {
    const set = new Set<string>();
    cancelledItemsMap.forEach((entry, key) => {
      if (entry.isCancelled) set.add(key);
    });
    return set;
  }, [cancelledItemsMap]);

  // Purchase Order cross-tab creation payload
  const [initialNewOrder, setInitialNewOrder] = useState<{
    items: PurchaseOrderItem[];
    filterSummary?: string;
    bufferPercent?: number;
  } | null>(null);

  const handleCreatePurchaseOrder = (
    orderItems: PurchaseOrderItem[],
    filterSummary: string,
    bufferPercent: number
  ) => {
    setInitialNewOrder({
      items: orderItems,
      filterSummary,
      bufferPercent,
    });
    setActiveTab("purchaseOrders");
    showToast(`ดึงรายการที่กรอง ${orderItems.length} รายการ ไปยังใบสั่งซื้อเรียบร้อย`);
  };

  // Toast notification
  const [toast, setToast] = useState<{
    type: "ok" | "error";
    message: string;
  } | null>(null);

  const showToast = (message: string, type: "ok" | "error" = "ok") => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 3500);
  };

  // Sync with Google Sheets
  const performSync = useCallback(async (force = false, silent = false) => {
    if (!silent) setIsSyncing(true);
    setSyncError(null);
    try {
      const data = await fetchSheetsData(force);
      if (data && data.stockItems && data.stockItems.length > 0) {
        const newSig = computeDataSignature(data);
        const hasDataChanged = force || !silent || newSig !== dataSignatureRef.current;

        setLastSyncedAt(data.syncedAt);

        if (hasDataChanged) {
          dataSignatureRef.current = newSig;
          txCountRef.current = data.recentTransactions?.length || 0;
          setSyncData(data);
          setItems(data.stockItems);
          if (data.recentTransactions && data.recentTransactions.length > 0) {
            setTransactions(data.recentTransactions);
          }
          saveCachedSheetsData(data).catch(() => {});
        }

        if (!silent) {
          showToast(
            `ซิงค์ข้อมูล Google Sheets สำเร็จ! โหลด ${data.totalStockItems.toLocaleString()} รายการสต็อก และ ${data.totalTransactions.toLocaleString()} ประวัติเบิกจ่าย`
          );
        }
      } else {
        throw new Error("ไม่พบข้อมูลจาก Google Sheets");
      }
    } catch (err: any) {
      console.error("Sync error:", err);
      if (!silent) {
        setSyncError(err.message || "การซิงค์ข้อมูลล้มเหลว");
        showToast("เกิดข้อผิดพลาดในการเชื่อมต่อ Google Sheets", "error");
      }
    } finally {
      setIsSyncing(false);
    }
  }, []);

  const persistCurrentUserStorage = useCallback((updated: Employee) => {
    try {
      if (localStorage.getItem("pasaya_current_user")) {
        localStorage.setItem("pasaya_current_user", JSON.stringify(updated));
      }
      if (sessionStorage.getItem("pasaya_current_user")) {
        sessionStorage.setItem("pasaya_current_user", JSON.stringify(updated));
      }
    } catch {}
  }, []);

  // Sync employees with server across all devices
  const syncEmployees = useCallback(async () => {
    try {
      const serverEmps = await fetchEmployeesOnline();
      if (serverEmps && Array.isArray(serverEmps) && serverEmps.length > 0) {
        setEmployees(serverEmps);
        localStorage.setItem("pasaya_stock_employees", JSON.stringify(serverEmps));
        setCurrentUser((prev) => {
          if (!prev) return null;
          const updatedSelf = serverEmps.find((e) => e.id === prev.id);
          if (!updatedSelf) return prev;
          if (!isSameEmployeeConfig(prev, updatedSelf)) {
            persistCurrentUserStorage(updatedSelf);
            return updatedSelf;
          }
          return prev;
        });
      }
    } catch (e) {
      console.warn("Failed to sync employees from server:", e);
    }
  }, [persistCurrentUserStorage]);

  // Initial load & periodic background sync
  useEffect(() => {
    let isMounted = true;

    // 1. Immediately hydrate full untruncated dataset from IndexedDB (< 25ms)
    loadCachedSheetsData()
      .then((cached) => {
        if (!isMounted || !cached || !cached.stockItems?.length) return;
        const cachedSig = computeDataSignature(cached);
        const cachedTxLen = cached.recentTransactions?.length || 0;
        if (!dataSignatureRef.current || cachedTxLen > txCountRef.current) {
          dataSignatureRef.current = cachedSig;
          txCountRef.current = cachedTxLen;
          setSyncData(cached);
          setItems(cached.stockItems);
          if (cachedTxLen > 0) {
            setTransactions(cached.recentTransactions);
          }
          setLastSyncedAt(cached.syncedAt);
        }
      })
      .catch(() => {});

    // 2. Initial server fetch
    syncEmployees();
    performSync(false, Boolean(initialCached?.stockItems?.length));

    // 3. Real-time live listener for employees from Cloud Firestore
    const unsubscribeEmps = onSnapshot(
      employeesCol,
      (snapshot) => {
        if (!snapshot.empty) {
          const liveList: Employee[] = snapshot.docs.map(
            (docSnap) => docSnap.data() as Employee
          );
          if (liveList.length > 0) {
            setEmployees(liveList);
            try {
              localStorage.setItem("pasaya_stock_employees", JSON.stringify(liveList));
            } catch {}
            setCurrentUser((prev) => {
              if (!prev) return null;
              const updatedSelf = liveList.find((e) => e.id === prev.id);
              if (!updatedSelf) return prev;
              if (!isSameEmployeeConfig(prev, updatedSelf)) {
                persistCurrentUserStorage(updatedSelf);
                return updatedSelf;
              }
              return prev;
            });
          }
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "employees");
      }
    );

    // 4. Real-time live listener for cancelled/discontinued items from Cloud Firestore
    const unsubscribeCancelled = onSnapshot(
      cancelledItemsCol,
      (snapshot) => {
        const nextMap = new Map<string, CancelledItem>();
        snapshot.docs.forEach((docSnap) => {
          const data = docSnap.data() as CancelledItem;
          if (data && data.barcode && data.isCancelled) {
            nextMap.set(String(data.barcode).trim().toLowerCase(), data);
          }
        });
        setCancelledItemsMap(nextMap);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, "cancelledItems");
      }
    );

    // Periodic background sync (every 90s, silent & zero-flicker)
    const sheetsTimer = setInterval(() => {
      performSync(false, true);
    }, 90000);

    const empTimer = setInterval(() => {
      syncEmployees();
    }, 60000);

    return () => {
      isMounted = false;
      unsubscribeEmps();
      unsubscribeCancelled();
      clearInterval(sheetsTimer);
      clearInterval(empTimer);
    };
  }, [performSync, syncEmployees, persistCurrentUserStorage]);

  // Tab permission guard: If current user doesn't have permission to view activeTab, auto-redirect
  useEffect(() => {
    if (!currentUser) return;
    if (!canAccessTab(currentUser, activeTab)) {
      const allTabs: NavTab[] = [
        "dashboard",
        "stock",
        "transactions",
        "movement",
        "monthlyUsage",
        "alerts",
        "forecast",
        "purchaseOrders",
        "reports",
        "employees",
        "backup",
      ];
      const firstAllowed = allTabs.find((t) => canAccessTab(currentUser, t));
      if (firstAllowed) {
        setActiveTab(firstAllowed);
      }
    }
  }, [currentUser, activeTab, setActiveTab]);

  // Handle saving employees (Persisted both to server and localStorage)
  const handleSaveEmployees = async (newEmps: Employee[]) => {
    setEmployees(newEmps);
    localStorage.setItem("pasaya_stock_employees", JSON.stringify(newEmps));
    if (currentUser) {
      const updatedSelf = newEmps.find((e) => e.id === currentUser.id);
      if (updatedSelf) {
        setCurrentUser(updatedSelf);
        persistCurrentUserStorage(updatedSelf);
      }
    }
    try {
      await saveEmployeesOnline(newEmps);
    } catch (err) {
      console.warn("Could not save employees online:", err);
    }
    showToast("บันทึกข้อมูลพนักงานเรียบร้อยแล้ว (ซิงค์ทุกเครื่อง)");
  };

  // Mark or unmark a stock item as Cancelled / Discontinued (excluded from alerts & email notifications)
  const handleToggleCancelItem = useCallback(
    async (item: StockItem, isCancelled: boolean, reason = "") => {
      const cleanBarcode = String(item.barcode || "").trim();
      if (!cleanBarcode) return;
      const key = cleanBarcode.toLowerCase();
      const nowIso = new Date().toISOString();

      const entry: CancelledItem = {
        barcode: cleanBarcode,
        name: String(item.name || "").slice(0, 240),
        isCancelled,
        reason: String(reason || "").slice(0, 240),
        cancelledBy: String(currentUser?.name || "").slice(0, 120),
        updatedAt: nowIso,
      };

      // Optimistic local state update
      setCancelledItemsMap((prev) => {
        const next = new Map(prev);
        if (isCancelled) next.set(key, entry);
        else next.delete(key);
        return next;
      });

      try {
        const ref = doc(db, "cancelledItems", getOrderStatusDocId(cleanBarcode));
        if (isCancelled) {
          await setDoc(ref, entry);
        } else {
          await deleteDoc(ref);
        }
        syncCancelledItemOnline(entry).catch(() => {});
        showToast(
          isCancelled
            ? `กำหนด "${item.name || cleanBarcode}" เป็นสินค้ายกเลิกแล้ว (ซ่อนจากการแจ้งเตือน)`
            : `นำ "${item.name || cleanBarcode}" กลับเข้าสู่รายการแจ้งเตือนแล้ว`
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, "cancelledItems");
        showToast("ไม่สามารถบันทึกสถานะยกเลิกสินค้าได้ กรุณาลองใหม่", "error");
      }
    },
    [currentUser]
  );

  // Quick action from table or modal to record movement (With strict permission check)
  const handleQuickMove = (item: StockItem, type: "in" | "out") => {
    if (type === "in" && !hasPermission(currentUser, "receive")) {
      showToast("คุณไม่มีสิทธิ์บันทึกรับเข้าสินค้า", "error");
      return;
    }
    if (type === "out" && !hasPermission(currentUser, "issue")) {
      showToast("คุณไม่มีสิทธิ์บันทึกเบิกจ่ายสินค้า", "error");
      return;
    }

    setSelectedDetailItem(null);
    setMovePrefill({ item, type });
    setActiveTab("movement");
  };

  // Record a new transaction (In or Out) with strict permission checks
  const handleRecordTransaction = async (txData: Partial<Transaction>) => {
    const isOut = (txData.qtyOut || 0) > 0 || txData.type === "out";
    const isIn = (txData.qtyIn || 0) > 0 || txData.type === "in";

    if (isOut && !hasPermission(currentUser, "issue")) {
      showToast("คุณไม่มีสิทธิ์บันทึกเบิกจ่ายสินค้า", "error");
      return;
    }
    if (isIn && !hasPermission(currentUser, "receive")) {
      showToast("คุณไม่มีสิทธิ์บันทึกรับเข้าสินค้า", "error");
      return;
    }

    const newTx: Transaction = {
      id: `tx_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      date: txData.date || new Date().toISOString().slice(0, 10),
      barcode: txData.barcode || "",
      itemName: txData.itemName || "",
      unit: txData.unit || "ชิ้น",
      qtyIn: txData.qtyIn || 0,
      qtyOut: txData.qtyOut || 0,
      employeeId: txData.employeeId || currentUser?.id || "",
      employeeName: txData.employeeName || currentUser?.name || "",
      line: txData.line || "",
      unitPrice: txData.unitPrice || 0,
      totalCost: txData.totalCost || 0,
      month: txData.month || new Date().getMonth() + 1,
      year: txData.year || new Date().getFullYear(),
      balance: txData.balance || 0,
      minStock: txData.minStock || 0,
      status: txData.status || "ok",
      type: txData.type,
    };

    // Optimistically update transactions state
    setTransactions((prev) => [newTx, ...prev]);

    // Optimistically update item stock balance
    setItems((prev) =>
      prev.map((it) => {
        if (
          String(it.barcode || "").trim().toLowerCase() ===
          String(newTx.barcode || "").trim().toLowerCase()
        ) {
          const updatedBalance =
            newTx.qtyIn > 0
              ? it.currentBalance + newTx.qtyIn
              : it.currentBalance - newTx.qtyOut;
          return {
            ...it,
            currentBalance: updatedBalance,
            qty: updatedBalance,
            updatedAt: new Date().toISOString(),
          };
        }
        return it;
      })
    );

    // Save online to centralized server
    try {
      await saveTransactionOnline(newTx);
    } catch (e) {
      console.warn("Could not save to online server, stored locally:", e);
    }

    showToast("บันทึกรายการสำเร็จ! อัปเดตสต็อกเรียลไทม์");
  };

  // Restore snapshot backup
  const handleRestoreBackup = (backup: BackupEntry) => {
    if (backup.data?.items && backup.data.items.length > 0) {
      setItems(backup.data.items);
      setTransactions(backup.data.txs || []);
      showToast(
        `กู้คืนข้อมูลจากสำรอง (${new Date(backup.ts).toLocaleString("th-TH")}) สำเร็จ!`
      );
    }
  };

  // Global All Lines & Suppliers (for employee editing configuration)
  const allUniqueLines = useMemo(() => {
    const set = new Set<string>();
    for (const i of items) {
      if (!i.line) continue;
      const raw = i.line.trim();
      if (!raw || raw === "-") continue;
      const tokens = raw
        .split(/[,/;\+|\n]/)
        .map((t) => t.trim())
        .filter(Boolean);
      for (const t of tokens) {
        set.add(t);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "th"));
  }, [items]);

  const allUniqueSuppliers = useMemo(() => {
    const set = new Set<string>();
    for (const i of items) {
      if (!i.supplier) continue;
      const raw = i.supplier.trim();
      if (!raw || raw === "-") continue;
      set.add(raw);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "th"));
  }, [items]);

  // Scoped Stock Items based on currentUser line and supplier permissions
  const scopedItems = useMemo(() => {
    return getScopedStockItems(items, currentUser);
  }, [items, currentUser]);

  // Scoped Transactions based on currentUser line and supplier permissions
  const scopedTransactions = useMemo(() => {
    return getScopedTransactions(transactions, items, currentUser);
  }, [transactions, items, currentUser]);

  // Scoped unique lines for dropdown filter options
  const uniqueLines = useMemo(() => {
    if (
      !currentUser ||
      !currentUser.allowedLines ||
      currentUser.allowedLines.length === 0 ||
      currentUser.allowedLines.includes("ALL")
    ) {
      return allUniqueLines;
    }
    return allUniqueLines.filter((l) => isLineAllowed(l, currentUser.allowedLines));
  }, [allUniqueLines, currentUser]);

  // Scoped unique categories
  const uniqueCategories = useMemo(() => {
    const set = new Set<string>();
    for (const i of scopedItems) {
      if (!i.category) continue;
      const raw = i.category.trim();
      if (!raw || raw === "-") continue;
      set.add(raw);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "th"));
  }, [scopedItems]);

  const lowStockCount = useMemo(() => {
    let count = 0;
    for (let i = 0; i < scopedItems.length; i++) {
      const it = scopedItems[i];
      const bKey = String(it.barcode || "").trim().toLowerCase();
      if (bKey && cancelledBarcodeSet.has(bKey)) continue;
      if ((it.currentBalance ?? 0) <= (it.minStock ?? 0) && (it.minStock ?? 0) > 0) {
        count++;
      }
    }
    return count;
  }, [scopedItems, cancelledBarcodeSet]);

  const handleLoginSuccess = (
    emp: Employee,
    remember: boolean,
    allEmps?: Employee[]
  ) => {
    setCurrentUser(emp);
    if (allEmps && allEmps.length > 0) {
      setEmployees(allEmps);
      localStorage.setItem("pasaya_stock_employees", JSON.stringify(allEmps));
    }
    if (remember) {
      localStorage.setItem("pasaya_current_user", JSON.stringify(emp));
    } else {
      sessionStorage.setItem("pasaya_current_user", JSON.stringify(emp));
      localStorage.removeItem("pasaya_current_user");
    }
    showToast(`ยินดีต้อนรับคุณ ${emp.name}`);
  };

  const handleLogout = () => {
    setCurrentUser(null);
    localStorage.removeItem("pasaya_current_user");
    sessionStorage.removeItem("pasaya_current_user");
    showToast("ออกจากระบบเรียบร้อยแล้ว");
  };

  if (!currentUser) {
    return (
      <LoginScreen
        employees={employees}
        onLogin={handleLoginSuccess}
        onSyncEmployees={(liveEmps) => {
          setEmployees(liveEmps);
          localStorage.setItem("pasaya_stock_employees", JSON.stringify(liveEmps));
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50/70 text-slate-900 font-sans flex flex-col selection:bg-sky-100 selection:text-sky-900 relative overflow-x-hidden">
      {/* Background Liquid Glass Ambient Lights */}
      <div className="fixed inset-0 pointer-events-none -z-10 overflow-hidden">
        <div className="absolute -top-32 -left-32 w-96 h-96 rounded-full bg-sky-400/10 blur-3xl animate-pulse" />
        <div className="absolute top-1/3 -right-32 w-96 h-96 rounded-full bg-indigo-400/10 blur-3xl" />
        <div className="absolute -bottom-32 left-1/3 w-96 h-96 rounded-full bg-amber-400/10 blur-3xl" />
      </div>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 animate-in slide-in-from-bottom-5 fade-in">
          <div
            className={`px-4 py-3 rounded-2xl shadow-xl border flex items-center gap-3 text-xs font-semibold ${
              toast.type === "error"
                ? "bg-rose-900 text-white border-rose-800"
                : "bg-slate-900 text-white border-slate-800"
            }`}
          >
            {toast.type === "error" ? (
              <AlertCircle className="w-4 h-4 text-rose-400" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            )}
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* Top Navbar */}
      <Navbar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        currentUser={currentUser}
        onLogout={handleLogout}
        isSyncing={isSyncing}
        onSync={() => performSync(true)}
        lastSyncedAt={lastSyncedAt}
        totalStock={scopedItems.length}
        totalTxs={scopedTransactions.length}
        lowStockCount={lowStockCount}
      />

      {/* Main Content Area */}
      <main className="flex-1 w-full max-w-[1920px] mx-auto px-3 sm:px-6 lg:px-8 py-5">
        {/* Access scope indicator banner for restricted users */}
        {hasExplicitDataScope(currentUser) && (
          <div className="mb-4 p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-slate-800 text-xs flex flex-wrap items-center justify-between gap-2 shadow-xs">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
              <span className="font-bold">จำกัดสิทธิ์การเข้าถึงข้อมูลเฉพาะบุคคล:</span>
              {currentUser.allowedLines && currentUser.allowedLines.length > 0 && (
                <span className="px-2 py-0.5 rounded-lg bg-amber-100 text-amber-900 font-semibold border border-amber-200">
                  ไลน์: {currentUser.allowedLines.join(", ")}
                </span>
              )}
              {currentUser.allowedSuppliers && currentUser.allowedSuppliers.length > 0 && (
                <span className="px-2 py-0.5 rounded-lg bg-indigo-100 text-indigo-900 font-semibold border border-indigo-200">
                  Supplier: {currentUser.allowedSuppliers.join(", ")}
                </span>
              )}
            </div>
            <span className="text-[11px] text-slate-500">
              (แสดง {scopedItems.length.toLocaleString()} จาก{" "}
              {items.length.toLocaleString()} รายการ)
            </span>
          </div>
        )}

        {/* Sync error banner if any */}
        {syncError && (
          <div className="mb-4 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2 font-medium">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                กำลังแสดงข้อมูลที่บันทึกไว้ในแคช (การซิงค์ล่าสุด: {syncError})
              </span>
            </div>
            <button
              onClick={() => performSync(true)}
              className="font-bold underline hover:text-amber-700 ml-2 cursor-pointer"
            >
              ลองใหม่
            </button>
          </div>
        )}

        {/* Views wrapped in resilient ErrorBoundary */}
        <ViewErrorBoundary activeTab={activeTab}>
          {activeTab === "dashboard" && (
            <DashboardView
              data={syncData}
              items={scopedItems}
              transactions={scopedTransactions}
              onNavigate={(tab) => setActiveTab(tab)}
              onSelectItem={(item) => setSelectedDetailItem(item)}
              isSyncing={isSyncing}
              onSync={() => performSync(true)}
            />
          )}

          {activeTab === "stock" && (
            <StockListView
              items={scopedItems}
              transactions={scopedTransactions}
              currentUser={currentUser}
              onSelectItem={(item) => setSelectedDetailItem(item)}
              onQuickMove={handleQuickMove}
              categories={uniqueCategories}
              lines={uniqueLines}
              cancelledBarcodeSet={cancelledBarcodeSet}
              onToggleCancelItem={handleToggleCancelItem}
            />
          )}

          {activeTab === "transactions" && (
            <TransactionsView
              transactions={scopedTransactions}
              lines={uniqueLines}
              stockItems={scopedItems}
              currentUser={currentUser}
              onSelectItem={(item) => setSelectedDetailItem(item)}
            />
          )}

          {activeTab === "movement" && (
            <MoveFormView
              items={scopedItems}
              currentUser={currentUser}
              initialItem={movePrefill?.item || null}
              initialType={movePrefill?.type || "out"}
              onRecordTransaction={handleRecordTransaction}
              onClearInitial={() => setMovePrefill(null)}
            />
          )}

          {activeTab === "alerts" && (
            <LowStockAlertsView
              items={scopedItems}
              transactions={scopedTransactions}
              lines={uniqueLines}
              currentUser={currentUser}
              onSelectItem={(item) => setSelectedDetailItem(item)}
              onQuickMove={handleQuickMove}
              onCreatePurchaseOrder={handleCreatePurchaseOrder}
              onNavigateToMonthly={() => setActiveTab("monthlyUsage")}
              onNavigateToEmailAlerts={() => setActiveTab("emailAlerts")}
              cancelledBarcodeSet={cancelledBarcodeSet}
              cancelledItemsMap={cancelledItemsMap}
              onToggleCancelItem={handleToggleCancelItem}
            />
          )}

          {activeTab === "emailAlerts" && (
            <EmailAlertsView
              currentUser={currentUser}
              employees={employees}
              items={items}
              availableLines={allUniqueLines}
              availableSuppliers={allUniqueSuppliers}
              onRefreshEmployees={syncEmployees}
              cancelledBarcodeSet={cancelledBarcodeSet}
            />
          )}

          {activeTab === "forecast" && (
            <ForecastPlanningView
              items={scopedItems}
              transactions={scopedTransactions}
              lines={uniqueLines}
              categories={uniqueCategories}
              currentUser={currentUser}
              onSelectItem={(item) => setSelectedDetailItem(item)}
              onQuickMove={handleQuickMove}
              onCreatePurchaseOrder={handleCreatePurchaseOrder}
              cancelledBarcodeSet={cancelledBarcodeSet}
            />
          )}

          {activeTab === "purchaseOrders" && (
            <PurchaseOrdersView
              currentUser={currentUser}
              items={scopedItems}
              transactions={scopedTransactions}
              initialNewOrder={initialNewOrder}
              onClearInitialNewOrder={() => setInitialNewOrder(null)}
              onRefreshStock={() => performSync(true, true)}
            />
          )}

          {activeTab === "monthlyUsage" && (
            <div className="space-y-6 animate-in fade-in duration-200">
              <MonthlyUsageReport
                items={scopedItems}
                transactions={scopedTransactions}
                lines={uniqueLines}
                categories={uniqueCategories}
                onSelectItem={(item) => setSelectedDetailItem(item)}
              />
            </div>
          )}

          {activeTab === "reports" && (
            <ReportsView
              data={syncData}
              items={scopedItems}
              transactions={scopedTransactions}
              currentUser={currentUser}
            />
          )}

          {activeTab === "employees" && (
            <EmployeesView
              employees={employees}
              currentUser={currentUser}
              availableLines={allUniqueLines}
              availableSuppliers={allUniqueSuppliers}
              onSaveEmployees={handleSaveEmployees}
              onRefreshEmployees={syncEmployees}
            />
          )}

          {activeTab === "backup" && (
            <BackupExportView
              data={syncData}
              items={items}
              transactions={transactions}
              isSyncing={isSyncing}
              onSync={() => performSync(true)}
              onRestoreBackup={handleRestoreBackup}
            />
          )}

          {activeTab === "settings" && (
            <ThemeSettingsView currentUser={currentUser} />
          )}
        </ViewErrorBoundary>
      </main>

      {/* Item Details Modal */}
      {selectedDetailItem && (
        <ItemDetailModal
          item={selectedDetailItem}
          currentUser={currentUser}
          onClose={() => setSelectedDetailItem(null)}
          transactions={scopedTransactions}
          onQuickMove={handleQuickMove}
          isCancelled={cancelledBarcodeSet.has(
            String(selectedDetailItem.barcode || "").trim().toLowerCase()
          )}
          cancelledInfo={cancelledItemsMap.get(
            String(selectedDetailItem.barcode || "").trim().toLowerCase()
          )}
          onToggleCancelItem={handleToggleCancelItem}
        />
      )}
    </div>
  );
}
