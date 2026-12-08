import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { Download, RotateCcw, ShieldCheck } from "lucide-react";
import { doc, getDoc, collection, getDocs } from "firebase/firestore";
import { toast } from "sonner";
import { firestore } from "@/services/firebase";
import type { DB } from "@/lib/types";
import { PageHeader } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { useStore } from "@/lib/store";
import { dataProvider } from "@/services/config";

export const Route = createFileRoute("/backup")({
  head: () => ({
    meta: [
      { title: "Backup e Restauração — Rocket Gestão" },
      { name: "description", content: "Cópia de segurança e restauração de dados." },
      { property: "og:title", content: "Backup — Rocket Gestão" },
      { property: "og:description", content: "Cópia e restauração de dados." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: BackupPage,
});

function formatBackupLabel(id: string): string {
  const m = id.match(/^backup-(\d{4})-(\d{2})-(\d{2})(?:-(\d{2}))?$/);
  if (!m) return id;
  const [, yStr, mStr, dStr, hStr] = m;
  const year = parseInt(yStr!, 10);
  const month = parseInt(mStr!, 10) - 1;
  const day = parseInt(dStr!, 10);
  const hour = hStr !== undefined ? parseInt(hStr, 10) : null;

  const now = new Date();
  const isToday =
    now.getFullYear() === year &&
    now.getMonth() === month &&
    now.getDate() === day;

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday =
    yesterday.getFullYear() === year &&
    yesterday.getMonth() === month &&
    yesterday.getDate() === day;

  const meses = [
    "janeiro", "fevereiro", "março", "abril", "maio", "junho",
    "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"
  ];

  const padDay = String(day).padStart(2, "0");
  const padMonth = String(month + 1).padStart(2, "0");

  if (isToday) {
    return hour !== null
      ? `Backup das ${hour}h de hoje (${padDay}/${padMonth})`
      : `Backup de hoje (${padDay}/${padMonth})`;
  }

  if (isYesterday) {
    return hour !== null
      ? `Backup das ${hour}h de ontem (${padDay}/${padMonth})`
      : `Backup de ontem (${padDay}/${padMonth})`;
  }

  const mesNome = meses[month] ?? mStr;
  return hour !== null
    ? `Backup das ${hour}h do dia ${day} de ${mesNome} de ${year}`
    : `Backup do dia ${day} de ${mesNome} de ${year}`;
}

interface BackupDayGroup {
  dateKey: string;
  dateLabel: string;
  backups: { id: string; hourLabel: string }[];
}

function groupBackupsByDay(ids: string[]): BackupDayGroup[] {
  const groups: Record<string, BackupDayGroup> = {};
  const order: string[] = [];

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const meses = [
    "janeiro", "fevereiro", "março", "abril", "maio", "junho",
    "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"
  ];

  for (const id of ids) {
    const m = id.match(/^backup-(\d{4})-(\d{2})-(\d{2})(?:-(\d{2}))?$/);
    if (!m) {
      const key = "outros";
      if (!groups[key]) {
        groups[key] = { dateKey: key, dateLabel: "Outras cópias", backups: [] };
        order.push(key);
      }
      groups[key].backups.push({ id, hourLabel: id });
      continue;
    }

    const [, yStr, mStr, dStr, hStr] = m;
    const year = parseInt(yStr!, 10);
    const month = parseInt(mStr!, 10) - 1;
    const day = parseInt(dStr!, 10);
    const hour = hStr !== undefined ? parseInt(hStr, 10) : null;
    const dateKey = `${yStr}-${mStr}-${dStr}`;

    if (!groups[dateKey]) {
      const isToday =
        now.getFullYear() === year &&
        now.getMonth() === month &&
        now.getDate() === day;

      const yesterday = new Date(now);
      yesterday.setDate(yesterday.getDate() - 1);
      const isYesterday =
        yesterday.getFullYear() === year &&
        yesterday.getMonth() === month &&
        yesterday.getDate() === day;

      let dateLabel = `${day} de ${meses[month] ?? mStr} de ${year}`;
      if (isToday) dateLabel = `Hoje (${pad(day)}/${pad(month + 1)})`;
      else if (isYesterday) dateLabel = `Ontem (${pad(day)}/${pad(month + 1)})`;

      groups[dateKey] = { dateKey, dateLabel, backups: [] };
      order.push(dateKey);
    }

    const hourLabel = hour !== null ? `${pad(hour)}:00 (${hour}h)` : "Cópia consolidada do dia";
    groups[dateKey].backups.push({ id, hourLabel });
  }

  return order.map((k) => groups[k]!);
}

function BackupPage() {
  const { update } = useStore();
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [selectedDateKey, setSelectedDateKey] = useState<string>("");
  const [selectedBackupId, setSelectedBackupId] = useState<string>("");
  const [availableBackups, setAvailableBackups] = useState<string[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);

  const backupDays = groupBackupsByDay(availableBackups);
  const activeDay = backupDays.find((d) => d.dateKey === selectedDateKey) ?? backupDays[0];
  const currentHours = activeDay ? activeDay.backups : [];

  useEffect(() => {
    if (dataProvider !== "firebase") return;
    let active = true;
    setLoadingBackups(true);
    getDocs(collection(firestore, "rocket-gestao"))
      .then((snap) => {
        if (!active) return;
        const ids = snap.docs
          .map((d) => d.id)
          .filter((id) => id.startsWith("backup-"))
          .sort((a, b) => b.localeCompare(a));
        setAvailableBackups(ids);
        const parsed = groupBackupsByDay(ids);
        if (parsed.length > 0 && parsed[0]) {
          setSelectedDateKey(parsed[0].dateKey);
          if (parsed[0].backups[0]) {
            setSelectedBackupId(parsed[0].backups[0].id);
          }
        }
      })
      .catch((err) => {
        console.warn("Aviso ao buscar lista de backups:", err);
      })
      .finally(() => {
        if (active) setLoadingBackups(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const baixarBackup = async () => {
    setBackingUp(true);
    try {
      const snap = await getDoc(doc(firestore, "rocket-gestao/db-v1"));
      if (!snap.exists()) {
        toast.error("Não encontrei os dados no servidor.");
        return;
      }
      const data = snap.data() as DB;
      const resumo = data.companies
        .map((c) => {
          const n = (l: { companyId: string }[]) => l.filter((x) => x.companyId === c.id).length;
          return `${c.short}: ${n(data.payables)} contas, ${n(data.receivables)} receb., ${n(data.events)} eventos`;
        })
        .join(" · ");
      const kb = Math.round(JSON.stringify(data).length / 1024);
      const stamp = new Date().toLocaleString("sv-SE").slice(0, 16).replace(/[ :]/g, "-");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `rocket-backup-${stamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast.success(`Backup baixado (~${kb} KB). ${resumo}`, { duration: 15000 });
    } catch (e) {
      console.error("Erro no backup:", e);
      toast.error("Não foi possível gerar o backup. Tente de novo.");
    } finally {
      setBackingUp(false);
    }
  };

  const restaurarBackup = async () => {
    const id = selectedBackupId.trim();
    if (!id) {
      toast.error("Selecione um horário de backup para restaurar.");
      return;
    }
    const labelAmigavel = formatBackupLabel(id);
    const confirm = window.confirm(
      `ATENÇÃO: Deseja restaurar o "${labelAmigavel}"?\n\nIsso vai carregar os dados gravados nesse horário de volta para o sistema. Recomendamos baixar uma cópia de segurança antes.`
    );
    if (!confirm) return;

    setRestoring(true);
    try {
      const snap = await getDoc(doc(firestore, "rocket-gestao", id));
      if (!snap.exists()) {
        toast.error(`Backup "${id}" não foi encontrado no Banco.`);
        return;
      }
      const data = snap.data() as DB;
      if (!data.companies || !Array.isArray(data.payables)) {
        toast.error("O documento de backup selecionado não possui estrutura válida.");
        return;
      }

      update((d) => {
        d.companies = data.companies ?? d.companies;
        d.events = data.events ?? d.events;
        d.payables = data.payables ?? d.payables;
        d.receivables = data.receivables ?? d.receivables;
        d.settings = data.settings ?? d.settings;
      });

      const total = (data.payables?.length ?? 0) + (data.receivables?.length ?? 0) + (data.events?.length ?? 0);
      toast.success(`Backup "${id}" restaurado com sucesso! (${total} registros recuperados).`, { duration: 12000 });
    } catch (e) {
      console.error("Erro ao restaurar backup:", e);
      toast.error("Falha ao restaurar o backup do Banco.");
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader
        title="Backup e Restauração"
        subtitle="Cópias de segurança automáticas e recuperação de dados"
      />

      <section className="rounded-xl border bg-card p-4 space-y-4">
        <h2 className="font-semibold text-base flex items-center gap-2">
          <ShieldCheck className="size-5 text-primary" /> Cópias de segurança do sistema
        </h2>

        <div className="flex items-center justify-between gap-4 py-2 border-b">
          <div>
            <p className="text-sm font-medium">Baixar cópia no computador</p>
            <p className="text-xs text-muted-foreground">
              Gera um arquivo JSON com todas as contas, eventos e lançamentos.
            </p>
          </div>
          <Button variant="outline" disabled={backingUp} onClick={() => void baixarBackup()}>
            <Download className="size-4" /> {backingUp ? "Gerando..." : "Baixar backup"}
          </Button>
        </div>

        <div className="pt-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Restaurar cópia gravada</p>
              <p className="text-xs text-muted-foreground">
                Escolha o dia e o horário salvo para recuperar os dados daquele momento.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto items-stretch sm:items-center">
              {/* Seletor 1: Dia */}
              <select
                value={selectedDateKey}
                onChange={(e) => {
                  const k = e.target.value;
                  setSelectedDateKey(k);
                  const found = backupDays.find((d) => d.dateKey === k);
                  if (found && found.backups[0]) {
                    setSelectedBackupId(found.backups[0].id);
                  }
                }}
                disabled={loadingBackups || backupDays.length === 0}
                className="rounded-lg border bg-background px-3 py-2 text-xs font-medium outline-none focus:ring-2 focus:ring-primary/40 min-w-[160px] disabled:opacity-60"
              >
                {loadingBackups && <option value="">Carregando...</option>}
                {!loadingBackups && backupDays.length === 0 && (
                  <option value="">Nenhuma data encontrada</option>
                )}
                {backupDays.map((d) => (
                  <option key={d.dateKey} value={d.dateKey}>
                    {d.dateLabel}
                  </option>
                ))}
              </select>

              {/* Seletor 2: Horário */}
              <select
                value={selectedBackupId}
                onChange={(e) => setSelectedBackupId(e.target.value)}
                disabled={loadingBackups || currentHours.length === 0}
                className="rounded-lg border bg-background px-3 py-2 text-xs font-medium outline-none focus:ring-2 focus:ring-primary/40 min-w-[130px] disabled:opacity-60"
              >
                {currentHours.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.hourLabel}
                  </option>
                ))}
              </select>

              <Button
                variant="destructive"
                disabled={restoring || !selectedBackupId}
                onClick={() => void restaurarBackup()}
                className="gap-1.5 text-xs whitespace-nowrap"
              >
                <RotateCcw className={`size-3.5 ${restoring ? "animate-spin" : ""}`} />
                {restoring ? "Restaurando..." : "Restaurar backup"}
              </Button>
            </div>
          </div>
        </div>

        <p className="border-t pt-3 text-xs text-muted-foreground">
          O sistema grava automaticamente uma cópia por hora de uso direto no Banco de Dados.
        </p>
      </section>
    </div>
  );
}
