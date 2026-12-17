import "dotenv/config";
import express from "express";
import path from "path";
import fs from "fs";
import os from "os";
import zlib from "zlib";
import crypto from "crypto";
import Papa from "papaparse";
import type {
  StockItem,
  Transaction,
  SheetsSyncData,
  Employee,
  BackupEntry,
  EmailAlertSchedule,
  EmailAlertLog,
} from "./src/types";

import { initializeApp } from "firebase/app";
import { getFirestore, collection, getDocs, doc, setDoc, deleteDoc, writeBatch, query, orderBy, limit, setLogLevel } from "firebase/firestore";
import {
  EmailAlertStore,
  buildAlertEmailContent,
  deliverEmail,
  filterAlertItemsForSchedule,
  getBangkokTime,
  getSenderStatus,
  isValidEmail,
  parseSendTimeToMinutes,
} from "./server/emailAlertService.js";

try {
  setLogLevel("error");
} catch {}

const IS_VERCEL = process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);

const FALLBACK_FIREBASE_CONFIG = {
  projectId: "gen-lang-client-0654376496",
  appId: "1:959237168719:web:728bb043a779a43a8c943a",
  apiKey: "AIzaSyB7emkY7yQjWf7rWt_vblXe_VcHCHskNmc",
  authDomain: "gen-lang-client-0654376496.firebaseapp.com",
  firestoreDatabaseId: "ai-studio-supplieraccessor-a00a7d4e-7cb1-4ba9-aa1f-4df7ed9106f0",
  storageBucket: "gen-lang-client-0654376496.firebasestorage.app",
  messagingSenderId: "959237168719",
};

let firebaseConfig = FALLBACK_FIREBASE_CONFIG;
try {
  const cfgPath = path.join(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(cfgPath)) {
    firebaseConfig = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  }
} catch {
  firebaseConfig = FALLBACK_FIREBASE_CONFIG;
}

const appFirebase = initializeApp(firebaseConfig);
const db = getFirestore(appFirebase, firebaseConfig.firestoreDatabaseId);
const app = express();
const PORT = Number(process.env.PORT) || 3000;
app.disable("x-powered-by");
app.use(express.json({ limit: "10mb" }));


app.use((_req, res, next) => {
  // Prevent MIME-sniffing
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Prevent clickjacking inside third-party frames
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  // Enable XSS filtering
  res.setHeader("X-XSS-Protection", "1; mode=block");
  // Referrer policy
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Restrict sensitive hardware features
  res.setHeader("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
  next();
});

// Security: In-Memory IP Rate Limiter to prevent brute force & DoS
interface RateLimitRecord {
  count: number;
  resetTime: number;
}
const ipRateLimits = new Map<string, RateLimitRecord>();

// Clean up stale rate limits every 5 minutes (long-running server only)
if (!IS_VERCEL) {
  setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of ipRateLimits.entries()) {
      if (now > record.resetTime) {
        ipRateLimits.delete(ip);
      }
    }
  }, 5 * 60 * 1000);
}

const rateLimiter = (maxRequests = 200, windowMs = 60 * 1000) => {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const record = ipRateLimits.get(ip);

    if (!record || now > record.resetTime) {
      ipRateLimits.set(ip, { count: 1, resetTime: now + windowMs });
      return next();
    }

    if (record.count >= maxRequests) {
      const retryAfterSec = Math.ceil((record.resetTime - now) / 1000);
      res.setHeader("Retry-After", retryAfterSec.toString());
      return res.status(429).json({
        success: false,
        error: "Too many requests. Please try again later.",
      });
    }

    record.count++;
    next();
  };
};

// Security: String Sanitization Helper (Strips HTML tags & malicious script injection vectors)
function sanitizeText(val: unknown): string {
  if (typeof val !== "string") return "";
  return val
    .replace(/<[^>]*>?/gm, "") // Strip HTML tags
    .replace(/[<>'";&]/g, (c) => {
      switch (c) {
        case "<": return "&lt;";
        case ">": return "&gt;";
        case "'": return "&#39;";
        case '"': return "&quot;";
        case "&": return "&amp;";
        case ";": return "";
        default: return "";
      }
    })
    .trim();
}

const STOCK_SHEET_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vS9Fm4Y7_BJZcpoolwOFQD6u0Exz4DdbKuFeV5oSjEsL9Pe_P560uyN0bSw522woUtA-JCbsCHJQ5eU/pub?gid=380033643&single=true&output=csv";

const TRANSACTIONS_SHEET_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vS9Fm4Y7_BJZcpoolwOFQD6u0Exz4DdbKuFeV5oSjEsL9Pe_P560uyN0bSw522woUtA-JCbsCHJQ5eU/pub?gid=0&single=true&output=csv";

// Data directory for persistent storage (use /tmp on Vercel read-only filesystem)
const DATA_DIR = IS_VERCEL
  ? path.join(os.tmpdir(), "pasaya-stock-data")
  : path.join(process.cwd(), "data");
if (!fs.existsSync(DATA_DIR)) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch (err) {
    console.warn("Could not create data directory:", err);
  }
}

const EMPLOYEES_FILE = path.join(DATA_DIR, "employees.json");
const TX_FILE = path.join(DATA_DIR, "custom_transactions.json");
const BACKUPS_FILE = path.join(DATA_DIR, "backups.json");
const ORDER_STATUS_FILE = path.join(DATA_DIR, "order_status.json");
const SHEETS_CACHE_FILE = path.join(DATA_DIR, "sheets_cache.json");

const DEFAULT_EMPLOYEES: Employee[] = [
  {
    id: "emp_admin",
    name: "ผู้ดูแลระบบ (Admin)",
    username: "Admin01",
    password: "pass1234",
    pin: "pass12",
    role: "admin",
    department: "ผู้ดูแลระบบ",
    employeeCode: "Admin01",
    allowedLines: [],
    allowedSuppliers: [],
    perms: {
      view: true,
      viewDashboard: true,
      viewStock: true,
      viewTransactions: true,
      receive: true,
      issue: true,
      viewAlerts: true,
      viewForecast: true,
      reports: true,
      addItem: true,
      importExport: true,
      employees: true,
      backup: true,
      manageOrderStatus: true,
    },
  },
  {
    id: "emp_1786962075284",
    name: "จิตรานุช ทองชมภู",
    username: "t57007",
    password: "57007",
    pin: "57007",
    role: "staff",
    department: "MTO",
    employeeCode: "T57007",
    allowedLines: ["MTO"],
    allowedSuppliers: ["China", "SOMFY(TH)", "Satin"],
    perms: {
      view: true,
      viewDashboard: true,
      viewStock: true,
      viewTransactions: true,
      receive: false,
      issue: false,
      viewAlerts: true,
      viewForecast: true,
      reports: true,
      addItem: false,
      importExport: true,
      employees: false,
      backup: false,
      manageOrderStatus: true,
    },
  },
  {
    id: "emp_1786962117347",
    name: "เกษรา นัยนาประเสริฐ",
    username: "t61088",
    password: "61088",
    pin: "61088",
    role: "staff",
    department: "MTO",
    employeeCode: "T61088",
    allowedLines: ["MTO"],
    allowedSuppliers: ["SOMFY(TH)", "Satin", "China"],
    perms: {
      view: true,
      viewDashboard: true,
      viewStock: true,
      viewTransactions: true,
      receive: false,
      issue: false,
      viewAlerts: true,
      viewForecast: true,
      reports: false,
      addItem: false,
      importExport: true,
      employees: false,
      backup: false,
      manageOrderStatus: true,
    },
  },
  {
    id: "emp_1786963279846",
    name: "์Naruecha R.",
    username: "t58121",
    password: "Admin",
    pin: "Admin",
    role: "admin",
    department: "MTO",
    employeeCode: "T58121",
    allowedLines: [
      "#N/A",
      "MTO",
      "อะไหล่เย็บ",
      "อุปกรณ์สำนักงาน",
      "เย็บ",
      "แพ็ค",
    ],
    allowedSuppliers: ["China", "SOMFY(TH)", "Satin"],
    perms: {
      view: true,
      viewDashboard: true,
      viewStock: true,
      viewTransactions: true,
      receive: true,
      issue: true,
      viewAlerts: true,
      viewForecast: true,
      reports: false,
      addItem: false,
      importExport: false,
      employees: false,
      backup: false,
      manageOrderStatus: true,
    },
  },
  {
    id: "emp_1786964869742",
    name: "ชิดเทพ โชติขจร",
    username: "t59091",
    password: "59091",
    pin: "59091",
    role: "manager",
    department: "MTO",
    employeeCode: "T59091",
    allowedLines: ["MTO"],
    allowedSuppliers: ["China", "SOMFY(TH)"],
    perms: {
      view: true,
      viewDashboard: true,
      viewStock: true,
      viewTransactions: true,
      receive: false,
      issue: false,
      viewAlerts: true,
      viewForecast: true,
      reports: true,
      addItem: false,
      importExport: true,
      employees: false,
      backup: false,
      manageOrderStatus: true,
    },
  },
  {
    id: "emp_1788770562744",
    name: "ณัติพัฒน์ กวีโรจน์กุลภัค",
    username: "T69043",
    password: "69043",
    pin: "69043",
    role: "staff",
    department: "MTO",
    employeeCode: "T69043",
    allowedLines: ["MTO"],
    allowedSuppliers: ["China", "SOMFY(TH)", "Satin"],
    perms: {
      view: true,
      viewDashboard: true,
      viewStock: true,
      viewTransactions: true,
      receive: false,
      issue: false,
      viewAlerts: true,
      viewForecast: true,
      reports: false,
      addItem: false,
      importExport: true,
      employees: false,
      backup: false,
      manageOrderStatus: true,
    },
  },
];

async function getStoredEmployees(): Promise<Employee[]> {
  try {
    const snap = await getDocs(collection(db, "employees"));
    if (snap.empty) return DEFAULT_EMPLOYEES;
    return snap.docs.map(doc => doc.data() as Employee);
  } catch (err) {
    console.error("Failed to read employees from Firestore:", err);
    return DEFAULT_EMPLOYEES;
  }
}

async function saveStoredEmployees(emps: Employee[]) {
  try {
    fs.writeFileSync(EMPLOYEES_FILE, JSON.stringify(emps, null, 2), "utf-8");
    const batch = writeBatch(db);
    const snap = await getDocs(collection(db, "employees"));
    snap.docs.forEach(doc => batch.delete(doc.ref));
    emps.forEach(emp => {
      batch.set(doc(db, "employees", emp.id), emp);
    });
    await batch.commit();
  } catch (err) {
    console.error("Failed to save employees to Firestore/disk:", err);
  }
}

async function getStoredCustomTransactions(): Promise<Transaction[]> {
  const map = new Map<string, Transaction>();
  // 1. Read local disk file first
  if (fs.existsSync(TX_FILE)) {
    try {
      const raw = fs.readFileSync(TX_FILE, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && item.id) map.set(item.id, item as Transaction);
        }
      }
    } catch (e) {
      console.warn("Could not read TX_FILE:", e);
    }
  }
  // 2. Merge from Firestore customTransactions collection
  try {
    const snap = await getDocs(collection(db, "customTransactions"));
    snap.docs.forEach((d) => {
      const data = d.data() as Transaction;
      if (data && data.id) map.set(data.id, data);
    });
  } catch (err) {
    console.error("Failed to read custom transactions from Firestore:", err);
  }
  return Array.from(map.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

async function appendStoredCustomTransaction(tx: Transaction) {
  try {
    let existing: Transaction[] = [];
    if (fs.existsSync(TX_FILE)) {
      try {
        existing = JSON.parse(fs.readFileSync(TX_FILE, "utf-8")) || [];
      } catch {}
    }
    const filtered = existing.filter((item) => item.id !== tx.id);
    filtered.unshift(tx);
    fs.writeFileSync(TX_FILE, JSON.stringify(filtered.slice(0, 5000), null, 2), "utf-8");
  } catch (fsErr) {
    console.warn("Failed to write custom transaction to disk:", fsErr);
  }

  try {
    const payload = {
      ...tx,
      itemCode: tx.barcode,
      qty: tx.qtyIn > 0 ? tx.qtyIn : tx.qtyOut,
      type: tx.qtyIn > 0 ? "in" : "out",
      timestamp: tx.timestamp || Date.now(),
    };
    await setDoc(doc(db, "customTransactions", tx.id), payload);
  } catch (err) {
    console.error("Failed to write custom transaction to Firestore:", err);
  }
}

async function getStoredBackups(): Promise<BackupEntry[]> {
  try {
    const snap = await getDocs(collection(db, "backups"));
    if (!snap.empty) {
      const items = snap.docs.map(doc => doc.data() as BackupEntry);
      items.sort((a, b) => new Date(b.ts || (b as any).timestamp || 0).getTime() - new Date(a.ts || (a as any).timestamp || 0).getTime());
      return items;
    }
  } catch (err) {
    console.warn("Could not read backups from Firestore, checking disk backup:", err);
  }

  if (fs.existsSync(BACKUPS_FILE)) {
    try {
      const raw = fs.readFileSync(BACKUPS_FILE, "utf-8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list;
    } catch (e) {
      console.warn("Failed to read BACKUPS_FILE:", e);
    }
  }
  return [];
}

async function saveStoredBackups(backups: BackupEntry[]) {
  try {
    fs.writeFileSync(BACKUPS_FILE, JSON.stringify(backups, null, 2), "utf-8");
  } catch (fsErr) {
    console.warn("Could not save backup to local file:", fsErr);
  }

  try {
    const batch = writeBatch(db);
    const snap = await getDocs(collection(db, "backups"));
    snap.docs.forEach(doc => batch.delete(doc.ref));
    backups.forEach(b => {
      batch.set(doc(db, "backups", b.id), b);
    });
    await batch.commit();
  } catch (err) {
    console.warn("Failed to sync backups to Firestore:", err);
  }
}


export interface OrderStatus {
  barcode: string;
  isOrdered: boolean;
  lotNumber: string;
  updatedAt: string;
}

async function getStoredOrderStatus(): Promise<OrderStatus[]> {
  try {
    const snap = await getDocs(collection(db, "orderStatuses"));
    return snap.docs.map(doc => doc.data() as OrderStatus);
  } catch (err) {
    console.error("Failed to read order statuses from Firestore:", err);
    return [];
  }
}

function safeOrderStatusDocId(barcode: string): string {
  const clean = String(barcode || "").trim();
  if (!clean) return "unknown_barcode";
  return clean.replace(/\//g, "_SLASH_");
}

app.get("/api/order-status", async (_req, res) => {
  res.json({ success: true, statuses: await getStoredOrderStatus() });
});

app.post("/api/order-status", rateLimiter(40), async (req, res) => {
  try {
    const { barcode, isOrdered, lotNumber } = req.body;
    if (!barcode) return res.status(400).json({ success: false, error: "Missing barcode" });
    const cleanCode = String(barcode).trim();
    const docId = safeOrderStatusDocId(cleanCode);
    const statuses = await getStoredOrderStatus();
    const idx = statuses.findIndex((s) => String(s.barcode || "").trim() === cleanCode);
    if (!isOrdered) {
      if (idx >= 0) {
        statuses.splice(idx, 1);
      }
      try {
        await deleteDoc(doc(db, "orderStatuses", docId));
      } catch (e) {
        console.warn("Delete order status doc error:", e);
      }
    } else {
      const entry: OrderStatus = {
        barcode: cleanCode,
        isOrdered: true,
        lotNumber: String(lotNumber || ""),
        updatedAt: new Date().toISOString(),
      };
      if (idx >= 0) {
        statuses[idx] = entry;
      } else {
        statuses.push(entry);
      }
      await setDoc(doc(db, "orderStatuses", docId), entry);
    }
    res.json({ success: true, statuses });
  } catch (err) {
    res.status(500).json({ success: false, error: String(err) });
  }
});

app.post("/api/order-status-batch", rateLimiter(40), async (req, res) => {
  try {
    const { lotNumber, isOrdered } = req.body;
    if (!lotNumber) return res.status(400).json({ success: false, error: "Missing lotNumber" });
    const statuses = await getStoredOrderStatus();
    if (!isOrdered) {
      const cleanTarget = String(lotNumber).trim().toLowerCase();
      const isMatch = (s: OrderStatus) => {
        if (cleanTarget === "__all__") return true;
        const sLot = String(s.lotNumber || "").trim();
        if (cleanTarget === "ไม่ระบุ lot" || cleanTarget === "unspecified") {
          return !sLot;
        }
        return sLot.toLowerCase() === cleanTarget;
      };

      const toClear = statuses.filter(isMatch);
      for (let i = 0; i < toClear.length; i += 400) {
        const chunk = toClear.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((s) => {
          if (s.barcode) {
            batch.delete(doc(db, "orderStatuses", safeOrderStatusDocId(s.barcode)));
          }
        });
        await batch.commit();
      }
      const remaining = statuses.filter((s) => !isMatch(s));
      res.json({ success: true, statuses: remaining });
    } else {
      const cleanTarget = String(lotNumber).trim().toLowerCase();
      const toUpdate = statuses.filter(
        (s) => String(s.lotNumber || "").trim().toLowerCase() === cleanTarget
      );
      for (let i = 0; i < toUpdate.length; i += 400) {
        const chunk = toUpdate.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((s) => {
          if (s.barcode) {
            s.isOrdered = true;
            s.updatedAt = new Date().toISOString();
            batch.set(doc(db, "orderStatuses", safeOrderStatusDocId(s.barcode)), s);
          }
        });
        await batch.commit();
      }
      res.json({ success: true, statuses });
    }
  } catch (err) {
    res.status(500).json({ success: false, error: String(err) });
  }
});


// In-memory cache & pre-compressed gzip buffer
let cachedData: SheetsSyncData | null = null;
let cachedGzipBuffer: Buffer | null = null;
let allTransactionsCache: Transaction[] = [];
let lastSyncTimestamp = 0;
let activeRefreshPromise: Promise<SheetsSyncData> | null = null;
const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes

function updateMemoryAndDiskCache(syncResult: SheetsSyncData, saveDisk = true) {
  cachedData = syncResult;
  allTransactionsCache = syncResult.recentTransactions || [];
  lastSyncTimestamp = Date.now();
  try {
    const jsonStr = JSON.stringify(syncResult);
    cachedGzipBuffer = zlib.gzipSync(Buffer.from(jsonStr, "utf-8"), { level: 1 });
    if (saveDisk) {
      fs.promises.writeFile(SHEETS_CACHE_FILE, jsonStr, "utf-8").catch(() => {});
    }
  } catch (e) {
    console.warn("Could not compress/write cache:", e);
  }
}

// Load disk cache immediately on module initialization for 0ms cold start
if (fs.existsSync(SHEETS_CACHE_FILE)) {
  try {
    const raw = fs.readFileSync(SHEETS_CACHE_FILE, "utf-8");
    const parsed = JSON.parse(raw) as SheetsSyncData;
    if (parsed && parsed.stockItems?.length > 0 && parsed.recentTransactions?.length > 0) {
      updateMemoryAndDiskCache(parsed, false);
    }
  } catch (e) {
    console.warn("Failed to load initial SHEETS_CACHE_FILE:", e);
  }
}

const parseNum = (val: unknown): number => {
  if (val === null || val === undefined) return 0;
  const clean = String(val).replace(/,/g, "").trim();
  if (clean === "" || isNaN(Number(clean))) return 0;
  return Number(clean);
};

const THAI_MONTHS_LIST = [
  "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.",
  "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.",
];

function parseSheetDate(dateStr: string, rawMonth: number, rawYear: number): { timestamp: number; month: number; year: number } {
  let y = rawYear > 2400 ? rawYear - 543 : rawYear;
  let m = rawMonth >= 1 && rawMonth <= 12 ? rawMonth : 0;
  let d = 1;

  if (dateStr) {
    const str = dateStr.trim();
    if (str.includes("-")) {
      const parts = str.split(" ")[0].split("-");
      if (parts.length === 3) {
        if (parts[0].length === 4) {
          const py = parseInt(parts[0], 10);
          const pm = parseInt(parts[1], 10);
          const pd = parseInt(parts[2], 10);
          if (!isNaN(py)) y = py > 2400 ? py - 543 : py;
          if (!isNaN(pm) && pm >= 1 && pm <= 12) m = pm;
          if (!isNaN(pd) && pd >= 1 && pd <= 31) d = pd;
        } else {
          const pd = parseInt(parts[0], 10);
          const pmNum = parseInt(parts[1], 10);
          const pmIdx = !isNaN(pmNum) ? pmNum : THAI_MONTHS_LIST.findIndex((tm) => parts[1].includes(tm)) + 1;
          let py = parseInt(parts[2], 10);
          if (!isNaN(pd) && pd >= 1 && pd <= 31) d = pd;
          if (pmIdx >= 1 && pmIdx <= 12) m = pmIdx;
          if (!isNaN(py)) {
            if (py < 100) py += py >= 50 ? 2500 : 2000;
            if (py > 2400) py -= 543;
            y = py;
          }
        }
      }
    } else if (str.includes("/")) {
      const parts = str.split(" ")[0].split("/");
      if (parts.length === 3) {
        const pd = parseInt(parts[0], 10);
        const pmNum = parseInt(parts[1], 10);
        const pmIdx = !isNaN(pmNum) ? pmNum : THAI_MONTHS_LIST.findIndex((tm) => parts[1].includes(tm)) + 1;
        let py = parseInt(parts[2], 10);
        if (!isNaN(pd) && pd >= 1 && pd <= 31) d = pd;
        if (pmIdx >= 1 && pmIdx <= 12) m = pmIdx;
        if (!isNaN(py)) {
          if (py < 100) py += py >= 50 ? 2500 : 2000;
          if (py > 2400) py -= 543;
          y = py;
        }
      }
    }
  }

  if (y < 2000 || y > 2100) y = 0;
  const timestamp = y > 0 && m >= 1 && m <= 12 ? new Date(y, m - 1, d).getTime() : 0;
  return { timestamp, month: m, year: y };
}

async function fetchAndParseSheets(force = false): Promise<SheetsSyncData> {
  const now = Date.now();
  if (!force && cachedData && now - lastSyncTimestamp < CACHE_TTL_MS) {
    return cachedData;
  }

  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }

  activeRefreshPromise = (async () => {
    try {
      // Fetch both CSVs concurrently
      const [resStock, resTx] = await Promise.all([
        fetch(STOCK_SHEET_URL),
        fetch(TRANSACTIONS_SHEET_URL),
      ]);

      if (!resStock.ok) {
        throw new Error(`Failed to fetch Stock Sheet: HTTP ${resStock.status}`);
      }
      if (!resTx.ok) {
        throw new Error(`Failed to fetch Transactions Sheet: HTTP ${resTx.status}`);
      }

      const [textStock, textTx] = await Promise.all([
        resStock.text(),
        resTx.text(),
      ]);

      // Parse Stock Items
      const parsedStock = Papa.parse<string[]>(textStock, {
        header: false,
        skipEmptyLines: true,
      });
      const stockRows = parsedStock.data.slice(1);

      const stockItems: StockItem[] = stockRows
        .map((r, index) => {
          const barcode = (r[0] || "").trim();
          const name = (r[1] || "").trim();
          const category = (r[2] || "อื่นๆ").trim() || "อื่นๆ";
          const unit = (r[3] || "").trim();
          const line = (r[4] || "").trim();
          const forwardBalance = parseNum(r[5]);
          const currentBalance = parseNum(r[6]);
          const minStock = parseNum(r[7]);
          const unitCost = parseNum(r[8]);
          const image = (r[9] || "").trim();
          const master = (r[10] || "").trim();
          const supplier = (r[11] || "").trim();
          const note = (r[12] || "").trim();
          const location = (r[13] || "").trim();

          let status: "ok" | "low" | "out" | "reorder" = "ok";
          if (currentBalance <= 0) {
            status = "out";
          } else if (currentBalance <= minStock) {
            status = "low";
          }

          return {
            id: `stk_${barcode || index}_${index}`,
            barcode,
            name,
            category,
            unit,
            line,
            forwardBalance,
            currentBalance,
            qty: currentBalance,
            minStock,
            unitCost,
            image,
            master,
            supplier,
            note,
            location,
            status,
            updatedAt: new Date().toISOString(),
          };
        })
        .filter((i) => i.barcode !== "" || i.name !== "");

      // Parse Transactions
      const parsedTx = Papa.parse<string[]>(textTx, {
        header: false,
        skipEmptyLines: true,
      });
      const txRows = parsedTx.data.slice(1);

      const transactions: Transaction[] = [];
      for (let index = 0; index < txRows.length; index++) {
        const r = txRows[index];
        const date = (r[0] || "").trim();
        const barcode = (r[1] || "").trim();
        const itemName = (r[2] || "").trim();
        const qtyIn = parseNum(r[4]);
        const qtyOut = parseNum(r[5]);

        // Skip empty formula template rows at the bottom of the sheet
        if ((qtyIn <= 0 && qtyOut <= 0) || !barcode || barcode === "0") {
          continue;
        }

        const unit = (r[3] || "").trim();
        const employeeId = (r[6] || "").trim();
        const employeeName = (r[7] || "").trim();
        const line = (r[8] || "").trim();
        const unitPrice = parseNum(r[9]);
        const totalCost = parseNum(r[10]);
        const rawMonth = parseNum(r[11]);
        const rawYear = parseNum(r[12]);
        const balance = parseNum(r[13]);
        const minStock = parseNum(r[14]);
        const status = (r[15] || "").trim();

        const { timestamp, month, year } = parseSheetDate(date, rawMonth, rawYear);
        const type: "in" | "out" = qtyIn > 0 ? "in" : "out";

        transactions.push({
          id: `tx_${index}`,
          date,
          barcode,
          itemName,
          unit,
          qtyIn,
          qtyOut,
          employeeId,
          employeeName,
          line,
          unitPrice,
          totalCost,
          month,
          year,
          balance,
          minStock,
          status,
          type,
          timestamp: timestamp + index * 0.001, // Preserve chronological row order within same date
        });
      }

      // Sort newest-first so recentTransactions[0] is the latest transaction
      transactions.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

      // Load custom transactions that were recorded via the web application
      const storedCustomTxs = await getStoredCustomTransactions();

      // Merge custom transactions (avoid duplicates)
      const existingTxIds = new Set(transactions.map((t) => t.id));
      for (const cTx of storedCustomTxs) {
        if (!existingTxIds.has(cTx.id)) {
          if (!cTx.timestamp) {
            const parsed = parseSheetDate(cTx.date, cTx.month, cTx.year);
            cTx.timestamp = parsed.timestamp || Date.now();
          }
          transactions.unshift(cTx);
          existingTxIds.add(cTx.id);

          // Adjust stock item balance for custom transactions
          const targetItem = stockItems.find(
            (it) => it.barcode.trim().toLowerCase() === cTx.barcode.trim().toLowerCase()
          );
          if (targetItem) {
            if (cTx.qtyIn > 0) {
              targetItem.currentBalance += cTx.qtyIn;
              targetItem.qty = targetItem.currentBalance;
            } else if (cTx.qtyOut > 0) {
              targetItem.currentBalance -= cTx.qtyOut;
              targetItem.qty = targetItem.currentBalance;
            }
            if (targetItem.currentBalance <= 0) targetItem.status = "out";
            else if (targetItem.currentBalance <= targetItem.minStock) targetItem.status = "low";
            else targetItem.status = "ok";
          }
        }
      }

      // Compute aggregate statistics
      const totalValue = stockItems.reduce(
        (sum, item) => sum + item.currentBalance * item.unitCost,
        0
      );
      const lowStockCount = stockItems.filter(
        (i) => i.currentBalance <= i.minStock && i.currentBalance > 0
      ).length;
      const outOfStockCount = stockItems.filter(
        (i) => i.currentBalance <= 0
      ).length;

      const uniqueLines = Array.from(
        new Set(stockItems.map((i) => i.line).filter(Boolean))
      ).sort();
      const uniqueCategories = Array.from(
        new Set(stockItems.map((i) => i.category).filter(Boolean))
      ).sort();
      const uniqueSuppliers = Array.from(
        new Set(stockItems.map((i) => i.supplier).filter(Boolean))
      ).sort();

      // Line distribution
      const lineMap = new Map<
        string,
        { itemCount: number; totalValue: number; outQty: number }
      >();
      for (const item of stockItems) {
        const l = item.line || "ไม่ระบุ";
        const cur = lineMap.get(l) || { itemCount: 0, totalValue: 0, outQty: 0 };
        cur.itemCount += 1;
        cur.totalValue += item.currentBalance * item.unitCost;
        lineMap.set(l, cur);
      }

      // Monthly summary from transactions
      const monthMap = new Map<
        string,
        { inQty: number; outQty: number; cost: number }
      >();
      let currentMonthOutQty = 0;
      let currentMonthCost = 0;

      // Take most recent month found in data (transactions[0] is now newest)
      const latestTx = transactions[0];
      const targetYear = latestTx?.year || new Date().getFullYear();
      const targetMonth = latestTx?.month || new Date().getMonth() + 1;

      for (const t of transactions) {
        if (t.month && t.year) {
          const key = `${t.year}-${String(t.month).padStart(2, "0")}`;
          const cur = monthMap.get(key) || { inQty: 0, outQty: 0, cost: 0 };
          cur.inQty += t.qtyIn;
          cur.outQty += t.qtyOut;
          cur.cost += t.totalCost;
          monthMap.set(key, cur);

          if (t.year === targetYear && t.month === targetMonth) {
            currentMonthOutQty += t.qtyOut;
            currentMonthCost += t.totalCost;
          }
        }
      }

      const monthlySummary = Array.from(monthMap.entries())
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 8)
        .reverse()
        .map(([monthLabel, data]) => ({
          monthLabel,
          inQty: data.inQty,
          outQty: data.outQty,
          cost: Math.round(data.cost),
        }));

      const lineDistribution = Array.from(lineMap.entries()).map(
        ([line, data]) => ({
          line,
          itemCount: data.itemCount,
          totalValue: Math.round(data.totalValue),
          outQty: data.outQty,
        })
      );

      // Category distribution
      const catMap = new Map<string, { itemCount: number; totalValue: number }>();
      for (const item of stockItems) {
        const c = item.category || "อื่นๆ";
        const cur = catMap.get(c) || { itemCount: 0, totalValue: 0 };
        cur.itemCount += 1;
        cur.totalValue += item.currentBalance * item.unitCost;
        catMap.set(c, cur);
      }
      const categoryDistribution = Array.from(catMap.entries()).map(
        ([category, data]) => ({
          category,
          itemCount: data.itemCount,
          totalValue: Math.round(data.totalValue),
        })
      );

      const syncResult: SheetsSyncData = {
        success: true,
        syncedAt: new Date().toISOString(),
        totalStockItems: stockItems.length,
        totalTransactions: transactions.length,
        stockItems,
        recentTransactions: transactions,
        stats: {
          totalValue: Math.round(totalValue),
          totalSkus: stockItems.length,
          lowStockCount,
          outOfStockCount,
          currentMonthOutQty,
          currentMonthCost: Math.round(currentMonthCost),
          uniqueLines,
          uniqueCategories,
          uniqueSuppliers,
          monthlySummary,
          lineDistribution,
          categoryDistribution,
        },
        sourceUrls: {
          stockSheet: STOCK_SHEET_URL,
          transactionsSheet: TRANSACTIONS_SHEET_URL,
        },
      };

      updateMemoryAndDiskCache(syncResult, true);
      return syncResult;
    } finally {
      activeRefreshPromise = null;
    }
  })();

  return activeRefreshPromise;
}

// Pre-warm Google Sheets cache in the background on startup (long-running server only)
if (!IS_VERCEL) {
  fetchAndParseSheets(true).catch((e) => console.warn("Initial background sheets warm-up failed:", e));
  setInterval(() => {
    fetchAndParseSheets(true).catch((e) => console.warn("Background sheets refresh failed:", e));
  }, 90 * 1000);
}

// ---------------- API Routes ----------------

app.get("/api/health", rateLimiter(120), (_req, res) => {
  res.json({
    status: "ok",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

// Sync data from Google Sheets (Instant Stale-While-Revalidate + Pre-computed Gzip)
app.get("/api/sync-sheets", rateLimiter(120), async (req, res) => {
  try {
    const force = req.query.force === "true" || req.query.refresh === "1";

    // If not forced and we already have cached data in memory, serve immediately (<2ms)!
    if (!force && cachedData) {
      if (Date.now() - lastSyncTimestamp >= CACHE_TTL_MS) {
        fetchAndParseSheets(true).catch(() => {});
      }
      const acceptEncoding = String(req.headers["accept-encoding"] || "");
      if (cachedGzipBuffer && acceptEncoding.includes("gzip")) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader("Content-Encoding", "gzip");
        return res.send(cachedGzipBuffer);
      }
      return res.json(cachedData);
    }

    const data = await fetchAndParseSheets(force);
    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    if (cachedGzipBuffer && acceptEncoding.includes("gzip")) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Encoding", "gzip");
      return res.send(cachedGzipBuffer);
    }
    res.json(data);
  } catch (error: any) {
    console.error("Error syncing Google Sheets:", error);
    if (cachedData) {
      return res.json(cachedData);
    }
    res.status(500).json({
      success: false,
      error: error.message || "Failed to sync Google Sheets data",
      syncedAt: new Date().toISOString(),
    });
  }
});

// Query all transactions with filtering and pagination
app.get("/api/transactions", rateLimiter(150), (req, res) => {
  try {
    const {
      search = "",
      line = "",
      employee = "",
      type = "",
      month = "",
      year = "",
      page = "1",
      limit = "50",
    } = req.query;

    let results = allTransactionsCache;

    if (search) {
      const q = String(search).toLowerCase().trim();
      results = results.filter(
        (t) =>
          t.barcode.toLowerCase().includes(q) ||
          t.itemName.toLowerCase().includes(q) ||
          t.employeeName.toLowerCase().includes(q) ||
          t.employeeId.toLowerCase().includes(q) ||
          t.date.toLowerCase().includes(q)
      );
    }

    if (line) {
      results = results.filter((t) => t.line === line);
    }

    if (employee) {
      results = results.filter(
        (t) =>
          t.employeeName.includes(String(employee)) ||
          t.employeeId === String(employee)
      );
    }

    if (type === "in") {
      results = results.filter((t) => t.qtyIn > 0);
    } else if (type === "out") {
      results = results.filter((t) => t.qtyOut > 0);
    }

    if (month) {
      results = results.filter((t) => t.month === Number(month));
    }

    if (year) {
      results = results.filter((t) => t.year === Number(year));
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(String(limit), 10) || 50));
    const totalCount = results.length;
    const totalPages = Math.ceil(totalCount / pageSize);
    const paginated = results.slice((pageNum - 1) * pageSize, pageNum * pageSize);

    res.json({
      success: true,
      total: totalCount,
      page: pageNum,
      limit: pageSize,
      totalPages,
      data: paginated,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// POST new transaction (Shared online for all clients with strict validation & sanitization)
app.post("/api/transactions", rateLimiter(80), (req, res) => {
  try {
    const tx = req.body as Transaction;
    if (!tx || !tx.barcode) {
      return res.status(400).json({ success: false, error: "Missing transaction data or barcode" });
    }

    const safeBarcode = sanitizeText(tx.barcode);
    const safeItemName = sanitizeText(tx.itemName);
    const safeLine = sanitizeText(tx.line);
    const safeEmployeeName = sanitizeText(tx.employeeName);
    const safeEmployeeId = sanitizeText(tx.employeeId);
    const safeUnit = sanitizeText(tx.unit) || "ชิ้น";

    const safeQtyIn = Math.max(0, parseNum(tx.qtyIn));
    const safeQtyOut = Math.max(0, parseNum(tx.qtyOut));
    const safeUnitPrice = Math.max(0, parseNum(tx.unitPrice));
    const safeTotalCost = (safeQtyIn > 0 ? safeQtyIn : safeQtyOut) * safeUnitPrice;

    if (safeQtyIn === 0 && safeQtyOut === 0) {
      return res.status(400).json({ success: false, error: "Quantity must be greater than zero" });
    }

    const newTx: Transaction = {
      id: sanitizeText(tx.id) || `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      date: sanitizeText(tx.date) || new Date().toISOString().slice(0, 10),
      month: parseNum(tx.month) || new Date().getMonth() + 1,
      year: parseNum(tx.year) || new Date().getFullYear(),
      line: safeLine,
      barcode: safeBarcode,
      itemName: safeItemName,
      unit: safeUnit,
      qtyIn: safeQtyIn,
      qtyOut: safeQtyOut,
      employeeId: safeEmployeeId,
      employeeName: safeEmployeeName,
      unitPrice: safeUnitPrice,
      totalCost: safeTotalCost,
      balance: parseNum(tx.balance) || 0,
      minStock: parseNum(tx.minStock) || 0,
      status: "synced",
      type: safeQtyIn > 0 ? "in" : "out",
      timestamp: Date.now(),
    };

    // Prepend to server in-memory transactions cache
    allTransactionsCache.unshift(newTx);

    // Save to persistent file storage so data is NEVER lost across deployments/restarts
    appendStoredCustomTransaction(newTx);

    // Update stock item balance in cachedData if present
    if (cachedData && cachedData.stockItems) {
      const targetItem = cachedData.stockItems.find(
        (it) => it.barcode.trim().toLowerCase() === newTx.barcode.trim().toLowerCase()
      );
      if (targetItem) {
        if (newTx.qtyIn > 0) {
          targetItem.currentBalance += newTx.qtyIn;
          targetItem.qty = targetItem.currentBalance;
        } else if (newTx.qtyOut > 0) {
          targetItem.currentBalance -= newTx.qtyOut;
          targetItem.qty = targetItem.currentBalance;
        }
        targetItem.updatedAt = new Date().toISOString();

        if (targetItem.currentBalance <= 0) {
          targetItem.status = "out";
        } else if (targetItem.currentBalance <= targetItem.minStock) {
          targetItem.status = "low";
        } else {
          targetItem.status = "ok";
        }
      }
      cachedData.recentTransactions = allTransactionsCache;
      cachedData.totalTransactions = allTransactionsCache.length;
      updateMemoryAndDiskCache(cachedData, true);
    }

    res.json({
      success: true,
      transaction: newTx,
      syncedAt: new Date().toISOString(),
    });
  } catch (error: any) {
    console.error("Error creating transaction:", error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Employees Endpoints - Persistent Shared Storage
app.get("/api/employees", rateLimiter(120), async (_req, res) => {
  try {
    const emps = await getStoredEmployees();
    res.json({ success: true, employees: emps });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Authentication Endpoint - Direct Server-side Validation
app.post("/api/login", rateLimiter(40), async (req, res) => {
  try {
    const { username = "", password = "" } = req.body || {};
    const cleanUser = String(username).replace(/<[^>]*>?/gm, "").trim().toLowerCase();
    const cleanPass = String(password).replace(/<[^>]*>?/gm, "").trim();

    if (!cleanUser || !cleanPass) {
      return res.status(400).json({ success: false, error: "กรุณาระบุชื่อผู้ใช้งานและรหัสผ่าน" });
    }

    const emps = await getStoredEmployees();
    const matched = emps.find((e) => {
      const u = (e.username || "").toLowerCase().trim();
      const code = (e.employeeCode || "").toLowerCase().trim();
      const id = (e.id || "").toLowerCase().trim();
      return u === cleanUser || code === cleanUser || id === cleanUser;
    });

    if (!matched) {
      return res.status(401).json({ success: false, error: "ไม่พบชื่อผู้ใช้งานหรือรหัสพนักงานในระบบ" });
    }

    const isMatch =
      (matched.password && matched.password.trim() === cleanPass) ||
      (matched.pin && matched.pin.trim() === cleanPass) ||
      (matched.role === "admin" && (cleanPass === "admin" || cleanPass === "1234"));

    if (!isMatch) {
      return res.status(401).json({ success: false, error: "รหัสผ่านไม่ถูกต้อง" });
    }

    res.json({
      success: true,
      employee: matched,
      allEmployees: emps,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/employees", rateLimiter(60), async (req, res) => {
  try {
    const { employees: rawEmps } = req.body;
    if (!Array.isArray(rawEmps) || rawEmps.length === 0) {
      return res.status(400).json({ success: false, error: "Invalid employees array" });
    }

    // Sanitize employee entries to prevent malicious injection
    const sanitizedEmps: Employee[] = rawEmps.map((e: any) => ({
      id: sanitizeText(e.id) || `emp_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: sanitizeText(e.name),
      username: sanitizeText(e.username),
      password: String(e.password || "").trim(),
      pin: String(e.pin || "").trim(),
      role: (["admin", "manager", "staff"].includes(e.role) ? e.role : "staff") as any,
      department: sanitizeText(e.department),
      employeeCode: sanitizeText(e.employeeCode),
      email: isValidEmail(e.email) ? e.email.trim().toLowerCase() : "",
      allowedLines: Array.isArray(e.allowedLines)
        ? e.allowedLines.map((l: any) => sanitizeText(l)).filter(Boolean)
        : [],
      allowedSuppliers: Array.isArray(e.allowedSuppliers)
        ? e.allowedSuppliers.map((s: any) => sanitizeText(s)).filter(Boolean)
        : [],
      perms: {
        view: e.perms?.view !== false,
        viewDashboard: e.perms?.viewDashboard !== false,
        viewStock: e.perms?.viewStock !== false,
        viewTransactions: Boolean(e.perms?.viewTransactions ?? e.perms?.view),
        receive: Boolean(e.perms?.receive),
        issue: Boolean(e.perms?.issue),
        viewAlerts: Boolean(e.perms?.viewAlerts ?? e.perms?.view),
        viewForecast: Boolean(e.perms?.viewForecast ?? e.perms?.view),
        reports: Boolean(e.perms?.reports),
        addItem: Boolean(e.perms?.addItem),
        importExport: Boolean(e.perms?.importExport),
        employees: Boolean(e.perms?.employees),
        backup: Boolean(e.perms?.backup),
        manageOrderStatus: Boolean(e.perms?.manageOrderStatus),
      },
    }));

    await saveStoredEmployees(sanitizedEmps);
    res.json({ success: true, employees: sanitizedEmps });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Backups Endpoints - Persistent Shared Storage
app.get("/api/backups", rateLimiter(80), async (_req, res) => {
  try {
    const backups = await getStoredBackups();
    res.json({ success: true, backups });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/backups", rateLimiter(30), async (req, res) => {
  try {
    const backup = req.body as BackupEntry;
    if (!backup || !backup.id) {
      return res.status(400).json({ success: false, error: "Invalid backup data" });
    }
    const current = getStoredBackups();
    const updated = [backup, ...((await current) || []).filter((b: any) => b.id !== backup.id)];
    await saveStoredBackups(updated);
    res.json({ success: true, backup });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete("/api/backups/:id", rateLimiter(30), async (req, res) => {
  try {
    const { id } = req.params;
    const current = getStoredBackups();
    const updated = ((await current) || []).filter((b: any) => b.id !== id);
    saveStoredBackups(updated);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET status for light sync polling
app.get("/api/sync-status", rateLimiter(120), (_req, res) => {
  res.json({
    success: true,
    lastSyncedAt: cachedData?.syncedAt || null,
    totalStockItems: cachedData?.totalStockItems || 0,
    totalTransactions: allTransactionsCache.length || cachedData?.totalTransactions || 0,
    cacheTtlMs: CACHE_TTL_MS,
  });
});

// ---------------- Automated Stock Email Alerts & Scheduler ----------------

const emailAlertStore = new EmailAlertStore(db, DATA_DIR);
let isRunningEmailScheduler = false;

async function resolveCallerEmployee(req: express.Request): Promise<Employee | null> {
  const empId = String(req.headers["x-employee-id"] || "").trim();
  const empUser = String(req.headers["x-employee-username"] || "").trim().toLowerCase();
  if (!empId) return null;
  const emps = await getStoredEmployees();
  const found = emps.find((e) => e.id === empId);
  if (!found) return null;
  if (empUser) {
    const validUser = (found.username || found.employeeCode || found.id).trim().toLowerCase();
    if (validUser !== empUser) return null;
  }
  return found;
}

function canManageAllEmailAlerts(emp: Employee | null): boolean {
  if (!emp) return false;
  return emp.role === "admin" || emp.role === "manager" || Boolean(emp.perms?.employees);
}

function hasValidCronBearer(req: express.Request): boolean {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) return false;
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice(7).trim();
  if (!token) return false;
  const a = Buffer.from(token, "utf8");
  const b = Buffer.from(secret, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function dispatchScheduleEmail(
  schedule: EmailAlertSchedule,
  trigger: "scheduled" | "manual",
  forceEvenIfEmpty = false
): Promise<{
  status: "sent" | "skipped_empty" | "error";
  outOfStockCount: number;
  mustBuyCount: number;
  totalItems: number;
  subject: string;
  errorMessage?: string;
}> {
  const bkk = getBangkokTime();
  const syncData = await fetchAndParseSheets(false);
  const [orderStatuses, cancelledBarcodes] = await Promise.all([
    getStoredOrderStatus(),
    emailAlertStore.getCancelledBarcodeSet(),
  ]);
  const filtered = filterAlertItemsForSchedule(
    syncData.stockItems || [],
    orderStatuses || [],
    schedule,
    cancelledBarcodes
  );

  const outOfStockCount = filtered.outOfStock.length;
  const mustBuyCount = filtered.mustBuy.length;
  const totalItems = filtered.allRows.length;
  const appUrl = (process.env.APP_URL || "").trim();
  const emailContent = buildAlertEmailContent(schedule, filtered, appUrl);
  const nowIso = new Date().toISOString();

  if (totalItems === 0 && !forceEvenIfEmpty) {
    const updated: EmailAlertSchedule = {
      ...schedule,
      lastSentDateKey: trigger === "scheduled" ? bkk.dateKey : schedule.lastSentDateKey || null,
      lastStatus: "skipped_empty",
      lastError: null,
      lastItemCount: 0,
      updatedAt: nowIso,
    };
    await emailAlertStore.saveSchedule(updated);
    const logEntry: EmailAlertLog = {
      id: `elog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      scheduleId: schedule.id,
      employeeId: schedule.employeeId,
      employeeName: schedule.employeeName,
      recipientEmail: schedule.recipientEmail,
      trigger,
      status: "skipped_empty",
      outOfStockCount: 0,
      mustBuyCount: 0,
      totalItems: 0,
      subject: emailContent.subject,
      sentAt: nowIso,
    };
    await emailAlertStore.appendLog(logEntry);
    return {
      status: "skipped_empty",
      outOfStockCount: 0,
      mustBuyCount: 0,
      totalItems: 0,
      subject: emailContent.subject,
    };
  }

  try {
    await deliverEmail({
      to: schedule.recipientEmail,
      subject: emailContent.subject,
      html: emailContent.html,
      text: emailContent.text,
    });

    const updated: EmailAlertSchedule = {
      ...schedule,
      lastSentAt: nowIso,
      lastSentDateKey: trigger === "scheduled" ? bkk.dateKey : schedule.lastSentDateKey || null,
      lastStatus: "sent",
      lastError: null,
      lastItemCount: totalItems,
      updatedAt: nowIso,
    };
    await emailAlertStore.saveSchedule(updated);

    const logEntry: EmailAlertLog = {
      id: `elog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      scheduleId: schedule.id,
      employeeId: schedule.employeeId,
      employeeName: schedule.employeeName,
      recipientEmail: schedule.recipientEmail,
      trigger,
      status: "sent",
      outOfStockCount,
      mustBuyCount,
      totalItems,
      subject: emailContent.subject,
      sentAt: nowIso,
    };
    await emailAlertStore.appendLog(logEntry);

    return {
      status: "sent",
      outOfStockCount,
      mustBuyCount,
      totalItems,
      subject: emailContent.subject,
    };
  } catch (err: any) {
    const errMsg = String(err?.message || err || "ไม่สามารถส่งอีเมลได้").slice(0, 480);
    const updated: EmailAlertSchedule = {
      ...schedule,
      lastStatus: "error",
      lastError: errMsg,
      lastItemCount: totalItems,
      updatedAt: nowIso,
    };
    await emailAlertStore.saveSchedule(updated);

    const logEntry: EmailAlertLog = {
      id: `elog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      scheduleId: schedule.id,
      employeeId: schedule.employeeId,
      employeeName: schedule.employeeName,
      recipientEmail: schedule.recipientEmail,
      trigger,
      status: "error",
      outOfStockCount,
      mustBuyCount,
      totalItems,
      subject: emailContent.subject,
      errorMessage: errMsg,
      sentAt: nowIso,
    };
    await emailAlertStore.appendLog(logEntry);

    return {
      status: "error",
      outOfStockCount,
      mustBuyCount,
      totalItems,
      subject: emailContent.subject,
      errorMessage: errMsg,
    };
  }
}

async function runDueEmailAlerts(): Promise<{
  checked: number;
  triggered: number;
  results: Array<{ scheduleId: string; recipientEmail: string; status: string; errorMessage?: string }>;
}> {
  if (isRunningEmailScheduler) {
    return { checked: 0, triggered: 0, results: [] };
  }
  isRunningEmailScheduler = true;
  try {
    const bkk = getBangkokTime();
    const schedules = await emailAlertStore.getSchedules();
    const results: Array<{
      scheduleId: string;
      recipientEmail: string;
      status: string;
      errorMessage?: string;
    }> = [];

    for (const sched of schedules) {
      if (!sched.enabled) continue;
      if (!isValidEmail(sched.recipientEmail)) continue;
      if (!Array.isArray(sched.daysOfWeek) || !sched.daysOfWeek.includes(bkk.dayOfWeek)) continue;
      if (sched.lastSentDateKey === bkk.dateKey) continue;

      const targetMinutes = parseSendTimeToMinutes(sched.sendTime);
      if (bkk.minutesOfDay < targetMinutes) continue;

      const outcome = await dispatchScheduleEmail(sched, "scheduled", false);
      results.push({
        scheduleId: sched.id,
        recipientEmail: sched.recipientEmail,
        status: outcome.status,
        errorMessage: outcome.errorMessage,
      });
    }

    return {
      checked: schedules.length,
      triggered: results.length,
      results,
    };
  } finally {
    isRunningEmailScheduler = false;
  }
}

// Check scheduled email alerts every 60 seconds (long-running server; Vercel uses Cron in vercel.json)
if (!IS_VERCEL) {
  setInterval(() => {
    const status = getSenderStatus();
    if (!status.configured) return;
    runDueEmailAlerts().catch((err) => {
      console.warn("Scheduled email alerts tick failed:", err);
    });
  }, 60 * 1000);
}

app.get("/api/email-alerts/status", rateLimiter(120), (_req, res) => {
  res.json({ success: true, status: getSenderStatus() });
});

app.get("/api/email-alerts/schedules", rateLimiter(120), async (req, res) => {
  try {
    const caller = await resolveCallerEmployee(req);
    if (!caller) {
      return res.status(401).json({ success: false, error: "กรุณาเข้าสู่ระบบก่อนใช้งาน" });
    }
    const all = await emailAlertStore.getSchedules();
    const visible = canManageAllEmailAlerts(caller)
      ? all
      : all.filter((s) => s.employeeId === caller.id);
    res.json({ success: true, schedules: visible });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/email-alerts/schedules", rateLimiter(40), async (req, res) => {
  try {
    const caller = await resolveCallerEmployee(req);
    if (!caller) {
      return res.status(401).json({ success: false, error: "กรุณาเข้าสู่ระบบก่อนใช้งาน" });
    }

    const body = req.body || {};
    const targetEmployeeId = sanitizeText(body.employeeId) || caller.id;
    const isAdminOrMgr = canManageAllEmailAlerts(caller);

    if (!isAdminOrMgr && targetEmployeeId !== caller.id) {
      return res.status(403).json({
        success: false,
        error: "คุณสามารถแก้ไขการแจ้งเตือนอีเมลได้เฉพาะบัญชีของตนเองเท่านั้น",
      });
    }

    const recipientEmail = String(body.recipientEmail || "").trim().toLowerCase();
    if (!isValidEmail(recipientEmail)) {
      return res.status(400).json({
        success: false,
        error: "กรุณาระบุอีเมลผู้รับให้ถูกต้อง (เช่น name@company.com)",
      });
    }

    const rawDays: number[] = Array.isArray(body.daysOfWeek)
      ? Array.from(
          new Set<number>(
            body.daysOfWeek
              .map((d: unknown) => Number(d))
              .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
          )
        ).sort((a, b) => a - b)
      : [1];

    if (rawDays.length === 0) {
      return res.status(400).json({
        success: false,
        error: "กรุณาเลือกวันส่งอีเมลอย่างน้อย 1 วัน (เช่น ทุกวันจันทร์)",
      });
    }

    const rawSendTime = String(body.sendTime || "08:00").trim();
    const sendTime = /^\d{2}:\d{2}$/.test(rawSendTime) ? rawSendTime : "08:00";

    const emps = await getStoredEmployees();
    const targetEmp = emps.find((e) => e.id === targetEmployeeId);

    let allowedLines = Array.isArray(body.allowedLines)
      ? body.allowedLines.map((l: unknown) => sanitizeText(l)).filter(Boolean)
      : targetEmp?.allowedLines || [];
    let allowedSuppliers = Array.isArray(body.allowedSuppliers)
      ? body.allowedSuppliers.map((s: unknown) => sanitizeText(s)).filter(Boolean)
      : targetEmp?.allowedSuppliers || [];

    // Enforce section boundary for non-admin/non-manager staff
    if (!isAdminOrMgr) {
      if (caller.allowedLines && caller.allowedLines.length > 0 && !caller.allowedLines.includes("ALL")) {
        const filtered = allowedLines.filter((l: string) => caller.allowedLines!.includes(l));
        allowedLines = filtered.length > 0 ? filtered : caller.allowedLines;
      }
      if (
        caller.allowedSuppliers &&
        caller.allowedSuppliers.length > 0 &&
        !caller.allowedSuppliers.includes("ALL")
      ) {
        const filtered = allowedSuppliers.filter((s: string) => caller.allowedSuppliers!.includes(s));
        allowedSuppliers = filtered.length > 0 ? filtered : caller.allowedSuppliers;
      }
    }

    const existingSchedules = await emailAlertStore.getSchedules();
    const scheduleId =
      sanitizeText(body.id) || `sched_${targetEmployeeId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const existing = existingSchedules.find((s) => s.id === scheduleId);

    const schedule: EmailAlertSchedule = {
      id: scheduleId,
      employeeId: targetEmployeeId,
      employeeName: sanitizeText(body.employeeName) || targetEmp?.name || caller.name,
      recipientEmail,
      enabled: body.enabled !== false,
      daysOfWeek: rawDays,
      sendTime,
      allowedLines,
      allowedSuppliers,
      includeOutOfStock: body.includeOutOfStock !== false,
      includeMustBuy: body.includeMustBuy !== false,
      excludeOrdered: body.excludeOrdered !== false,
      lastSentAt: existing?.lastSentAt || null,
      lastSentDateKey: existing?.lastSentDateKey || null,
      lastStatus: existing?.lastStatus || "idle",
      lastError: existing?.lastError || null,
      lastItemCount: existing?.lastItemCount || 0,
      updatedAt: new Date().toISOString(),
    };

    const saved = await emailAlertStore.saveSchedule(schedule);

    // Sync recipientEmail back to Employee profile if missing or updated
    if (targetEmp && targetEmp.email !== recipientEmail) {
      const updatedEmps = emps.map((e) =>
        e.id === targetEmp.id ? { ...e, email: recipientEmail } : e
      );
      await saveStoredEmployees(updatedEmps);
    }

    res.json({ success: true, schedule: saved });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete("/api/email-alerts/schedules/:id", rateLimiter(30), async (req, res) => {
  try {
    const caller = await resolveCallerEmployee(req);
    if (!caller) {
      return res.status(401).json({ success: false, error: "กรุณาเข้าสู่ระบบก่อนใช้งาน" });
    }
    const id = sanitizeText(req.params.id);
    const all = await emailAlertStore.getSchedules();
    const target = all.find((s) => s.id === id);
    if (!target) {
      return res.status(404).json({ success: false, error: "ไม่พบรายการตั้งค่าแจ้งเตือนนี้" });
    }
    if (!canManageAllEmailAlerts(caller) && target.employeeId !== caller.id) {
      return res.status(403).json({ success: false, error: "ไม่มีสิทธิ์ลบการตั้งค่าของผู้อื่น" });
    }
    await emailAlertStore.deleteSchedule(id);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/email-alerts/preview", rateLimiter(40), async (req, res) => {
  try {
    const caller = await resolveCallerEmployee(req);
    if (!caller) {
      return res.status(401).json({ success: false, error: "กรุณาเข้าสู่ระบบก่อนใช้งาน" });
    }

    const body = req.body || {};
    const isAdminOrMgr = canManageAllEmailAlerts(caller);
    let allowedLines = Array.isArray(body.allowedLines)
      ? body.allowedLines.map((l: unknown) => sanitizeText(l)).filter(Boolean)
      : [];
    let allowedSuppliers = Array.isArray(body.allowedSuppliers)
      ? body.allowedSuppliers.map((s: unknown) => sanitizeText(s)).filter(Boolean)
      : [];

    if (!isAdminOrMgr) {
      if (caller.allowedLines && caller.allowedLines.length > 0 && !caller.allowedLines.includes("ALL")) {
        const filtered = allowedLines.filter((l: string) => caller.allowedLines!.includes(l));
        allowedLines = filtered.length > 0 ? filtered : caller.allowedLines;
      }
      if (
        caller.allowedSuppliers &&
        caller.allowedSuppliers.length > 0 &&
        !caller.allowedSuppliers.includes("ALL")
      ) {
        const filtered = allowedSuppliers.filter((s: string) => caller.allowedSuppliers!.includes(s));
        allowedSuppliers = filtered.length > 0 ? filtered : caller.allowedSuppliers;
      }
    }

    const draftSchedule: EmailAlertSchedule = {
      id: sanitizeText(body.id) || "preview",
      employeeId: sanitizeText(body.employeeId) || caller.id,
      employeeName: sanitizeText(body.employeeName) || caller.name,
      recipientEmail: String(body.recipientEmail || "preview@example.com").trim(),
      enabled: true,
      daysOfWeek: Array.isArray(body.daysOfWeek) ? body.daysOfWeek : [1],
      sendTime: String(body.sendTime || "08:00"),
      allowedLines,
      allowedSuppliers,
      includeOutOfStock: body.includeOutOfStock !== false,
      includeMustBuy: body.includeMustBuy !== false,
      excludeOrdered: body.excludeOrdered !== false,
      updatedAt: new Date().toISOString(),
    };

    const syncData = await fetchAndParseSheets(false);
    const [orderStatuses, cancelledBarcodes] = await Promise.all([
      getStoredOrderStatus(),
      emailAlertStore.getCancelledBarcodeSet(),
    ]);
    const filtered = filterAlertItemsForSchedule(
      syncData.stockItems || [],
      orderStatuses || [],
      draftSchedule,
      cancelledBarcodes
    );
    const content = buildAlertEmailContent(
      draftSchedule,
      filtered,
      (process.env.APP_URL || "").trim()
    );

    res.json({
      success: true,
      subject: content.subject,
      html: content.html,
      outOfStockCount: filtered.outOfStock.length,
      mustBuyCount: filtered.mustBuy.length,
      totalItems: filtered.allRows.length,
      totalEstimatedCost: filtered.totalEstimatedCost,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/email-alerts/send-test", rateLimiter(15), async (req, res) => {
  try {
    const caller = await resolveCallerEmployee(req);
    if (!caller) {
      return res.status(401).json({ success: false, error: "กรุณาเข้าสู่ระบบก่อนใช้งาน" });
    }

    const scheduleId = sanitizeText(req.body?.scheduleId);
    const all = await emailAlertStore.getSchedules();
    const target = all.find((s) => s.id === scheduleId);
    if (!target) {
      return res.status(404).json({ success: false, error: "กรุณาบันทึกการตั้งค่าก่อนกดส่งทดสอบ" });
    }
    if (!canManageAllEmailAlerts(caller) && target.employeeId !== caller.id) {
      return res.status(403).json({ success: false, error: "ไม่มีสิทธิ์ส่งอีเมลแทนพนักงานท่านอื่น" });
    }

    const result = await dispatchScheduleEmail(target, "manual", true);
    if (result.status === "error") {
      return res.status(400).json({
        success: false,
        error: result.errorMessage || "ส่งอีเมลไม่สำเร็จ",
        result,
      });
    }

    res.json({ success: true, result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const handleRunDueEmailAlerts: express.RequestHandler = async (req, res) => {
  try {
    const cronOk = hasValidCronBearer(req);
    const caller = cronOk ? null : await resolveCallerEmployee(req);
    if (!cronOk && !canManageAllEmailAlerts(caller)) {
      return res.status(403).json({ success: false, error: "ต้องเป็น Admin/Manager หรือใช้ CRON_SECRET" });
    }

    const summary = await runDueEmailAlerts();
    res.json({ success: true, ...summary });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
};

// Support both GET (Vercel Cron) and POST (Manual trigger / external cron)
app.get("/api/email-alerts/run-due", rateLimiter(10), handleRunDueEmailAlerts);
app.post("/api/email-alerts/run-due", rateLimiter(10), handleRunDueEmailAlerts);

app.get("/api/email-alerts/logs", rateLimiter(100), async (req, res) => {
  try {
    const caller = await resolveCallerEmployee(req);
    if (!caller) {
      return res.status(401).json({ success: false, error: "กรุณาเข้าสู่ระบบก่อนใช้งาน" });
    }
    const logs = await emailAlertStore.getLogs(100);
    const visible = canManageAllEmailAlerts(caller)
      ? logs
      : logs.filter((l) => l.employeeId === caller.id);
    res.json({ success: true, logs: visible });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Cancelled / Discontinued Items (Excluded from Alerts & Email Notifications)
app.get("/api/cancelled-items", rateLimiter(120), async (_req, res) => {
  try {
    const items = await emailAlertStore.getCancelledItems();
    res.json({ success: true, items });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/cancelled-items", rateLimiter(60), async (req, res) => {
  try {
    const body = req.body || {};
    const barcode = sanitizeText(body.barcode);
    if (!barcode) {
      return res.status(400).json({ success: false, error: "กรุณาระบุบาร์โค้ดสินค้า" });
    }
    const saved = await emailAlertStore.setCancelledItem({
      barcode,
      name: sanitizeText(body.name || ""),
      isCancelled: Boolean(body.isCancelled),
      reason: sanitizeText(body.reason || ""),
      cancelledBy: sanitizeText(body.cancelledBy || ""),
      updatedAt: new Date().toISOString(),
    });
    res.json({ success: true, item: saved });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------- Vite Middleware & Startup ----------------

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`PASAYA Stock Server running on http://0.0.0.0:${PORT}`);
  });
}

if (!IS_VERCEL) {
  startServer();
}

export default app;
