import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { DB } from "./types";
import { getRepository } from "@/services/repository";
import { hydrateFirebase } from "@/services/firebaseRepository";
import { dataProvider } from "@/services/config";
import { seed, migrate } from "@/services/seed";
import { AuthContext } from "@/services/auth";
import { toast } from "sonner";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

type Ctx = {
  db: DB;
  update: (fn: (db: DB) => void) => void;
  refresh: () => void;
  ready: boolean;
  saveStatus: SaveStatus;
  lastSavedAt: Date | null;
  saveNow: () => Promise<void>;
};
const StoreCtx = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<DB>(seed);
  const [ready, setReady] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);

  const pendingMutationsRef = useRef<((db: DB) => void)[]>([]);
  const isFlushingRef = useRef(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failuresRef = useRef(0);

  const flush = async () => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (isFlushingRef.current) {
      timeoutRef.current = setTimeout(() => void flush(), 300);
      return;
    }
    if (pendingMutationsRef.current.length === 0) return;

    // Retira o lote acumulado de mutações da fila
    const batch = [...pendingMutationsRef.current];
    pendingMutationsRef.current = [];
    isFlushingRef.current = true;

    const repo = getRepository();
    const compositeMutation = (draft: DB) => {
      for (const m of batch) {
        try {
          m(draft);
        } catch (e) {
          console.error("Erro ao aplicar mutação:", e);
        }
      }
    };

    setSaveStatus("saving");
    try {
      if (repo.update) {
        await repo.update(compositeMutation);
      } else {
        const next = structuredClone(repo.load());
        compositeMutation(next);
        repo.save(next);
      }
      failuresRef.current = 0;
      setLastSavedAt(new Date());
      setSaveStatus("saved");
      toast.dismiss("sync-error");
    } catch (err) {
      const code = (err as { code?: string })?.code ?? "";
      console.error("Erro ao sincronizar com Firebase:", code, err);
      setSaveStatus("error");
      if (code === "permission-denied" || code === "invalid-argument") {
        failuresRef.current = 0;
        setDb(migrate(repo.load()));
        toast.error(`Alteração recusada pelo servidor (${code}). A tela voltou ao que está salvo.`, { id: "sync-error", duration: 15000 });
      } else {
        failuresRef.current += 1;
        pendingMutationsRef.current = [...batch, ...pendingMutationsRef.current];
        toast.error(`Não foi possível salvar no servidor (${code || "erro de rede"}). Não feche a página, vamos tentar de novo.`, { id: "sync-error" });
      }
    } finally {
      isFlushingRef.current = false;
      if (pendingMutationsRef.current.length > 0) {
        const wait = failuresRef.current === 0 ? 300 : Math.min(30000, 2000 * 2 ** Math.min(failuresRef.current, 4));
        timeoutRef.current = setTimeout(() => void flush(), wait);
      }
    }
  };

  useEffect(() => {
    const repo = getRepository();

    let unsub: (() => void) | undefined;
    if (repo.subscribe) {
      unsub = repo.subscribe((remoteDb) => {
        if (pendingMutationsRef.current.length > 0 || isFlushingRef.current) {
          return;
        }
        setDb(migrate(remoteDb));
      });
    }

    if (dataProvider === "firebase") {
      hydrateFirebase()
        .then(() => {
          setDb(migrate(repo.load()));
          setReady(true);
        })
        .catch((e) => {
          console.error("Falha ao hidratar Firebase:", e);
          toast.error("Não foi possível carregar os dados. Recarregue a página; nada foi apagado.");
        });
    } else {
      setDb(migrate(repo.load()));
      setReady(true);
    }

    //trava do navegador: se fechar a aba enquanto há envio pendente, bloqueia a saída
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pendingMutationsRef.current.length > 0 || isFlushingRef.current) {
        void flush();
        e.preventDefault();
        e.returnValue = "";
        return "";
      }
      return undefined;
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      if (unsub) unsub();
      window.removeEventListener("beforeunload", handleBeforeUnload);
      void flush();
    };
  }, []);

  const update = (fn: (db: DB) => void) => {
    if (!ready) { toast.error("Dados ainda não carregados. Nada foi salvo."); return; }
    setSaveStatus("saving");
    setDb((prev) => {
      const optimistic = structuredClone(prev);
      fn(optimistic);
      return optimistic;
    });

    pendingMutationsRef.current.push(fn);

    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      void flush();
    }, 800);
  };

  const saveNow = async () => {
    await flush();
  };

  const refresh = () => setDb(migrate(getRepository().load()));

  return (
    <StoreCtx.Provider value={{ db, update, refresh, ready, saveStatus, lastSavedAt, saveNow }}>
      {children}
    </StoreCtx.Provider>
  );
}

export function useStore() {
  const c = useContext(StoreCtx);
  if (!c) throw new Error("StoreProvider ausente");
  const auth = useContext(AuthContext);
  const user = dataProvider === "firebase"
    ? c.db.users.find((u) => u.email.toLowerCase() === auth?.user?.email.toLowerCase()) ?? auth?.user ?? undefined
    : c.db.users.find((u) => u.id === c.db.currentUserId) ?? c.db.users[0];
  const isDirector = user?.role === "diretor";
  const visibleCompanies = c.db.companies.filter((co) => isDirector || user?.companyIds.includes(co.id));
  return { ...c, user, isDirector, visibleCompanies };
}
