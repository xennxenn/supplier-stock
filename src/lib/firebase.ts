import { initializeApp } from "firebase/app";
import {
  getFirestore,
  collection,
  doc,
  onSnapshot,
  setDoc,
  deleteDoc,
  getDocs,
  updateDoc,
  writeBatch,
  setLogLevel,
} from "firebase/firestore";

// Suppress internal Firestore BloomFilter fallback warnings from cluttering console/logs
if (typeof window !== "undefined") {
  const filterBloomFilter = (fn: (...args: any[]) => void) => {
    return (...args: any[]) => {
      if (
        args.some(
          (a) =>
            (typeof a === "string" && (a.includes("BloomFilter") || a.includes("bloom filter"))) ||
            (a && typeof a.message === "string" && (a.message.includes("BloomFilter") || a.message.includes("bloom filter")))
        )
      ) {
        return;
      }
      fn.apply(console, args);
    };
  };

  console.warn = filterBloomFilter(console.warn);
  console.error = filterBloomFilter(console.error);
}

try {
  setLogLevel("error");
} catch {
  // Ignore in environments where setLogLevel is not supported
}

const firebaseConfig = {
  projectId: "gen-lang-client-0654376496",
  appId: "1:959237168719:web:728bb043a779a43a8c943a",
  apiKey: "AIzaSyB7emkY7yQjWf7rWt_vblXe_VcHCHskNmc",
  authDomain: "gen-lang-client-0654376496.firebaseapp.com",
  storageBucket: "gen-lang-client-0654376496.firebasestorage.app",
  messagingSenderId: "959237168719"
};

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, "ai-studio-supplieraccessor-a00a7d4e-7cb1-4ba9-aa1f-4df7ed9106f0");

export const orderStatusCol = collection(db, "orderStatuses");
export const employeesCol = collection(db, "employees");
export const customTxCol = collection(db, "customTransactions");
export const purchaseOrdersCol = collection(db, "purchaseOrders");
export const appSettingsCol = collection(db, "appSettings");
export const emailAlertSchedulesCol = collection(db, "emailAlertSchedules");
export const emailAlertLogsCol = collection(db, "emailAlertLogs");
export const cancelledItemsCol = collection(db, "cancelledItems");

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: null,
      email: null,
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
}

export function getOrderStatusDocId(barcode: string): string {
  const clean = String(barcode || "").trim();
  if (!clean) return "unknown_barcode";
  return clean.replace(/\//g, "_SLASH_");
}

export { doc, onSnapshot, setDoc, deleteDoc, getDocs, updateDoc, writeBatch };


