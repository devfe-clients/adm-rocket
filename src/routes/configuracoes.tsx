import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { Plus, X, Download, RotateCcw } from "lucide-react";
import { doc, getDoc, collection, getDocs } from "firebase/firestore";
import { toast } from "sonner";
import { firestore } from "@/services/firebase";
import type { DB } from "@/lib/types";
import { NoAccess, PageHeader } from "@/components/AppShell";
import { Num, Sel, Txt } from "@/components/fields";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useStore } from "@/lib/store";
import { resetLocal } from "@/services/repository";
import { dataProvider } from "@/services/config";

export const Route = createFileRoute("/configuracoes")({
  head: () => ({ meta: [
    { title: "Configurações — Rocket Gestão" }, { name: "description", content: "Modo de bar, comissões, empresas e categorias." },
    { property: "og:title", content: "Configurações — Rocket Gestão" }, { property: "og:description", content: "Ajustes do sistema Rocket." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
  ] }),
  component: SettingsPage,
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

function SettingsPage() {
  const { db, update, isDirector } = useStore();
  const [cat, setCat] = useState("");
  const [co, setCo] = useState("");
  const [rc, setRc] = useState("");
  const [selCo, setSelCo] = useState<string>("geral");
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
    if (dataProvider !== "firebase" || !isDirector) return;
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
  }, [isDirector]);

  if (!isDirector) return <NoAccess />;

  const s = db.settings;

    const baixarBackup = async () => {
    setBackingUp(true);
    try {
      // Lê direto do servidor (não da tela), para refletir o que está salvo de verdade
      const snap = await getDoc(doc(firestore, "rocket-gestao/db-v1"));
      if (!snap.exists()) { toast.error("Não encontrei os dados no servidor."); return; }
      const data = snap.data() as DB;
      const resumo = data.companies.map((c) => {
        const n = (l: { companyId: string }[]) => l.filter((x) => x.companyId === c.id).length;
        return `${c.short}: ${n(data.payables)} contas, ${n(data.receivables)} receb., ${n(data.events)} eventos`;
      }).join(" · ");
      const kb = Math.round(JSON.stringify(data).length / 1024);
      const stamp = new Date().toLocaleString("sv-SE").slice(0, 16).replace(/[ :]/g, "-");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `rocket-backup-${stamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast.success(`Backup baixado (~${kb} KB de 1.024 KB). ${resumo}`, { duration: 15000 });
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

  const currentRevenueCats = selCo === "geral"
    ? (s.revenueCategories ?? [])
    : (s.companyRevenueCategories?.[selCo] ?? []);

  const currentExpenseCats = selCo === "geral"
    ? s.categories
    : (s.companyCategories?.[selCo] ?? []);
  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title="Configurações" />
            {dataProvider === "firebase" && (
        <Card title="Backup e restauração dos dados">
          <div className="space-y-4">
            <Row label="Baixar cópia de segurança" hint="Gera um arquivo com tudo o que está salvo no servidor. Guarde no Drive ou no e-mail, de preferência toda sexta e no fechamento do mês.">
              <Button variant="outline" disabled={backingUp} onClick={() => void baixarBackup()}>
                <Download /> {backingUp ? "Gerando..." : "Baixar backup"}
              </Button>
            </Row>

            <div className="border-t pt-4">
              <Row label="Restaurar cópia do Banco" hint="Escolha o dia e o horário que deseja restaurar. Os dados daquele momento voltam para o sistema.">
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
                      <option value="">Nenhuma data</option>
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
              </Row>
            </div>

            <p className="border-t pt-3 text-xs text-muted-foreground">O sistema também guarda sozinho uma cópia por hora de uso dentro do Banco de Dados.</p>
          </div>
        </Card>
      )}
      <Card title="Conferência de bar">
        <Row label="Contagem detalhada garrafa a garrafa" hint="Desligado = lançamento consolidado do custo do bar por evento.">
          <Switch checked={s.barMode === "detalhado"} onCheckedChange={(v) => update((d) => { d.settings.barMode = v ? "detalhado" : "consolidado"; })} />
        </Row>
      </Card>
      <Card title="Comissões de camarote">
        <Row label="Comissão percentual fixa por vendedor" hint="Desligado = valor negociado livremente em cada camarote.">
          <Switch checked={s.commissionMode === "percentual"} onCheckedChange={(v) => update((d) => { d.settings.commissionMode = v ? "percentual" : "livre"; })} />
        </Row>
        {s.commissionMode === "percentual" && <div className="mt-3 max-w-40"><span className="text-xs text-muted-foreground">Percentual (%)</span><Num value={s.commissionPct} onChange={(v) => update((d) => { d.settings.commissionPct = v; })} /></div>}
      </Card>
      <Card title="Empresas">
        <div className="space-y-2">{db.companies.map((c) => (
          <div key={c.id} className="grid grid-cols-[1fr_8rem] gap-2">
            <Txt value={c.name} onChange={(v) => update((d) => { d.companies.find((x) => x.id === c.id)!.name = v; })} />
            <Txt value={c.short} onChange={(v) => update((d) => { d.companies.find((x) => x.id === c.id)!.short = v; })} />
          </div>))}
          <div className="flex gap-2"><Txt value={co} onChange={setCo} /><Button disabled={!co.trim()} onClick={() => { update((d) => { d.companies.push({ id: co.toLowerCase().replace(/\W+/g, "-") + "-" + Date.now().toString(36), name: co, short: co }); d.users.filter((u) => u.role === "diretor").forEach((u) => u.companyIds.push(d.companies.at(-1)!.id)); }); setCo(""); }}><Plus /> Empresa</Button></div>
        </div>
      </Card>
      <Card title="Categorias financeiras (por empresa)">
        <div className="mb-4 space-y-1">
          <label className="text-xs text-muted-foreground font-medium">Configurar categorias para:</label>
          <Sel
            value={selCo}
            onChange={setSelCo}
            options={[
              { value: "geral", label: "Categorias Gerais (padrão)" },
              ...db.companies.map((c) => ({ value: c.id, label: c.name }))
            ]}
          />
          {selCo !== "geral" && (
            <p className="text-xs text-muted-foreground mt-1">
              Categorias exclusivas para esta empresa. Se deixar vazia, ela usará as categorias gerais.
            </p>
          )}
        </div>

        <div className="space-y-4 pt-2 border-t">
          <div>
            <h3 className="text-sm font-semibold mb-2">Tipos de receita</h3>
            <div className="flex flex-wrap gap-2 mb-3">
              {currentRevenueCats.map((c) => (
                <span key={c} className="inline-flex items-center gap-1 rounded-full bg-secondary px-3 py-1 text-sm">
                  {c}
                  <button
                    aria-label={`Remover ${c}`}
                    onClick={() => update((d) => {
                      if (selCo === "geral") {
                        d.settings.revenueCategories = (d.settings.revenueCategories ?? []).filter((x) => x !== c);
                      } else {
                        d.settings.companyRevenueCategories ??= {};
                        d.settings.companyRevenueCategories[selCo] = (d.settings.companyRevenueCategories[selCo] ?? []).filter((x) => x !== c);
                      }
                    })}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {currentRevenueCats.length === 0 && (
                <span className="text-xs text-muted-foreground italic">Nenhuma exclusiva (usando gerais)</span>
              )}
            </div>
            <div className="flex gap-2">
              <Txt value={rc} onChange={setRc} />
              <Button
                disabled={!rc.trim()}
                onClick={() => {
                  update((d) => {
                    if (selCo === "geral") {
                      (d.settings.revenueCategories ??= []).push(rc.trim());
                    } else {
                      d.settings.companyRevenueCategories ??= {};
                      (d.settings.companyRevenueCategories[selCo] ??= []).push(rc.trim());
                    }
                  });
                  setRc("");
                }}
              >
                <Plus /> Receita
              </Button>
            </div>
          </div>

          <div className="pt-3 border-t">
            <h3 className="text-sm font-semibold mb-2">Categorias de despesa</h3>
            <div className="flex flex-wrap gap-2 mb-3">
              {currentExpenseCats.map((c) => (
                <span key={c} className="inline-flex items-center gap-1 rounded-full bg-secondary px-3 py-1 text-sm">
                  {c}
                  <button
                    aria-label={`Remover ${c}`}
                    onClick={() => update((d) => {
                      if (selCo === "geral") {
                        d.settings.categories = d.settings.categories.filter((x) => x !== c);
                      } else {
                        d.settings.companyCategories ??= {};
                        d.settings.companyCategories[selCo] = (d.settings.companyCategories[selCo] ?? []).filter((x) => x !== c);
                      }
                    })}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {currentExpenseCats.length === 0 && (
                <span className="text-xs text-muted-foreground italic">Nenhuma exclusiva (usando gerais)</span>
              )}
            </div>
            <div className="flex gap-2">
              <Txt value={cat} onChange={setCat} />
              <Button
                disabled={!cat.trim()}
                onClick={() => {
                  update((d) => {
                    if (selCo === "geral") {
                      d.settings.categories.push(cat.trim());
                    } else {
                      d.settings.companyCategories ??= {};
                      (d.settings.companyCategories[selCo] ??= []).push(cat.trim());
                    }
                  });
                  setCat("");
                }}
              >
                <Plus /> Categoria
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => <section className="rounded-xl border bg-card p-4"><h2 className="font-semibold mb-3">{title}</h2>{children}</section>;
const Row = ({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) => <div className="flex items-center justify-between gap-4"><div><p className="text-sm font-medium">{label}</p><p className="text-xs text-muted-foreground">{hint}</p></div>{children}</div>;
