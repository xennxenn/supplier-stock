import React, { useState, useMemo, useEffect, useDeferredValue, useRef } from "react";
import { onSnapshot, setDoc, doc, deleteDoc, writeBatch } from "firebase/firestore";
import {
  orderStatusCol,
  db,
  getOrderStatusDocId,
  handleFirestoreError,
  OperationType,
} from "../lib/firebase";
import {
  TrendingUp,
  Calendar,
  Download,
  Search,
  AlertTriangle,
  Package,
  Layers,
  Calculator,
  Clock,
  CircleDollarSign,
  CheckCircle2,
  Sparkles,
  FileSpreadsheet,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  AlertCircle,
  Boxes,
} from "lucide-react";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
} from "recharts";
import type {
  StockItem,
  Transaction,
  ForecastItem,
  Employee,
  OrderStatus,
  PurchaseOrderItem,
} from "../types";
import { exportToExcel, exportToCSV } from "../utils/exportUtils";
import { hasPermission } from "../utils/permissionUtils";
import { matchesLineMulti, matchesExactOrTokenMulti } from "../utils/filterUtils";
import { computeBurnRateData } from "../utils/usageUtils";
import { OrderLotManager } from "./OrderLotManager";
import { MultiSelectFilter } from "./MultiSelectFilter";

interface ForecastPlanningViewProps {
  items: StockItem[];
  transactions: Transaction[];
  lines: string[];
  categories: string[];
  currentUser?: Employee;
  onSelectItem: (item: StockItem) => void;
  onQuickMove: (item: StockItem, type: "in" | "out") => void;
  onCreatePurchaseOrder?: (
    items: PurchaseOrderItem[],
    filterSummary: string,
    bufferPercent: number
  ) => void;
  cancelledBarcodeSet?: Set<string>;
}

type ForecastSortField =
  | "barcode"
  | "name"
  | "line"
  | "balance"
  | "burnRate"
  | "monthsRemaining"
  | "projectedDemand"
  | "recommendedOrder"
  | "estimatedCost"
  | "risk";

const INITIAL_BATCH = 50;
const BATCH_INCREMENT = 60;

export const ForecastPlanningView: React.FC<ForecastPlanningViewProps> = ({
  items,
  transactions,
  lines,
  categories,
  currentUser,
  onSelectItem,
  onQuickMove,
  onCreatePurchaseOrder,
  cancelledBarcodeSet,
}) => {
  const canReceive = hasPermission(currentUser, "receive");
  const canExport = hasPermission(currentUser, "importExport");
  const canManageOrderStatus = hasPermission(currentUser, "manageOrderStatus");

  const [forecastHorizon, setForecastHorizon] = useState<3 | 6 | 9 | 12>(6);
  const [bufferPercent, setBufferPercent] = useState<number>(10);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);

  const [selectedLines, setSelectedLines] = useState<string[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [selectedSuppliers, setSelectedSuppliers] = useState<string[]>([]);
  const [selectedRisk, setSelectedRisk] = useState<
    "all" | "critical" | "warning" | "ok" | "overstock"
  >("all");
  const [filterOrderStatus, setFilterOrderStatus] = useState<
    "all" | "ordered" | "not_ordered"
  >("all");
  const [sortField, setSortField] = useState<ForecastSortField>("estimatedCost");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");

  const [visibleCount, setVisibleCount] = useState<number>(INITIAL_BATCH);
  const [showAllDirectly, setShowAllDirectly] = useState<boolean>(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Defer Recharts SVG mounting by 1 animation frame so table & KPIs render in <15ms
  const [isChartReady, setIsChartReady] = useState<boolean>(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setIsChartReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const [notice, setNotice] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  const showNotice = (text: string, type: "ok" | "error" = "error") => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 4000);
  };

  const [orderStatuses, setOrderStatuses] = useState<OrderStatus[]>([]);
  const [activeLotNumber, setActiveLotNumber] = useState<string>(() => {
    try {
      return localStorage.getItem("pasaya_active_order_lot") || "";
    } catch {
      return "";
    }
  });
  const [lotInput, setLotInput] = useState<string>(() => {
    try {
      return localStorage.getItem("pasaya_active_order_lot") || "";
    } catch {
      return "";
    }
  });
  const [showClearLotModal, setShowClearLotModal] = useState<boolean>(false);
  const [selectedLotToClear, setSelectedLotToClear] = useState<string>("");
  const [isClearing, setIsClearing] = useState<boolean>(false);

  // O(1) lookup map for orderStatuses by barcode
  const orderStatusMap = useMemo(() => {
    const map = new Map<string, OrderStatus>();
    for (let i = 0; i < orderStatuses.length; i++) {
      const s = orderStatuses[i];
      if (s && s.barcode) {
        map.set(String(s.barcode).trim(), s);
      }
    }
    return map;
  }, [orderStatuses]);

  useEffect(() => {
    const unsubscribe = onSnapshot(
      orderStatusCol,
      (snapshot) => {
        const statuses = snapshot.docs.map((d) => d.data() as OrderStatus);
        setOrderStatuses(statuses);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, "orderStatuses");
      }
    );
    return () => unsubscribe();
  }, []);

  const handleSaveActiveLot = () => {
    if (!canManageOrderStatus) {
      showNotice("คุณไม่มีสิทธิ์จัดการรอบสั่งซื้อ กรุณาติดต่อผู้ดูแลระบบเพื่อเปิดสิทธิ์");
      return;
    }
    const trimmed = String(lotInput || "").trim();
    if (!trimmed) {
      showNotice("กรุณาระบุ หรือเลือกเลขที่ Lot การสั่งซื้อก่อนกดบันทึก");
      return;
    }
    setActiveLotNumber(trimmed);
    try {
      localStorage.setItem("pasaya_active_order_lot", trimmed);
    } catch {}
    showNotice(`บันทึกและเปิดใช้งานรอบ Lot "${trimmed}" เรียบร้อยแล้ว`, "ok");
  };

  const handleUnlockLot = () => {
    setActiveLotNumber("");
    setLotInput("");
    try {
      localStorage.removeItem("pasaya_active_order_lot");
    } catch {}
  };

  const handleToggleOrderStatus = async (barcode: string, checked: boolean) => {
    if (!canManageOrderStatus) {
      showNotice("คุณไม่มีสิทธิ์จัดการรอบสั่งซื้อ กรุณาติดต่อผู้ดูแลระบบเพื่อเปิดสิทธิ์");
      return;
    }
    if (!activeLotNumber) {
      showNotice(
        "กรุณาสร้างหรือเลือกเลขที่ Lot และกดปุ่ม 'บันทึก Lot' ด้านบนก่อนทำการติ๊กสั่งซื้อ"
      );
      return;
    }
    const cleanBarcode = String(barcode || "").trim();
    if (!cleanBarcode) return;

    const updatedAt = new Date().toISOString();
    setOrderStatuses((prev) => {
      const without = prev.filter((s) => String(s?.barcode || "").trim() !== cleanBarcode);
      if (!checked) return without;
      return [
        ...without,
        {
          barcode: cleanBarcode,
          isOrdered: true,
          lotNumber: activeLotNumber,
          updatedAt,
        },
      ];
    });

    try {
      const ref = doc(db, "orderStatuses", getOrderStatusDocId(cleanBarcode));
      if (checked) {
        await setDoc(ref, {
          barcode: cleanBarcode,
          isOrdered: true,
          lotNumber: activeLotNumber,
          updatedAt,
        });
        fetch("/api/order-status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            barcode: cleanBarcode,
            isOrdered: true,
            lotNumber: activeLotNumber,
          }),
        }).catch((err) => console.warn("Sync order status fallback:", err));
      } else {
        await deleteDoc(ref);
        fetch("/api/order-status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            barcode: cleanBarcode,
            isOrdered: false,
            lotNumber: "",
          }),
        }).catch((err) => console.warn("Sync order status fallback:", err));
      }
    } catch (err) {
      console.error("Error updating order status:", err);
      showNotice("เกิดข้อผิดพลาดในการบันทึกข้อมูล กรุณาลองใหม่อีกครั้ง");
    }
  };

  const handleClearLot = async (targetLot: string) => {
    if (!canManageOrderStatus) {
      showNotice("คุณไม่มีสิทธิ์จัดการรอบสั่งซื้อ กรุณาติดต่อผู้ดูแลระบบ");
      return;
    }
    if (!targetLot) return;

    setIsClearing(true);
    try {
      const cleanTarget = String(targetLot).trim().toLowerCase();
      const isMatch = (s: OrderStatus) => {
        if (!s || !s.isOrdered) return false;
        const sLot =
          typeof s.lotNumber === "string"
            ? s.lotNumber.trim()
            : String(s.lotNumber || "").trim();
        if (cleanTarget === "__all__") return true;
        if (cleanTarget === "ไม่ระบุ lot" || cleanTarget === "unspecified") {
          return !sLot;
        }
        return sLot.toLowerCase() === cleanTarget;
      };

      const toDelete = orderStatuses.filter(isMatch);

      // 1. Optimistic UI update immediately
      const toDeleteBarcodes = new Set(toDelete.map((s) => String(s.barcode || "").trim()));
      setOrderStatuses((prev) =>
        prev.filter((s) => !toDeleteBarcodes.has(String(s?.barcode || "").trim()))
      );

      // 2. Delete in Firestore in chunks of 400
      if (toDelete.length > 0) {
        for (let i = 0; i < toDelete.length; i += 400) {
          const chunk = toDelete.slice(i, i + 400);
          const batch = writeBatch(db);
          chunk.forEach((s) => {
            if (s.barcode) {
              batch.delete(doc(db, "orderStatuses", getOrderStatusDocId(s.barcode)));
            }
          });
          await batch.commit();
        }
      }

      // 3. Sync through server endpoint
      fetch("/api/order-status-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lotNumber: targetLot, isOrdered: false }),
      }).catch((err) => console.warn("Sync batch clear fallback:", err));

      // 4. Reset active lot if it was cleared
      if (
        cleanTarget === "__all__" ||
        String(activeLotNumber || "").trim().toLowerCase() === cleanTarget
      ) {
        setActiveLotNumber("");
        setLotInput("");
        try {
          localStorage.removeItem("pasaya_active_order_lot");
        } catch {}
      }

      setShowClearLotModal(false);
      setSelectedLotToClear("");
      showNotice("ล้างข้อมูลรอบการสั่งซื้อเรียบร้อยแล้ว", "ok");
    } catch (err) {
      console.error("Error clearing lot:", err);
      showNotice("เกิดข้อผิดพลาดในการล้างข้อมูล Lot");
    } finally {
      setIsClearing(false);
    }
  };

  // WeakMap-cached monthly burn rate per SKU from transactions
  const { burnRateMap, monthsSpan } = useMemo(
    () => computeBurnRateData(transactions),
    [transactions]
  );

  // Extract unique suppliers
  const uniqueSuppliers = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.supplier && it.supplier.trim()) set.add(it.supplier.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "th"));
  }, [items]);

  // Generate Forecast analysis for all active (non-cancelled) items
  const forecastItems: ForecastItem[] = useMemo(() => {
    const activeItems =
      cancelledBarcodeSet && cancelledBarcodeSet.size > 0
        ? items.filter(
            (it) => !cancelledBarcodeSet.has(String(it.barcode || "").trim().toLowerCase())
          )
        : items;
    return activeItems.map((item) => {
      const bKey = String(item.barcode || "").trim().toLowerCase();
      const balance = item.currentBalance ?? 0;
      const minStock = item.minStock ?? 0;
      const unitCost = item.unitCost ?? 0;

      let monthlyBurnRate = burnRateMap.get(bKey) || 0;
      if (monthlyBurnRate === 0 && minStock > 0) {
        monthlyBurnRate = Math.max(0.5, minStock / 3);
      }

      const projectedDemand = Math.ceil(
        monthlyBurnRate * forecastHorizon * (1 + bufferPercent / 100)
      );

      const monthsOfStockRemaining =
        monthlyBurnRate > 0 ? balance / monthlyBurnRate : 999;

      const targetStockLevel = projectedDemand + minStock;
      const deficit = Math.max(0, targetStockLevel - balance);
      const recommendedOrder = deficit;
      const estimatedCost = recommendedOrder * unitCost;

      let riskLevel: ForecastItem["riskLevel"] = "ok";
      if (monthsOfStockRemaining < 1 || (balance <= 0 && monthlyBurnRate > 0)) {
        riskLevel = "critical";
      } else if (monthsOfStockRemaining < forecastHorizon) {
        riskLevel = "warning";
      } else if (monthsOfStockRemaining > forecastHorizon * 2.5 && balance > 50) {
        riskLevel = "overstock";
      }

      return {
        item,
        monthlyBurnRate: parseFloat(monthlyBurnRate.toFixed(1)),
        projectedDemand,
        monthsOfStockRemaining: parseFloat(monthsOfStockRemaining.toFixed(1)),
        recommendedOrder,
        estimatedCost,
        riskLevel,
        forecastPeriodMonths: forecastHorizon,
      };
    });
  }, [items, burnRateMap, forecastHorizon, bufferPercent, cancelledBarcodeSet]);

  // Step 1: Filter by search, line, category, supplier (decoupled from orderStatuses & selectedRisk)
  const baseFilteredItems = useMemo(() => {
    const q = deferredSearch.toLowerCase().trim();
    return forecastItems.filter((f) => {
      if (q) {
        const matchBarcode = String(f.item.barcode || "").toLowerCase().includes(q);
        const matchName = String(f.item.name || "").toLowerCase().includes(q);
        const matchSupplier = String(f.item.supplier || "").toLowerCase().includes(q);
        if (!matchBarcode && !matchName && !matchSupplier) return false;
      }

      if (selectedLines.length > 0) {
        if (!matchesLineMulti(f.item.line, selectedLines)) return false;
      }

      if (selectedCategories.length > 0) {
        if (!matchesExactOrTokenMulti(f.item.category, selectedCategories)) return false;
      }

      if (selectedSuppliers.length > 0) {
        if (!matchesExactOrTokenMulti(f.item.supplier, selectedSuppliers)) return false;
      }

      return true;
    });
  }, [
    forecastItems,
    deferredSearch,
    selectedLines,
    selectedCategories,
    selectedSuppliers,
  ]);

  // Step 2: Filter by orderStatus only when filterOrderStatus !== "all"
  const preRiskFilteredItems = useMemo(() => {
    if (filterOrderStatus === "all") return baseFilteredItems;
    return baseFilteredItems.filter((f) => {
      const oStatus = orderStatusMap.get(String(f.item.barcode || "").trim());
      const isOrdered = Boolean(oStatus?.isOrdered);
      return filterOrderStatus === "ordered" ? isOrdered : !isOrdered;
    });
  }, [baseFilteredItems, filterOrderStatus, orderStatusMap]);

  // Risk counts computed BEFORE selectedRisk filter so risk filter badges remain accurate
  const riskCounts = useMemo(() => {
    let critical = 0;
    let warning = 0;
    let ok = 0;
    let overstock = 0;
    for (let i = 0; i < preRiskFilteredItems.length; i++) {
      const r = preRiskFilteredItems[i].riskLevel;
      if (r === "critical") critical++;
      else if (r === "warning") warning++;
      else if (r === "overstock") overstock++;
      else ok++;
    }
    return {
      all: preRiskFilteredItems.length,
      critical,
      warning,
      ok,
      overstock,
    };
  }, [preRiskFilteredItems]);

  // Step 3: Filter by selectedRisk
  const filteredItems = useMemo(() => {
    if (selectedRisk === "all") return preRiskFilteredItems;
    return preRiskFilteredItems.filter((f) => f.riskLevel === selectedRisk);
  }, [preRiskFilteredItems, selectedRisk]);

  // Sort items
  const sortedItems = useMemo(() => {
    return [...filteredItems].sort((a, b) => {
      let res = 0;
      switch (sortField) {
        case "barcode":
          res = String(a.item.barcode || "").localeCompare(String(b.item.barcode || ""));
          break;
        case "name":
          res = String(a.item.name || "").localeCompare(String(b.item.name || ""), "th");
          break;
        case "line":
          res = String(a.item.line || "").localeCompare(String(b.item.line || ""), "th");
          break;
        case "balance":
          res = (a.item.currentBalance ?? 0) - (b.item.currentBalance ?? 0);
          break;
        case "burnRate":
          res = a.monthlyBurnRate - b.monthlyBurnRate;
          break;
        case "monthsRemaining":
          res = a.monthsOfStockRemaining - b.monthsOfStockRemaining;
          break;
        case "projectedDemand":
          res = a.projectedDemand - b.projectedDemand;
          break;
        case "recommendedOrder":
          res = a.recommendedOrder - b.recommendedOrder;
          break;
        case "estimatedCost":
          res = a.estimatedCost - b.estimatedCost;
          break;
        case "risk": {
          const riskWeight = { critical: 4, warning: 3, overstock: 2, ok: 1 };
          res = (riskWeight[a.riskLevel] || 0) - (riskWeight[b.riskLevel] || 0);
          break;
        }
        default:
          res = 0;
      }
      return sortOrder === "asc" ? res : -res;
    });
  }, [filteredItems, sortField, sortOrder]);

  // Reset progressive batch count when filters change
  useEffect(() => {
    if (!showAllDirectly) {
      setVisibleCount(INITIAL_BATCH);
    }
  }, [
    deferredSearch,
    selectedLines,
    selectedCategories,
    selectedSuppliers,
    selectedRisk,
    filterOrderStatus,
    forecastHorizon,
    bufferPercent,
    sortField,
    sortOrder,
    showAllDirectly,
  ]);

  // Progressive infinite scroll via IntersectionObserver
  useEffect(() => {
    if (showAllDirectly) return;
    const node = sentinelRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) =>
            prev < sortedItems.length
              ? Math.min(prev + BATCH_INCREMENT, sortedItems.length)
              : prev
          );
        }
      },
      { rootMargin: "320px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [sortedItems.length, showAllDirectly]);

  const displayedItems = useMemo(() => {
    if (showAllDirectly || visibleCount >= sortedItems.length) {
      return sortedItems;
    }
    return sortedItems.slice(0, visibleCount);
  }, [sortedItems, visibleCount, showAllDirectly]);

  const handleHeaderSort = (field: ForecastSortField) => {
    if (sortField === field) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      if (
        [
          "burnRate",
          "projectedDemand",
          "recommendedOrder",
          "estimatedCost",
          "risk",
        ].includes(field)
      ) {
        setSortOrder("desc");
      } else {
        setSortOrder("asc");
      }
    }
  };

  const renderSortIcon = (field: ForecastSortField) => {
    if (sortField !== field) {
      return (
        <ArrowUpDown className="w-3 h-3 text-slate-400 opacity-40 group-hover:opacity-100 transition" />
      );
    }
    return sortOrder === "asc" ? (
      <ArrowUp className="w-3.5 h-3.5 text-amber-500 font-bold" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-amber-500 font-bold" />
    );
  };

  // Single-pass aggregation for KPIs and Category Chart
  const { totalRecommendedBudget, totalProjectedDemandQty, chartCategoryData } = useMemo(() => {
    let budget = 0;
    let demandQty = 0;
    const catMap = new Map<
      string,
      { currentVal: number; demandVal: number; orderVal: number }
    >();

    for (let i = 0; i < sortedItems.length; i++) {
      const f = sortedItems[i];
      budget += f.estimatedCost;
      demandQty += f.projectedDemand;

      const cat = f.item.category || "ทั่วไป";
      let cur = catMap.get(cat);
      if (!cur) {
        cur = { currentVal: 0, demandVal: 0, orderVal: 0 };
        catMap.set(cat, cur);
      }
      const unitCost = f.item.unitCost ?? 0;
      cur.currentVal += (f.item.currentBalance ?? 0) * unitCost;
      cur.demandVal += f.projectedDemand * unitCost;
      cur.orderVal += f.estimatedCost;
    }

    const chartData = Array.from(catMap.entries())
      .sort((a, b) => b[1].orderVal - a[1].orderVal)
      .slice(0, 6)
      .map(([cat, val]) => ({
        category: cat,
        "สต็อกปัจจุบัน (฿)": Math.round(val.currentVal),
        "ความต้องการใช้ (฿)": Math.round(val.demandVal),
        "งบสั่งซื้อเพิ่ม (฿)": Math.round(val.orderVal),
      }));

    return {
      totalRecommendedBudget: budget,
      totalProjectedDemandQty: demandQty,
      chartCategoryData: chartData,
    };
  }, [sortedItems]);

  const getExportData = () => {
    const headers = [
      "Barcode",
      "ชื่อรายการสินค้า",
      "ชนิด",
      "ไลน์",
      "หน่วย",
      "คงเหลือปัจจุบัน",
      "Min Stock",
      "อัตราการใช้เฉลี่ยต่อเดือน (หน่วย/เดือน)",
      `ความต้องการใช้ล่วงหน้า ${forecastHorizon} เดือน (+${bufferPercent}%)`,
      "จำนวนสต็อกจะพอใช้ (เดือน)",
      "จำนวนแนะนำให้สั่งซื้อ (หน่วย)",
      "ราคาต่อหน่วย (บาท)",
      "งบประมาณสั่งซื้อ (บาท)",
      "ระดับความเสี่ยง",
      "หมายเหตุสั่งซื้อ",
      "เลขที่ Lot สั่งซื้อ",
      "Supplier",
    ];

    const rows = sortedItems.map((f) => {
      const oStatus = orderStatusMap.get(String(f.item.barcode || "").trim());
      const isOrdered = Boolean(oStatus?.isOrdered);
      const lotNumber = isOrdered ? oStatus?.lotNumber || "-" : "-";

      return [
        f.item.barcode || "",
        f.item.name || "",
        f.item.category || "",
        f.item.line || "",
        f.item.unit || "",
        f.item.currentBalance ?? 0,
        f.item.minStock ?? 0,
        f.monthlyBurnRate || 0,
        f.projectedDemand || 0,
        f.monthsOfStockRemaining > 90 ? ">90" : f.monthsOfStockRemaining,
        f.recommendedOrder || 0,
        f.item.unitCost ?? 0,
        parseFloat(f.estimatedCost.toFixed(2)),
        f.riskLevel === "critical"
          ? "วิกฤต (หมดใน < 1 เดือน)"
          : f.riskLevel === "warning"
          ? `ไม่พอ ${forecastHorizon} เดือน`
          : f.riskLevel === "overstock"
          ? "สต็อกล้น"
          : "เพียงพอ",
        isOrdered ? "สั่งซื้อแล้ว" : "ยังไม่สั่ง",
        lotNumber,
        f.item.supplier || "",
      ];
    });

    return { headers, rows };
  };

  const handleExportCSV = () => {
    const { headers, rows } = getExportData();
    exportToCSV(`PASAYA_DEMAND_FORECAST_${forecastHorizon}M`, headers, rows);
  };

  const handleExportExcel = () => {
    const { headers, rows } = getExportData();
    exportToExcel(
      `PASAYA_DEMAND_FORECAST_${forecastHorizon}M`,
      `Forecast_${forecastHorizon}M`,
      headers,
      rows
    );
  };

  const handleCreatePurchaseOrderFromFiltered = () => {
    if (!onCreatePurchaseOrder) return;
    const filterParts = [];
    if (selectedLines.length > 0) filterParts.push(`ไลน์: ${selectedLines.join(", ")}`);
    if (selectedCategories.length > 0)
      filterParts.push(`หมวด: ${selectedCategories.join(", ")}`);
    if (selectedSuppliers.length > 0)
      filterParts.push(`Supplier: ${selectedSuppliers.join(", ")}`);
    if (selectedRisk !== "all") filterParts.push(`ความเสี่ยง: ${selectedRisk}`);
    if (search) filterParts.push(`ค้นหา: "${search}"`);
    if (filterOrderStatus !== "all") {
      filterParts.push(
        `สถานะ: ${filterOrderStatus === "ordered" ? "สั่งแล้ว" : "ยังไม่ได้สั่ง"}`
      );
    }
    const filterContext =
      filterParts.length > 0
        ? filterParts.join(" | ")
        : `พยากรณ์ ${forecastHorizon} เดือน`;

    const poItems: PurchaseOrderItem[] = sortedItems.map((f) => {
      const orderQty = Math.max(0, f.recommendedOrder || 0);
      return {
        barcode: f.item.barcode,
        itemName: f.item.name,
        line: f.item.line || "-",
        supplier: f.item.supplier || "-",
        unit: f.item.unit || "ชิ้น",
        monthlyBurnRate: parseFloat(f.monthlyBurnRate.toFixed(1)),
        monthsOfStock: f.monthsOfStockRemaining,
        stockStatus:
          f.riskLevel === "critical"
            ? "out"
            : f.riskLevel === "warning"
            ? "low"
            : "ok",
        currentBalance: f.item.currentBalance ?? 0,
        minStock: f.item.minStock ?? 0,
        recommendedOrder: orderQty,
        orderQty: orderQty,
        unitPrice: f.item.unitCost || 0,
        totalCost: orderQty * (f.item.unitCost || 0),
      };
    });

    onCreatePurchaseOrder(
      poItems,
      `ดึงจากหน้าพยากรณ์สั่งซื้อ (${filterContext})`,
      bufferPercent
    );
  };

  return (
    <div className="space-y-5 pb-12">
      {/* Inline Notice / Feedback Banner */}
      {notice && (
        <div
          className={`p-3.5 rounded-2xl border flex items-center justify-between text-xs font-semibold shadow-sm ${
            notice.type === "error"
              ? "bg-rose-50 text-rose-800 border-rose-200"
              : "bg-emerald-50 text-emerald-800 border-emerald-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === "error" ? (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            onClick={() => setNotice(null)}
            className="text-slate-400 hover:text-slate-700 px-1.5 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top Welcome Banner */}
      <div className="bg-gradient-to-r from-amber-50/80 via-white to-amber-50/40 rounded-2xl p-6 text-slate-900 shadow-xs border border-amber-200/80 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300 mb-2">
            <Sparkles className="w-3.5 h-3.5 text-amber-700" />
            <span>
              ระบบพยากรณ์ความต้องการ & วางแผนสั่งซื้อล่วงหน้า (Demand Forecasting)
            </span>
          </div>
          <h2 className="text-2xl font-extrabold tracking-tight text-slate-900">
            การวางแผนสั่งซื้อล่วงหน้า {forecastHorizon} เดือน
          </h2>
          <p className="text-xs text-slate-500 mt-1 max-w-2xl">
            วิเคราะห์อัตราการเบิกจ่ายจริงเฉลี่ยต่อเดือน (ย้อนหลัง {monthsSpan} เดือน)
            เพื่อคำนวณปริมาณสินค้าที่ต้องสั่งซื้อและงบประมาณล่วงหน้าได้อย่างแม่นยำ
          </p>
        </div>

        {/* Horizon Switcher & Export */}
        <div className="flex flex-wrap items-center gap-2">
          {onCreatePurchaseOrder && (
            <button
              onClick={handleCreatePurchaseOrderFromFiltered}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-700 text-white shadow-md hover:shadow-lg transition cursor-pointer"
              title="สร้างใบสั่งซื้อเฉพาะรายการที่ Filter ณ ตอนนี้"
            >
              <Package className="w-4 h-4" />
              <span>สร้างใบสั่งซื้อจากที่กรอง ({sortedItems.length.toLocaleString()})</span>
            </button>
          )}

          <div className="bg-white p-1.5 rounded-xl border border-slate-200 flex items-center gap-1 shadow-xs">
            <span className="text-[11px] font-semibold text-slate-500 px-2 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-amber-600" />
              ช่วงเวลา:
            </span>
            {([3, 6, 9, 12] as const).map((m) => (
              <button
                key={m}
                onClick={() => setForecastHorizon(m)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  forecastHorizon === m
                    ? "bg-amber-500 text-slate-950 shadow-xs"
                    : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                }`}
              >
                {m} เดือน
              </button>
            ))}
          </div>

          {canExport && (
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleExportExcel}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition cursor-pointer"
                title="ส่งออกไฟล์ Excel (.xlsx) ตามเงื่อนไขที่กรองไว้"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>ส่งออก Excel</span>
              </button>
              <button
                onClick={handleExportCSV}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-xs transition cursor-pointer"
                title="ส่งออกไฟล์ CSV (.csv) ตามเงื่อนไขที่กรองไว้"
              >
                <Download className="w-4 h-4" />
                <span>ส่งออก CSV</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* KPI Highlight Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-600">
            <CircleDollarSign className="w-6 h-6" />
          </div>
          <div>
            <div className="text-xs text-slate-500 font-medium">
              งบสั่งซื้อที่แนะนำ ({forecastHorizon} เดือน)
            </div>
            <div className="text-xl font-extrabold text-slate-900 font-mono mt-0.5">
              ฿
              {totalRecommendedBudget.toLocaleString(undefined, {
                minimumFractionDigits: 0,
                maximumFractionDigits: 0,
              })}
            </div>
            <div className="text-[11px] text-amber-700 font-semibold mt-0.5">
              เพื่อรองรับความต้องการ + Min Stock
            </div>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-600">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div>
            <div className="text-xs text-slate-500 font-medium">
              สินค้าวิกฤต (หมดใน &lt; 1 เดือน)
            </div>
            <div className="text-xl font-extrabold text-rose-600 font-mono mt-0.5">
              {riskCounts.critical.toLocaleString()}{" "}
              <span className="text-xs font-normal text-slate-500">SKU</span>
            </div>
            <div className="text-[11px] text-rose-600 font-medium mt-0.5">
              ต้องดำเนินการสั่งซื้อด่วนที่สุด
            </div>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-600">
            <Clock className="w-6 h-6" />
          </div>
          <div>
            <div className="text-xs text-slate-500 font-medium">
              สินค้าต้องสั่งใน {forecastHorizon} เดือน
            </div>
            <div className="text-xl font-extrabold text-amber-600 font-mono mt-0.5">
              {riskCounts.warning.toLocaleString()}{" "}
              <span className="text-xs font-normal text-slate-500">SKU</span>
            </div>
            <div className="text-[11px] text-amber-700 font-medium mt-0.5">
              สต็อกไม่พอใช้ตลอดระยะ {forecastHorizon} เดือน
            </div>
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-600">
            <TrendingUp className="w-6 h-6" />
          </div>
          <div>
            <div className="text-xs text-slate-500 font-medium">
              ปริมาณความต้องการรวม ({forecastHorizon}M)
            </div>
            <div className="text-xl font-extrabold text-slate-900 font-mono mt-0.5">
              {totalProjectedDemandQty.toLocaleString()}{" "}
              <span className="text-xs font-normal text-slate-500">หน่วย</span>
            </div>
            <div className="text-[11px] text-blue-600 font-medium mt-0.5">
              รวมบัฟเฟอร์ความปลอดภัย +{bufferPercent}%
            </div>
          </div>
        </div>
      </div>

      {/* Comparison Chart: Current Stock vs Demand vs Order budget */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-amber-500" />
            <h3 className="text-sm font-bold text-slate-900">
              เปรียบเทียบมูลค่าสต็อกปัจจุบัน / ความต้องการใช้ / งบประมาณสั่งซื้อ ตามกลุ่มสินค้า (Top Categories)
            </h3>
          </div>
          <span className="text-xs text-slate-400">หน่วย: บาท (THB)</span>
        </div>

        <div className="h-64 w-full min-h-[240px]">
          {isChartReady && chartCategoryData.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={220}>
              <BarChart
                data={chartCategoryData}
                margin={{ top: 10, right: 20, left: 10, bottom: 20 }}
              >
                <XAxis
                  dataKey="category"
                  tick={{ fontSize: 11 }}
                  interval={0}
                  angle={-15}
                  textAnchor="end"
                  height={40}
                />
                <YAxis
                  tick={{ fontSize: 10 }}
                  tickFormatter={(v) => `฿${(Number(v) / 1000).toFixed(0)}k`}
                />
                <Tooltip formatter={(v: any) => `฿${Number(v).toLocaleString()}`} />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                <Bar
                  dataKey="สต็อกปัจจุบัน (฿)"
                  fill="#94a3b8"
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="ความต้องการใช้ (฿)"
                  fill="#3b82f6"
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="งบสั่งซื้อเพิ่ม (฿)"
                  fill="#f59e0b"
                  radius={[4, 4, 0, 0]}
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full w-full flex items-center justify-center text-xs text-slate-400">
              {chartCategoryData.length === 0
                ? "ไม่มีข้อมูลสำหรับแสดงกราฟตามตัวกรองปัจจุบัน"
                : "กำลังเตรียมกราฟ..."}
            </div>
          )}
        </div>
      </div>

      {/* Filter and Control Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Search */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="ค้นหาบาร์โค้ด, รายการสินค้า, Supplier..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          {/* Line Multi-Select */}
          <div>
            <MultiSelectFilter
              label="ไลน์ผลิต"
              placeholder="เลือกไลน์ (ทั้งหมด)"
              options={lines.map((l) => ({ value: l, label: l }))}
              selectedValues={selectedLines}
              onChange={setSelectedLines}
              icon={Layers}
            />
          </div>

          {/* Category Multi-Select */}
          <div>
            <MultiSelectFilter
              label="หมวดหมู่"
              placeholder="เลือกหมวดหมู่ (ทั้งหมด)"
              options={categories.map((c) => ({ value: c, label: c }))}
              selectedValues={selectedCategories}
              onChange={setSelectedCategories}
              icon={Package}
            />
          </div>

          {/* Supplier Multi-Select */}
          <div>
            <MultiSelectFilter
              label="Supplier"
              placeholder="เลือก Supplier (ทั้งหมด)"
              options={uniqueSuppliers.map((s) => ({ value: s, label: s }))}
              selectedValues={selectedSuppliers}
              onChange={setSelectedSuppliers}
              icon={Boxes}
            />
          </div>

          {/* Order Status */}
          <div>
            <select
              value={filterOrderStatus}
              onChange={(e) => setFilterOrderStatus(e.target.value as any)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-amber-500 h-[38px]"
            >
              <option value="all">สถานะสั่งซื้อทั้งหมด</option>
              <option value="ordered">สั่งซื้อแล้วรอจัดส่ง</option>
              <option value="not_ordered">ยังไม่ได้สั่งซื้อ</option>
            </select>
          </div>
        </div>

        {/* Active Filter Chips Bar */}
        {(selectedLines.length > 0 ||
          selectedCategories.length > 0 ||
          selectedSuppliers.length > 0 ||
          selectedRisk !== "all" ||
          search.trim() !== "" ||
          filterOrderStatus !== "all") && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100 text-xs">
            <span className="text-[11px] font-bold text-slate-400 mr-1">ตัวกรองที่เลือก:</span>

            {selectedLines.map((l) => (
              <span
                key={l}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 text-sky-800 border border-sky-200 text-[11px] font-medium"
              >
                <span>ไลน์: {l}</span>
                <button
                  onClick={() => setSelectedLines((prev) => prev.filter((x) => x !== l))}
                  className="text-sky-400 hover:text-sky-700 ml-0.5 cursor-pointer"
                >
                  ✕
                </button>
              </span>
            ))}

            {selectedCategories.map((c) => (
              <span
                key={c}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-medium"
              >
                <span>หมวด: {c}</span>
                <button
                  onClick={() => setSelectedCategories((prev) => prev.filter((x) => x !== c))}
                  className="text-indigo-400 hover:text-indigo-700 ml-0.5 cursor-pointer"
                >
                  ✕
                </button>
              </span>
            ))}

            {selectedSuppliers.map((s) => (
              <span
                key={s}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-medium"
              >
                <span>Supplier: {s}</span>
                <button
                  onClick={() => setSelectedSuppliers((prev) => prev.filter((x) => x !== s))}
                  className="text-emerald-400 hover:text-emerald-700 ml-0.5 cursor-pointer"
                >
                  ✕
                </button>
              </span>
            ))}

            {selectedRisk !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-50 text-rose-800 border border-rose-200 text-[11px] font-medium">
                <span>ความเสี่ยง: {selectedRisk}</span>
                <button
                  onClick={() => setSelectedRisk("all")}
                  className="text-rose-400 hover:text-rose-700 ml-0.5 cursor-pointer"
                >
                  ✕
                </button>
              </span>
            )}

            {filterOrderStatus !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-medium">
                <span>
                  สถานะ: {filterOrderStatus === "ordered" ? "สั่งซื้อแล้ว" : "ยังไม่ได้สั่งซื้อ"}
                </span>
                <button
                  onClick={() => setFilterOrderStatus("all")}
                  className="text-amber-400 hover:text-amber-700 ml-0.5 cursor-pointer"
                >
                  ✕
                </button>
              </span>
            )}

            {search && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 border border-slate-200 text-[11px] font-medium">
                <span>ค้นหา: &quot;{search}&quot;</span>
                <button
                  onClick={() => setSearch("")}
                  className="text-slate-400 hover:text-slate-700 ml-0.5 cursor-pointer"
                >
                  ✕
                </button>
              </span>
            )}

            <button
              onClick={() => {
                setSelectedLines([]);
                setSelectedCategories([]);
                setSelectedSuppliers([]);
                setSelectedRisk("all");
                setFilterOrderStatus("all");
                setSearch("");
              }}
              className="text-[11px] font-bold text-rose-600 hover:text-rose-800 ml-auto px-2 py-0.5 rounded hover:bg-rose-50 transition cursor-pointer"
            >
              ล้างตัวกรองทั้งหมด
            </button>
          </div>
        )}

        {/* Risk Toggles & Sorting Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-slate-500 font-semibold mr-1">สถานะความเสี่ยง:</span>
            <button
              onClick={() => setSelectedRisk("all")}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer ${
                selectedRisk === "all"
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              ทั้งหมด ({riskCounts.all.toLocaleString()})
            </button>
            <button
              onClick={() => setSelectedRisk("critical")}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer flex items-center gap-1 ${
                selectedRisk === "critical"
                  ? "bg-rose-600 text-white font-bold"
                  : "bg-rose-50 text-rose-800 border border-rose-200 hover:bg-rose-100"
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              วิกฤต (&lt; 1 เดือน) ({riskCounts.critical.toLocaleString()})
            </button>
            <button
              onClick={() => setSelectedRisk("warning")}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer flex items-center gap-1 ${
                selectedRisk === "warning"
                  ? "bg-amber-500 text-slate-950 font-bold"
                  : "bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100"
              }`}
            >
              ต้องสั่งซื้อใน {forecastHorizon} เดือน ({riskCounts.warning.toLocaleString()})
            </button>
            <button
              onClick={() => setSelectedRisk("ok")}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer ${
                selectedRisk === "ok"
                  ? "bg-emerald-600 text-white font-bold"
                  : "bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100"
              }`}
            >
              สต็อกเพียงพอ ({riskCounts.ok.toLocaleString()})
            </button>
            <button
              onClick={() => setSelectedRisk("overstock")}
              className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer ${
                selectedRisk === "overstock"
                  ? "bg-blue-600 text-white font-bold"
                  : "bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100"
              }`}
            >
              สต็อกล้น (&gt; 2x) ({riskCounts.overstock.toLocaleString()})
            </button>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1">
              <Calculator className="w-3.5 h-3.5 text-amber-600" />
              <span className="text-slate-500">Buffer เผื่อ:</span>
              {[0, 10, 20, 30].map((b) => (
                <button
                  key={b}
                  onClick={() => setBufferPercent(b)}
                  className={`px-2 py-0.5 rounded text-[11px] font-semibold transition cursor-pointer ${
                    bufferPercent === b
                      ? "bg-amber-500 text-slate-950 font-bold"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  +{b}%
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <span className="text-slate-500">เรียงตาม:</span>
              <select
                value={sortField}
                onChange={(e) => setSortField(e.target.value as any)}
                className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs"
              >
                <option value="estimatedCost">งบประมาณสั่งซื้อ</option>
                <option value="recommendedOrder">จำนวนแนะนำสั่งซื้อ</option>
                <option value="burnRate">อัตราการใช้ต่อเดือน</option>
                <option value="monthsRemaining">เดือนที่สต็อกพอใช้</option>
                <option value="balance">คงเหลือปัจจุบัน</option>
                <option value="name">ชื่อสินค้า</option>
              </select>
              <button
                onClick={() => setSortOrder(sortOrder === "asc" ? "desc" : "asc")}
                className="p-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
                title="สลับลำดับ มาก-น้อย"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Order Lot Management Bar & Modal */}
      <OrderLotManager
        orderStatuses={orderStatuses}
        activeLotNumber={activeLotNumber}
        lotInput={lotInput}
        canManageOrderStatus={canManageOrderStatus}
        onLotInputChange={setLotInput}
        onSaveActiveLot={handleSaveActiveLot}
        onUnlockLot={handleUnlockLot}
        onClearLot={handleClearLot}
        isClearing={isClearing}
        showClearLotModal={showClearLotModal}
        setShowClearLotModal={setShowClearLotModal}
        selectedLotToClear={selectedLotToClear}
        setSelectedLotToClear={setSelectedLotToClear}
      />

      {/* Forecast Data Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-slate-100 text-slate-700 font-semibold sticky top-0 z-10 select-none border-b border-slate-200">
              <tr>
                <th className="p-3 w-12 text-center text-slate-500">#</th>
                <th
                  onClick={() => handleHeaderSort("barcode")}
                  className="p-3 cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม บาร์โค้ด"
                >
                  <div className="flex items-center gap-1">
                    <span>บาร์โค้ด</span>
                    {renderSortIcon("barcode")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("name")}
                  className="p-3 min-w-[220px] cursor-pointer hover:bg-slate-200 transition group text-slate-800"
                  title="คลิกเพื่อเรียงตาม ชื่อรายการสินค้า"
                >
                  <div className="flex items-center gap-1">
                    <span>ชื่อรายการสินค้า</span>
                    {renderSortIcon("name")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("line")}
                  className="p-3 cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม ไลน์"
                >
                  <div className="flex items-center gap-1">
                    <span>ไลน์</span>
                    {renderSortIcon("line")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("balance")}
                  className="p-3 text-right cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม คงเหลือปัจจุบัน"
                >
                  <div className="flex items-center justify-end gap-1">
                    <span>คงเหลือ</span>
                    {renderSortIcon("balance")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("burnRate")}
                  className="p-3 text-right cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม อัตราการใช้เฉลี่ย/เดือน"
                >
                  <div className="flex items-center justify-end gap-1">
                    <span>ใช้เฉลี่ย/ด.</span>
                    {renderSortIcon("burnRate")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("monthsRemaining")}
                  className="p-3 text-right cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม จำนวนเดือนที่พอใช้"
                >
                  <div className="flex items-center justify-end gap-1">
                    <span>พอใช้ (เดือน)</span>
                    {renderSortIcon("monthsRemaining")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("projectedDemand")}
                  className="p-3 text-right cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม ความต้องการใช้"
                >
                  <div className="flex items-center justify-end gap-1">
                    <span>
                      ความต้องการ {forecastHorizon}ด. (+{bufferPercent}%)
                    </span>
                    {renderSortIcon("projectedDemand")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("recommendedOrder")}
                  className="p-3 text-right font-bold text-amber-700 cursor-pointer hover:bg-slate-200 transition group"
                  title="คลิกเพื่อเรียงตาม แนะนำสั่งซื้อ"
                >
                  <div className="flex items-center justify-end gap-1">
                    <span>แนะนำสั่งซื้อ ({forecastHorizon}M)</span>
                    {renderSortIcon("recommendedOrder")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("estimatedCost")}
                  className="p-3 text-right cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม งบประมาณสั่งซื้อ"
                >
                  <div className="flex items-center justify-end gap-1">
                    <span>งบประมาณสั่งซื้อ</span>
                    {renderSortIcon("estimatedCost")}
                  </div>
                </th>
                <th
                  onClick={() => handleHeaderSort("risk")}
                  className="p-3 text-center cursor-pointer hover:bg-slate-200 transition group text-slate-700"
                  title="คลิกเพื่อเรียงตาม สถานะความเสี่ยง"
                >
                  <div className="flex items-center justify-center gap-1">
                    <span>สถานะ</span>
                    {renderSortIcon("risk")}
                  </div>
                </th>
                <th className="p-3 text-center text-slate-700 w-40">หมายเหตุสั่งซื้อ</th>
                <th className="p-3 text-center w-24 text-slate-700">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {displayedItems.length === 0 ? (
                <tr>
                  <td colSpan={13} className="text-center py-12 text-slate-400 text-sm">
                    {items.length === 0
                      ? "กำลังโหลดข้อมูลรายการสต็อก..."
                      : "ไม่พบรายการที่ตรงกับเงื่อนไขการกรอง"}
                  </td>
                </tr>
              ) : (
                displayedItems.map((f, idx) => {
                  const it = f.item;
                  const cleanCode = String(it.barcode || "").trim();
                  const oStatus = orderStatusMap.get(cleanCode);
                  const isOrdered = Boolean(oStatus?.isOrdered);
                  const lotLabel = oStatus?.lotNumber ? String(oStatus.lotNumber).trim() : "-";
                  const isCurrentLot =
                    isOrdered && Boolean(activeLotNumber) && lotLabel === activeLotNumber;
                  const balance = it.currentBalance ?? 0;

                  return (
                    <tr
                      key={`${it.id || cleanCode}_${idx}`}
                      onClick={() => onSelectItem(it)}
                      onDoubleClick={() => onSelectItem(it)}
                      style={{ contentVisibility: "auto", containIntrinsicSize: "0 54px" }}
                      className={`transition cursor-pointer ${
                        isOrdered
                          ? "bg-emerald-50/70 hover:bg-emerald-100"
                          : "hover:bg-amber-50/40"
                      }`}
                    >
                      <td className="p-3 text-center text-slate-400 font-mono">{idx + 1}</td>
                      <td className="p-3 font-mono font-bold text-slate-800">{cleanCode}</td>
                      <td className="p-3 font-medium text-slate-900">
                        <div>{it.name}</div>
                        <div className="text-[10px] text-slate-400 flex items-center gap-2">
                          <span>ชนิด: {it.category || "-"}</span>
                          {it.supplier && <span>| Supplier: {it.supplier}</span>}
                        </div>
                      </td>

                      <td className="p-3 text-slate-600">{it.line || "-"}</td>
                      <td className="p-3 text-right font-mono font-bold">
                        <span className={balance <= 0 ? "text-rose-600" : "text-slate-900"}>
                          {balance.toLocaleString()}
                        </span>{" "}
                        <span className="text-[10px] text-slate-400">{it.unit}</span>
                      </td>
                      <td className="p-3 text-right font-mono text-slate-700">
                        {f.monthlyBurnRate.toLocaleString()}
                      </td>
                      <td className="p-3 text-right font-mono">
                        <span
                          className={`font-bold px-1.5 py-0.5 rounded text-[11px] ${
                            f.monthsOfStockRemaining < 1
                              ? "bg-rose-100 text-rose-800"
                              : f.monthsOfStockRemaining < forecastHorizon
                              ? "bg-amber-100 text-amber-800"
                              : "bg-emerald-50 text-emerald-700"
                          }`}
                        >
                          {f.monthsOfStockRemaining > 90 ? ">90" : f.monthsOfStockRemaining} ด.
                        </span>
                      </td>
                      <td className="p-3 text-right font-mono text-slate-800">
                        {f.projectedDemand.toLocaleString()} {it.unit}
                      </td>
                      <td className="p-3 text-right">
                        {f.recommendedOrder > 0 ? (
                          <span className="font-bold text-amber-700 font-mono text-sm bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                            +{f.recommendedOrder.toLocaleString()} {it.unit}
                          </span>
                        ) : (
                          <span className="text-slate-400 text-[11px]">เพียงพอ</span>
                        )}
                      </td>
                      <td className="p-3 text-right font-mono font-bold text-emerald-700">
                        {f.estimatedCost > 0
                          ? `฿${f.estimatedCost.toLocaleString(undefined, {
                              maximumFractionDigits: 0,
                            })}`
                          : "-"}
                      </td>
                      <td className="p-3 text-center">
                        <div className="flex flex-col items-center gap-1">
                          {f.riskLevel === "critical" ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800">
                              <AlertTriangle className="w-3 h-3" /> วิกฤต
                            </span>
                          ) : f.riskLevel === "warning" ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                              สั่งซื้อ {forecastHorizon}M
                            </span>
                          ) : f.riskLevel === "overstock" ? (
                            <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-blue-50 text-blue-700 border border-blue-200">
                              สต็อกล้น
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700">
                              เพียงพอ
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Column 12: หมายเหตุสั่งซื้อ */}
                      <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-col items-center justify-center gap-1">
                          <label
                            className={`inline-flex items-center gap-1.5 ${
                              !activeLotNumber || !canManageOrderStatus
                                ? "cursor-not-allowed opacity-50"
                                : "cursor-pointer"
                            }`}
                            title={
                              !canManageOrderStatus
                                ? "คุณไม่มีสิทธิ์จัดการสถานะสั่งซื้อ (กำหนดได้ในเมนู พนักงาน & สิทธิ์)"
                                : !activeLotNumber
                                ? "กรุณาสร้างหรือเลือก และกด 'บันทึก Lot' ด้านบนก่อนทำการติ๊กสั่งซื้อ"
                                : isOrdered
                                ? `คลิกเพื่อยกเลิกสถานะสั่งซื้อ (Lot: ${lotLabel})`
                                : `คลิกเพื่อบันทึกสั่งซื้อเข้า Lot: ${activeLotNumber}`
                            }
                          >
                            <input
                              type="checkbox"
                              className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500 cursor-pointer disabled:cursor-not-allowed accent-indigo-600"
                              disabled={!activeLotNumber || !canManageOrderStatus}
                              checked={isOrdered}
                              onChange={(e) =>
                                handleToggleOrderStatus(cleanCode, e.target.checked)
                              }
                            />
                            <span
                              className={`text-[11px] font-medium select-none ${
                                isOrdered ? "text-emerald-700 font-semibold" : "text-slate-400"
                              }`}
                            >
                              {isOrdered ? "สั่งซื้อแล้ว" : "ยังไม่สั่ง"}
                            </span>
                          </label>

                          {isOrdered && (
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                isCurrentLot
                                  ? "bg-emerald-100 text-emerald-800 border-emerald-300 shadow-xs"
                                  : "bg-indigo-50 text-indigo-700 border-indigo-200"
                              }`}
                              title={`เลขที่รอบ Lot: ${lotLabel}`}
                            >
                              Lot: {lotLabel}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Column 13: จัดการ */}
                      <td className="p-3 text-center" onClick={(e) => e.stopPropagation()}>
                        {canReceive ? (
                          <button
                            onClick={() => onQuickMove(it, "in")}
                            className="px-2 py-1 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition shadow-sm cursor-pointer"
                          >
                            + รับเข้า
                          </button>
                        ) : (
                          <button
                            onClick={() => onSelectItem(it)}
                            className="px-2 py-1 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
                          >
                            ดูข้อมูล
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Progressive Scroll Sentinel */}
        {!showAllDirectly && displayedItems.length < sortedItems.length && (
          <div
            ref={sentinelRef}
            className="px-5 py-3 bg-amber-50/40 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600"
          >
            <span>
              กำลังแสดง {displayedItems.length.toLocaleString()} จาก{" "}
              {sortedItems.length.toLocaleString()} รายการ (เลื่อนลงเพื่อโหลดเพิ่มอัตโนมัติ)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setVisibleCount((prev) =>
                    Math.min(prev + BATCH_INCREMENT * 2, sortedItems.length)
                  )
                }
                className="px-3 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 font-semibold cursor-pointer"
              >
                โหลดเพิ่ม +120 รายการ
              </button>
              <button
                type="button"
                onClick={() => setShowAllDirectly(true)}
                className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold cursor-pointer"
              >
                แสดงทั้งหมดทันที ({sortedItems.length.toLocaleString()})
              </button>
            </div>
          </div>
        )}

        <div className="bg-slate-50 px-5 py-3 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-600">
          <span>
            แสดง {displayedItems.length.toLocaleString()} จากทั้งหมด{" "}
            {sortedItems.length.toLocaleString()} รายการพยากรณ์
          </span>
          <span>
            งบสั่งซื้อแนะนำรวม ({forecastHorizon} เดือน):{" "}
            <strong className="text-amber-700">
              ฿{totalRecommendedBudget.toLocaleString(undefined, { maximumFractionDigits: 0 })}
            </strong>
          </span>
        </div>
      </div>
    </div>
  );
};
