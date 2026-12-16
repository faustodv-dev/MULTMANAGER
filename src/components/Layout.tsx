import { NavLink } from "react-router-dom";
import { useEffect, useState, type ReactNode } from "react";
import { MessageCircle, Receipt, Users, Building2, LogOut, FlaskConical, Banknote, ClipboardList, GraduationCap, Briefcase, BellRing, UserX, LayoutDashboard, Handshake, BellPlus, Megaphone, ClipboardCheck, TrendingUp, FileText, ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { supabase } from "@/lib/supabase";
import { CentralNovidades } from "@/components/CentralNovidades";
import { AgenteInterno } from "@/components/AgenteInterno";
import { cn } from "@/lib/utils";

const PAPEL: Record<string, string> = { master: "Master geral", admin: "Administrador", colaborador: "Colaborador" };

export default function Layout({ children }: { children: ReactNode }) {
  const { perfil, unidades, pode, sair } = useAuth();
  const [pendencias, setPendencias] = useState(0);

  useEffect(() => {
    const contar = async () => {
      const { count } = await supabase.from("pendencias").select("id", { count: "exact", head: true }).is("resolvido_em", null).eq("simulacao", false);
      setPendencias(count ?? 0);
    };
    contar();
    const canal = supabase
      .channel("layout-pendencias")
      .on("postgres_changes", { event: "*", schema: "public", table: "pendencias" }, contar)
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, []);

  const itens = [
    { to: "/", rotulo: "Início", icone: LayoutDashboard, ok: true },
    { to: "/bi", rotulo: "BI de Metas", icone: TrendingUp, ok: perfil?.papel === "master" || perfil?.papel === "admin" },
    { to: "/atendimento", rotulo: "Conversas", icone: MessageCircle, ok: pode("atendimento"), badge: pendencias },
    { to: "/financeiro", rotulo: "Tarefas Financeiras", icone: Receipt, ok: pode("financeiro") },
    { to: "/pedagogico", rotulo: "Tarefas Pedagógicas", icone: GraduationCap, ok: pode("pedagogico") },
    { to: "/notas", rotulo: "Notas", icone: ClipboardCheck, ok: pode("pedagogico") },
    { to: "/encaminhamento", rotulo: "Tarefas de Encaminhamento", icone: Briefcase, ok: pode("encaminhamento") },
    { to: "/agencia", rotulo: "Agência de Emprego", icone: Handshake, ok: pode("encaminhamento") },
    { to: "/comprovantes", rotulo: "Comprovantes", icone: Banknote, ok: pode("comprovantes") },
    { to: "/regua", rotulo: "Régua de cobrança", icone: BellRing, ok: pode("financeiro") },
    { to: "/faltantes", rotulo: "Régua de faltantes", icone: UserX, ok: pode("pedagogico") },
    { to: "/formandos", rotulo: "Régua de formando", icone: GraduationCap, ok: pode("pedagogico") },
    { to: "/avisos", rotulo: "Régua de avisos", icone: BellPlus, ok: pode("pedagogico") },
    { to: "/boletim", rotulo: "Boletim mensal", icone: FileText, ok: pode("pedagogico") },
    { to: "/disparos", rotulo: "Central de Disparos", icone: ShieldCheck, ok: perfil?.papel === "master" || perfil?.papel === "admin" },
    { to: "/pops", rotulo: "POPs", icone: ClipboardList, ok: perfil?.papel === "master" || perfil?.papel === "admin" },
    { to: "/simulador", rotulo: "Simulador", icone: FlaskConical, ok: perfil?.papel === "master" || perfil?.papel === "admin" },
    { to: "/boleto-teste", rotulo: "Boleto (teste)", icone: Banknote, ok: perfil?.papel === "master" },
    { to: "/usuarios", rotulo: "Usuários", icone: Users, ok: pode("configuracoes") },
    { to: "/unidades", rotulo: "Unidades", icone: Building2, ok: pode("configuracoes") },
    { to: "/novidades", rotulo: "Novidades", icone: Megaphone, ok: perfil?.papel === "master" },
  ].filter((i) => i.ok);

  const unidade = unidades.find((u) => u.id === perfil?.unit_id);

  return (
    <div className="flex h-screen flex-col md:flex-row">
      <aside className="flex shrink-0 flex-row items-center gap-1 overflow-x-auto bg-sidebar px-3 py-2 text-sidebar-foreground md:w-60 md:flex-col md:items-stretch md:gap-2 md:px-4 md:py-6">
        <div className="mr-3 md:mb-6 md:mr-0">
          <p className="font-display text-xl font-bold leading-none tracking-tight">MULT <span className="text-sidebar-primary">Profissões</span></p>
          <p className="mt-1 hidden text-[11px] text-sidebar-foreground/55 md:block">Cursos profissionalizantes</p>
        </div>
        {itens.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            end={i.to === "/"}
            className={({ isActive }) =>
              cn(
                "flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm transition-colors",
                isActive ? "bg-sidebar-primary text-sidebar-primary-foreground" : "hover:bg-sidebar-accent"
              )
            }
          >
            <i.icone className="h-4 w-4" />
            <span>{i.rotulo}</span>
            {!!i.badge && (
              <span className="ml-auto rounded-full bg-destructive px-2 text-xs font-semibold text-destructive-foreground">{i.badge}</span>
            )}
          </NavLink>
        ))}
        <div className="ml-auto md:ml-0 md:mt-auto">
          <div className="hidden border-t border-sidebar-border pt-4 text-xs md:block">
            <p className="truncate font-medium">{perfil?.nome || perfil?.email}</p>
            <p className="text-sidebar-foreground/60">{PAPEL[perfil?.papel ?? "colaborador"]}{unidade ? ` · ${unidade.name}` : ""}</p>
          </div>
          <button onClick={sair} className="mt-2 flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-sidebar-accent">
            <LogOut className="h-4 w-4" /> <span className="hidden md:inline">Sair</span>
          </button>
        </div>
      </aside>
      <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b bg-card/60 px-4 backdrop-blur">
          <p className="truncate text-sm font-medium text-muted-foreground">{unidade ? unidade.name : "MULT Profissões"}</p>
          <CentralNovidades />
        </header>
        <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
      </main>
      <AgenteInterno />
    </div>
  );
}
