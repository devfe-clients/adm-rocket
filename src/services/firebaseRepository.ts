import {
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  runTransaction,
  type Unsubscribe,
} from "firebase/firestore";
import type { DB } from "@/lib/types";
import { firestore } from "./firebase";
import { seed, migrate } from "./seed";
import type { Repository } from "./repository";

const DOC_PATH = "rocket-gestao/db-v1";

let cache: DB | null = null;
let unsub: Unsubscribe | null = null;
const subscribers = new Set<(db: DB) => void>();

let lastBackupKey = "";

export async function saveSafetyBackup(db: DB): Promise<void> {
  try {
    const now = new Date();
    // 1 cópia por hora (horário local), ex.: 2026-12-01-14. Nunca sobrescreve.
    const key = now.toLocaleString("sv-SE").slice(0, 13).replace(/[ :]/g, "-");
    if (key === lastBackupKey) return;
    const backupRef = doc(firestore, "rocket-gestao", `backup-${key}`);
    if (!(await getDoc(backupRef)).exists()) {
      await setDoc(backupRef, { ...db, _backupDate: key, _lastBackupAt: now.toISOString() });
    }
    lastBackupKey = key;
  } catch (err) {
    console.warn("Aviso silencioso: falha ao gravar backup diário no Firebase:", err);
  }
}

async function hydrate(): Promise<void> {
  const ref = doc(firestore, DOC_PATH);
  const snap = await getDoc(ref);
   if (snap.exists()) {
    cache = migrate(snap.data() as DB);
    if (cache.payables.length + cache.receivables.length + cache.events.length > 0) {
      void saveSafetyBackup(structuredClone(cache));
    }
  } else {
    cache = seed();
    await setDoc(ref, cache);
  }

  if (unsub) unsub();
  unsub = onSnapshot(ref, (s) => {
    if (s.exists()) {
      cache = migrate(s.data() as DB);
      subscribers.forEach((cb) => {
        try {
          cb(cache!);
        } catch (err) {
          console.error("Erro ao notificar subscriber do Firestore:", err);
        }
      });
    }
  });
}

export const hydrateFirebase = (): Promise<void> => hydrate();

export function cacheUsers(users: DB["users"]): void {
  if (cache) cache = { ...cache, users };
}

export const firebaseRepository: Repository = {
  load(): DB {
    return cache ?? seed();
  },
  save(): void {
    throw new Error("save() desativado: use update() (transação). Gravar o documento inteiro pode apagar dados.");
  },
  async update(mutator: (draft: DB) => void): Promise<DB> {
    const ref = doc(firestore, DOC_PATH);

    const { next: updated, before } = await runTransaction(firestore, async (transaction) => {
      const snap = await transaction.get(ref);
      const serverData = snap.exists() ? migrate(snap.data() as DB) : (cache ?? seed());
      const before = structuredClone(serverData);
      const next = structuredClone(serverData);
      mutator(next);
      transaction.set(ref, next);
      return { next, before };
    });

    cache = updated;

    // Guarda o estado de ANTES desta gravação (no máximo 1 cópia por hora).
    if (before.payables.length + before.receivables.length + before.events.length > 0) {
      void saveSafetyBackup(before);
    }

    subscribers.forEach((cb) => {
      try {
        cb(updated);
      } catch (err) {
        console.error("Erro ao notificar subscriber após transaction:", err);
      }
    });

    return updated;
  },
  subscribe(cb: (db: DB) => void): () => void {
    subscribers.add(cb);
    if (cache) cb(cache);
    return () => {
      subscribers.delete(cb);
    };
  },
};
