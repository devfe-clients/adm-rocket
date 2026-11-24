import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { DB } from "./types";
import { getRepository } from "@/services/repository";
import { hydrateFirebase } from "@/services/firebaseRepository";
import { dataProvider } from "@/services/config";
import { seed, migrate } from "@/services/seed";
import { AuthContext } from "@/services/auth";
import { toast } from "sonner";

type Ctx = {
  db: DB;
  update: (fn: (db: DB) => void) => void;
  refresh: () => void;
  ready: boolean;
};
const StoreCtx = createContext<Ctx | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<DB>(seed);
  const [ready, setReady] = useState(false);

  const pendingMutationsRef = useRef<((db: DB) => void)[]>([]);
  const isFlushingRef = useRef(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

    try {
      if (repo.update) {
        await repo.update(compositeMutation);
      } else {
        const next = structuredClone(repo.load());
        compositeMutation(next);
        repo.save(next);
      }
    } catch (err) {
      console.error("Erro ao sincronizar com Firebase:", err);
      // Mantém as mutações na fila para tentar novamente em vez de perder o que foi digitado
      pendingMutationsRef.current = [...batch, ...pendingMutationsRef.current];
    } finally {
      isFlushingRef.current = false;
      if (pendingMutationsRef.current.length > 0) {
        timeoutRef.current = setTimeout(() => void flush(), 300);
      }
    }
  };

  useEffect(() => {
    const repo = getRepository();

    let unsub: (() => void) | undefined;
    if (repo.subscribe) {
      unsub = repo.subscribe((remoteDb) => {
        // Se houver digitação ou envio em andamento, não deixa o Firebase sobrescrever a tela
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
          setDb(migrate(repo.load()));
          setReady(true);
        });
    } else {
      setDb(migrate(repo.load()));
      setReady(true);
    }

    const handleBeforeUnload = () => {
      void flush();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      if (unsub) unsub();
      window.removeEventListener("beforeunload", handleBeforeUnload);
      void flush();
    };
  }, []);

  const update = (fn: (db: DB) => void) => {
    // 1. Atualização visual instantânea
    setDb((prev) => {
      const optimistic = structuredClone(prev);
      fn(optimistic);
      return optimistic;
    });

    // 2. Acumula a ação na fila (não descarta nada do que foi selecionado ou digitado)
    pendingMutationsRef.current.push(fn);

    // 3. Salva em 800ms ou imediatamente ao sair da tela/trocar de aba
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => {
      void flush();
    }, 800);
  };

  const refresh = () => setDb(migrate(getRepository().load()));

  return <StoreCtx.Provider value={{ db, update, refresh, ready }}>{children}</StoreCtx.Provider>;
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
