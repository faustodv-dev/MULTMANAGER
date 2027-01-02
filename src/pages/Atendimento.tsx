import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Bot, FileText, Send, UserRound, CheckCircle2, Paperclip, Link2, Plus } from "lucide-react";
import { api, supabase, urlArquivo, dataHora, telefoneBonito, type Conversa, type Mensagem } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const STATUS: Record<Conversa["status"], { rotulo: string; cor: string }> = {
  ia: { rotulo: "Assistente", cor: "bg-blue-100 text-blue-800" },
  aguardando_humano: { rotulo: "Aguardando secretaria", cor: "bg-red-100 text-red-800" },
  humano: { rotulo: "Com a secretaria", cor: "bg-amber-100 text-amber-800" },
  encerrada: { rotulo: "Encerrada", cor: "bg-muted text-muted-foreground" },
};

type Filtro = "todas" | "aguardando_humano" | "humano" | "ia";

// Termômetro do aluno (4d): selo de temperatura.
type Temp = { faixa: string; score: number; motivos: string[] };
const SELO: Record<string, { e: string; cls: string; r: string }> = {
  quente: { e: "🔥", cls: "text-orange-600", r: "Quente" },
  morno: { e: "🙂", cls: "text-amber-600", r: "Morno" },
  frio: { e: "🧊", cls: "text-sky-600", r: "Frio" },
};
function SeloTemp({ t }: { t?: Temp }) {
  if (!t || !SELO[t.faixa]) return null;
  const s = SELO[t.faixa];
  return <span className={cn("shrink-0 text-xs", s.cls)} title={`${s.r} (${t.score}/100)${t.motivos?.length ? " — " + t.motivos.join(", ") : ""}`}>{s.e}</span>;
}
const codAluConversa = (c: any): string | null => c?.contexto?.grupo?.alunos?.[0]?.cod_alu || null;
const ROTULO_DEP: Record<string, string> = { financeiro: "Tarefa financeira", pedagogico: "Tarefa pedagógica", encaminhamento: "Encaminhamento" };
const ehGrupo = (c: any) => String(c?.remote_jid || "").includes("@g.us");

export default function Atendimento() {
  const { perfil, unidades } = useAuth();
  const [unidade, setUnidade] = useState(perfil?.papel === "master" ? "rio_verde" : (perfil?.unit_id || "rio_verde"));
  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [filtro, setFiltro] = useState<Filtro>("todas");
  const [tipo, setTipo] = useState<"avulsas" | "grupos">("avulsas");
  const [busca, setBusca] = useState("");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [atual, setAtual] = useState<string | null>(null);
  const [temps, setTemps] = useState<Record<string, Temp>>({});

  const carregar = async () => {
    let q = supabase.from("conversas").select("*").eq("canal", "whatsapp").eq("unit_id", unidade);
    if (de) q = q.gte("ultimo_contato", `${de}T00:00:00-03:00`);
    if (ate) q = q.lte("ultimo_contato", `${ate}T23:59:59-03:00`);
    const { data } = await q.order("ultimo_contato", { ascending: false }).limit(300);
    const convs = (data as Conversa[]) ?? [];
    setConversas(convs);
    const codAlus = [...new Set(convs.map((c) => codAluConversa(c)).filter(Boolean))] as string[];
    if (codAlus.length) {
      const { data: ts } = await supabase.from("aluno_termometro").select("cod_alu,faixa,score,motivos").eq("unit_id", unidade).in("cod_alu", codAlus);
      const map: Record<string, Temp> = {};
      (ts || []).forEach((t: any) => { map[t.cod_alu] = { faixa: t.faixa, score: t.score, motivos: t.motivos || [] }; });
      setTemps(map);
    } else setTemps({});
  };

  useEffect(() => {
    carregar();
    // Egress: em vez de re-buscar TODAS as conversas a cada mudança (o antigo `carregar`
    // trazia até 300 linhas com o `contexto` pesado por evento), aplicamos só a linha que mudou.
    const canal = supabase
      .channel("atendimento-conversas")
      .on("postgres_changes", { event: "*", schema: "public", table: "conversas" }, (payload) => {
        if (payload.eventType === "DELETE") {
          const id = (payload.old as { id?: string } | undefined)?.id;
          if (id) setConversas((prev) => prev.filter((c) => c.id !== id));
          return;
        }
        const nova = payload.new as Conversa | undefined;
        if (!nova || (nova as any).unit_id !== unidade || (nova as any).canal !== "whatsapp") return;
        setConversas((prev) => {
          const i = prev.findIndex((c) => c.id === nova.id);
          if (i === -1) return (de || ate) ? prev : [nova, ...prev]; // com filtro de período, não injeta conversa nova
          const copia = [...prev];
          copia[i] = { ...copia[i], ...nova };
          return copia;
        });
      })
      .subscribe();
    return () => { supabase.removeChannel(canal); };
    /* eslint-disable-next-line */
  }, [unidade, de, ate]);

  const lista = useMemo(() => {
    const t = busca.trim().toLowerCase();
    return conversas
      .filter(
        (c) =>
          (tipo === "grupos" ? ehGrupo(c) : !ehGrupo(c)) &&
          (filtro === "todas" || c.status === filtro) &&
          (!t || [c.nome_contato, c.nome_responsavel, c.telefone].some((v) => String(v || "").toLowerCase().includes(t)))
      )
      // mantém a mais recente no topo após as atualizações incrementais do realtime
      .sort((a, b) => String((b as any).ultimo_contato || "").localeCompare(String((a as any).ultimo_contato || "")));
  }, [conversas, filtro, tipo, busca]);
  const totalGrupos = conversas.filter(ehGrupo).length;

  const conversa = conversas.find((c) => c.id === atual) ?? null;
  const aguardando = conversas.filter((c) => c.status === "aguardando_humano").length;

  // Conversa recém-iniciada: injeta na lista (independe de filtro) e abre.
  const aoCriarConversa = async (id: string) => {
    const { data } = await supabase.from("conversas").select("*").eq("id", id).maybeSingle();
    if (data) setConversas((prev) => (prev.some((c) => c.id === id) ? prev.map((c) => (c.id === id ? (data as Conversa) : c)) : [data as Conversa, ...prev]));
    setAtual(id);
  };

  return (
    <div className="flex h-full">
      <section className={cn("flex w-full flex-col border-r md:w-96", atual && "hidden md:flex")}>
        <div className="space-y-2 border-b p-3">
          {perfil?.papel === "master" && unidades.length > 1 && (
            <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={unidade} onChange={(e) => setUnidade(e.target.value)}>
              {unidades.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          )}
          <NovaConversa unidade={unidade} onCriada={aoCriarConversa} />
          <div className="flex gap-1 rounded-lg border bg-muted/40 p-1">
            <button onClick={() => setTipo("avulsas")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors", tipo === "avulsas" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>Conversas</button>
            <button onClick={() => setTipo("grupos")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors", tipo === "grupos" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}>Grupos{totalGrupos ? ` (${totalGrupos})` : ""}</button>
          </div>
          <Input placeholder="Buscar nome ou telefone" value={busca} onChange={(e) => setBusca(e.target.value)} />
          <div className="flex items-center gap-1">
            <Input type="date" className="h-9 flex-1 text-xs" value={de} max={ate || undefined} onChange={(e) => setDe(e.target.value)} title="Último contato — de" />
            <span className="text-xs text-muted-foreground">até</span>
            <Input type="date" className="h-9 flex-1 text-xs" value={ate} min={de || undefined} onChange={(e) => setAte(e.target.value)} title="Último contato — até" />
            {(de || ate) && <Button size="sm" variant="ghost" className="h-9 px-2" onClick={() => { setDe(""); setAte(""); }} title="Limpar período">×</Button>}
          </div>
          <div className="flex flex-wrap gap-1">
            {([
              ["todas", "Todas"],
              ["aguardando_humano", `Aguardando (${aguardando})`],
              ["humano", "Secretaria"],
              ["ia", "Assistente"],
            ] as [Filtro, string][]).map(([v, r]) => (
              <Button key={v} size="sm" variant={filtro === v ? "default" : "outline"} onClick={() => setFiltro(v)}>{r}</Button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {lista.map((c) => (
            <button
              key={c.id}
              onClick={() => setAtual(c.id)}
              className={cn("block w-full border-b px-4 py-3 text-left hover:bg-muted", atual === c.id && "bg-muted")}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate font-medium">{c.nome_responsavel || c.nome_contato || telefoneBonito(c.telefone)}</span>
                  <SeloTemp t={temps[codAluConversa(c) || ""]} />
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{dataHora(c.ultimo_contato)}</span>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-medium", STATUS[c.status].cor)}>{STATUS[c.status].rotulo}</span>
                <span className="truncate text-xs text-muted-foreground">{c.ultima_mensagem}</span>
                {c.nao_lidas > 0 && <span className="ml-auto rounded-full bg-primary px-1.5 text-[10px] text-primary-foreground">{c.nao_lidas}</span>}
              </div>
            </button>
          ))}
          {!lista.length && <p className="p-6 text-center text-sm text-muted-foreground">Nenhuma conversa.</p>}
        </div>
      </section>

      <section className={cn("flex-1", !atual && "hidden md:block")}>
        {conversa ? (
          <Chat key={conversa.id} conversa={conversa} meuId={perfil?.id ?? ""} voltar={() => setAtual(null)} />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">Selecione uma conversa</div>
        )}
      </section>
    </div>
  );
}

type Cand = { cod_alu: string; nome: string; ativo?: boolean; nome_responsavel?: string | null; cursos?: string[]; grupo?: any; whatsapp?: string | null; whatsapp_responsavel?: string | null };

// Templates aprovados (Meta) — espelha api/_lib/wa_templates.js (MAPA). Só usado quando a
// unidade está na Cloud API: conversa nova = fora da janela de 24h, então exige template.
const TEMPLATES_CLOUD: { categoria: string; label: string; params: string[] }[] = [
  { categoria: "lembrete_aula", label: "Lembrete de aula", params: ["aluno", "curso", "dia_semana", "horario", "turma"] },
  { categoria: "cob0", label: "Vencimento hoje", params: ["responsavel", "aluno", "vencimento"] },
  { categoria: "cob1", label: "Cobrança em atraso", params: ["responsavel", "aluno", "vencimento"] },
  { categoria: "falta1", label: "Aviso de falta", params: ["aluno", "curso"] },
  { categoria: "consec2", label: "Faltas consecutivas", params: ["aluno", "curso"] },
];

// Normaliza telefone BR para o formato WhatsApp (55 + DDD + número). null se inválido. Igual ao backend.
function normFone(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.length >= 10 && d.length <= 11) d = "55" + d;
  if (/^55\d{10,11}$/.test(d)) {
    const ddd = Number(d.slice(2, 4));
    if (ddd >= 11 && ddd <= 99) return d;
  }
  return null;
}

// Botão + diálogo para INICIAR uma conversa manual (por número digitado ou por aluno).
// Baileys: texto livre. Cloud (Meta): seletor de template (fora da janela de 24h).
function NovaConversa({ unidade, onCriada }: { unidade: string; onCriada: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [aba, setAba] = useState<"numero" | "aluno">("numero");
  const [fone, setFone] = useState("");
  const [nome, setNome] = useState("");
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [transporte, setTransporte] = useState("baileys");
  const [catTpl, setCatTpl] = useState(TEMPLATES_CLOUD[0].categoria);
  const [vars, setVars] = useState<Record<string, string>>({});
  const [modoBusca, setModoBusca] = useState<"codigo" | "resp">("codigo");
  const [codigo, setCodigo] = useState("");
  const [cpf, setCpf] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [cands, setCands] = useState<Cand[]>([]);

  const ehCloud = transporte === "cloud";
  const tplDef = TEMPLATES_CLOUD.find((t) => t.categoria === catTpl) || TEMPLATES_CLOUD[0];

  useEffect(() => {
    if (!open) return;
    setTransporte("baileys");
    supabase.from("units").select("transporte").eq("id", unidade).maybeSingle()
      .then(({ data }) => setTransporte((data as { transporte?: string } | null)?.transporte || "baileys"));
  }, [open, unidade]);

  const limpar = () => { setFone(""); setNome(""); setTexto(""); setCands([]); setCodigo(""); setCpf(""); setVars({}); setAba("numero"); };

  const buscar = async () => {
    setBuscando(true); setCands([]);
    try {
      const corpo: Record<string, string> = { acao: "vincular_buscar", unidade };
      if (modoBusca === "codigo") corpo.codigo = codigo.trim(); else corpo.cpf = cpf.trim();
      const r = await api<{ candidatos: Cand[] }>("crm", corpo);
      setCands(r.candidatos || []);
      if (!r.candidatos?.length) toast.info("Nada encontrado. Confira o código ou o CPF.");
    } catch (e: any) { toast.error(e.message); } finally { setBuscando(false); }
  };

  const usarAluno = (c: Cand) => {
    const tel = c.whatsapp_responsavel || c.whatsapp || "";
    if (!tel) { toast.error("Aluno sem telefone cadastrado. Digite o número na aba \u201cPor número\u201d."); return; }
    setFone(tel);
    setNome(c.nome_responsavel || c.nome || "");
    setVars((v) => ({ ...v, aluno: c.nome || "", responsavel: c.nome_responsavel || "", curso: (c.cursos && c.cursos[0]) || "" }));
    setAba("numero");
    toast.success(`Número de ${c.nome} carregado. Escreva a mensagem e inicie.`);
  };

  const iniciar = async () => {
    const f = normFone(fone);
    if (!f) { toast.error("Telefone inválido. Use DDD + número (ex.: 64 99999-9999)."); return; }
    if (!ehCloud && !texto.trim()) { toast.error("Escreva a mensagem."); return; }
    setEnviando(true);
    try {
      const corpo: Record<string, unknown> = { unidade, telefone: f };
      if (nome.trim()) corpo.nome = nome.trim();
      if (texto.trim()) corpo.texto = texto.trim();
      if (ehCloud) corpo.template = { categoria: catTpl, vars };
      const r = await api<{ conversa_id: string }>("enviar-mensagem", corpo);
      toast.success("Conversa iniciada.");
      setOpen(false); limpar();
      if (r.conversa_id) onCriada(r.conversa_id);
    } catch (e: any) {
      toast.error(e.message === "telefone_invalido" ? "Telefone inválido." : (e.message || "Falha ao iniciar conversa."));
    } finally { setEnviando(false); }
  };

  return (
    <>
      <Button size="sm" className="w-full" onClick={() => setOpen(true)}><Plus className="mr-1 h-4 w-4" />Nova conversa</Button>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) limpar(); }}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader><DialogTitle>Nova conversa</DialogTitle></DialogHeader>
          <div className="flex gap-1 rounded-lg border bg-muted/40 p-1">
            <button onClick={() => setAba("numero")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium", aba === "numero" ? "bg-background shadow-sm" : "text-muted-foreground")}>Por número</button>
            <button onClick={() => setAba("aluno")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium", aba === "aluno" ? "bg-background shadow-sm" : "text-muted-foreground")}>Por aluno</button>
          </div>

          {aba === "aluno" ? (
            <div className="space-y-2">
              <div className="flex gap-1 rounded-lg border bg-muted/40 p-1">
                <button onClick={() => setModoBusca("codigo")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium", modoBusca === "codigo" ? "bg-background shadow-sm" : "text-muted-foreground")}>Por código</button>
                <button onClick={() => setModoBusca("resp")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium", modoBusca === "resp" ? "bg-background shadow-sm" : "text-muted-foreground")}>Por CPF do responsável</button>
              </div>
              <div className="flex gap-2">
                {modoBusca === "codigo" ? (
                  <Input autoFocus placeholder="Código do aluno (ex.: 14005)" value={codigo} onChange={(e) => setCodigo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && buscar()} />
                ) : (
                  <Input autoFocus placeholder="CPF do responsável (só números)" value={cpf} onChange={(e) => setCpf(e.target.value)} onKeyDown={(e) => e.key === "Enter" && buscar()} />
                )}
                <Button onClick={buscar} disabled={buscando || (modoBusca === "codigo" ? !codigo.trim() : !cpf.trim())}>{buscando ? "Buscando…" : "Buscar"}</Button>
              </div>
              <div className="space-y-2">
                {cands.map((c) => {
                  const tel = c.whatsapp_responsavel || c.whatsapp || "";
                  return (
                    <div key={c.cod_alu} className="flex items-center justify-between gap-2 rounded-md border p-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{c.nome} <span className="font-normal text-muted-foreground">· cód. {c.cod_alu}</span></p>
                        <p className="truncate text-xs text-muted-foreground">
                          {c.nome_responsavel ? `resp.: ${c.nome_responsavel} · ` : ""}{tel ? telefoneBonito(tel) : "sem telefone cadastrado"}
                        </p>
                      </div>
                      <Button size="sm" onClick={() => usarAluno(c)} disabled={!tel}>Usar</Button>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div>
                <label className="text-xs font-medium text-muted-foreground">Telefone (com DDD)</label>
                <Input autoFocus placeholder="Ex.: 64 99999-9999" value={fone} onChange={(e) => setFone(e.target.value)} />
                {fone.trim() && !normFone(fone) && <p className="mt-1 text-xs text-destructive">Número incompleto — inclua DDD + número.</p>}
              </div>
              <div>
                <label className="text-xs font-medium text-muted-foreground">Nome do contato (opcional)</label>
                <Input placeholder="Ex.: Maria (mãe do João)" value={nome} onChange={(e) => setNome(e.target.value)} />
              </div>

              {ehCloud ? (
                <div className="space-y-2 rounded-md border border-sky-300 bg-sky-50 p-2 dark:border-sky-800 dark:bg-sky-950">
                  <p className="text-xs text-muted-foreground">Esta unidade usa a <b>Meta (Cloud API)</b>. Conversa nova exige um <b>template aprovado</b>.</p>
                  <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={catTpl} onChange={(e) => setCatTpl(e.target.value)}>
                    {TEMPLATES_CLOUD.map((t) => <option key={t.categoria} value={t.categoria}>{t.label}</option>)}
                  </select>
                  {tplDef.params.map((p) => (
                    <Input key={p} placeholder={p} value={vars[p] || ""} onChange={(e) => setVars((v) => ({ ...v, [p]: e.target.value }))} />
                  ))}
                </div>
              ) : (
                <Textarea rows={3} placeholder="Mensagem" value={texto} onChange={(e) => setTexto(e.target.value)} />
              )}

              <Button className="w-full" onClick={iniciar} disabled={enviando || !normFone(fone) || (!ehCloud && !texto.trim())}>
                <Send className="mr-1 h-4 w-4" />{enviando ? "Enviando…" : "Iniciar conversa"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

// Botão + diálogo para amarrar esta conversa a um aluno do MULT (quando o WhatsApp
// não bate com o telefone cadastrado). Vale para a conversa e os próximos contatos do número.
function VincularAluno({ conversa }: { conversa: Conversa }) {
  const [open, setOpen] = useState(false);
  const [modo, setModo] = useState<"codigo" | "resp">("codigo");
  const [codigo, setCodigo] = useState("");
  const [cpf, setCpf] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [cands, setCands] = useState<Cand[]>([]);
  const [salvando, setSalvando] = useState(false);
  const manual = !!conversa.contexto?.vinculo_manual;
  const alunoVinc = conversa.contexto?.grupo?.alunos?.[0];

  const buscar = async () => {
    setBuscando(true); setCands([]);
    try {
      const corpo: any = { acao: "vincular_buscar", unidade: conversa.unit_id };
      if (modo === "codigo") corpo.codigo = codigo.trim(); else corpo.cpf = cpf.trim();
      const r = await api<{ candidatos: Cand[] }>("crm", corpo);
      setCands(r.candidatos || []);
      if (!r.candidatos?.length) toast.info("Nada encontrado. Confira o código ou o CPF.");
    } catch (e: any) { toast.error(e.message); } finally { setBuscando(false); }
  };

  const vincular = async (c: Cand) => {
    setSalvando(true);
    try {
      await api("crm", { acao: "vincular_aluno", unidade: conversa.unit_id, conversa_id: conversa.id, cod_alu: c.cod_alu, grupo: c.grupo });
      toast.success(`Vinculado a ${c.nome} (cód. ${c.cod_alu}).`);
      setOpen(false); setCands([]); setCodigo(""); setCpf("");
    } catch (e: any) { toast.error(e.message); } finally { setSalvando(false); }
  };

  const desvincular = async () => {
    setSalvando(true);
    try {
      await api("crm", { acao: "desvincular_aluno", unidade: conversa.unit_id, conversa_id: conversa.id });
      toast.success("Vínculo removido.");
      setOpen(false);
    } catch (e: any) { toast.error(e.message); } finally { setSalvando(false); }
  };

  return (
    <>
      <Button size="sm" variant={manual ? "secondary" : "outline"} onClick={() => setOpen(true)} title="Vincular esta conversa a um aluno do MULT">
        <Link2 className="mr-1 h-4 w-4" />{manual ? "Aluno vinculado" : "Vincular aluno"}
      </Button>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setCands([]); }}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader><DialogTitle>Vincular aluno a esta conversa</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            Amarra este número ({telefoneBonito(conversa.telefone)}) a um aluno do MULT — útil quando o WhatsApp é diferente do telefone cadastrado. Vale para esta conversa e para os próximos contatos deste número.
          </p>
          {manual && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm dark:border-amber-800 dark:bg-amber-950">
              Já vinculado manualmente{alunoVinc ? ` a ${alunoVinc.nome} (cód. ${alunoVinc.cod_alu})` : ""}.
              <Button size="sm" variant="ghost" className="ml-1 h-7 text-destructive" onClick={desvincular} disabled={salvando}>Desvincular</Button>
            </div>
          )}
          <div className="flex gap-1 rounded-lg border bg-muted/40 p-1">
            <button onClick={() => setModo("codigo")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium", modo === "codigo" ? "bg-background shadow-sm" : "text-muted-foreground")}>Por código</button>
            <button onClick={() => setModo("resp")} className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium", modo === "resp" ? "bg-background shadow-sm" : "text-muted-foreground")}>Por CPF do responsável</button>
          </div>
          <div className="flex gap-2">
            {modo === "codigo" ? (
              <Input autoFocus placeholder="Código do aluno (ex.: 14005)" value={codigo} onChange={(e) => setCodigo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && buscar()} />
            ) : (
              <Input autoFocus placeholder="CPF do responsável (só números)" value={cpf} onChange={(e) => setCpf(e.target.value)} onKeyDown={(e) => e.key === "Enter" && buscar()} />
            )}
            <Button onClick={buscar} disabled={buscando || (modo === "codigo" ? !codigo.trim() : !cpf.trim())}>{buscando ? "Buscando…" : "Buscar"}</Button>
          </div>
          <div className="space-y-2">
            {cands.map((c) => (
              <div key={c.cod_alu} className="flex items-center justify-between gap-2 rounded-md border p-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{c.nome} <span className="font-normal text-muted-foreground">· cód. {c.cod_alu}</span></p>
                  <p className="truncate text-xs text-muted-foreground">
                    {c.cursos?.length ? c.cursos.join(", ") : "sem curso ativo"}{c.nome_responsavel ? ` · resp.: ${c.nome_responsavel}` : ""}{c.ativo === false ? " · inativo" : ""}
                  </p>
                </div>
                <Button size="sm" onClick={() => vincular(c)} disabled={salvando}>Vincular</Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Chat({ conversa, meuId, voltar }: { conversa: Conversa; meuId: string; voltar: () => void }) {
  const [msgs, setMsgs] = useState<Mensagem[]>([]);
  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const fim = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const carregar = async () => {
      const { data } = await supabase.from("mensagens").select("*").eq("conversa_id", conversa.id).order("criado_em").limit(500);
      setMsgs((data as Mensagem[]) ?? []);
    };
    carregar();
    if (conversa.nao_lidas) supabase.from("conversas").update({ nao_lidas: 0 }).eq("id", conversa.id).then(() => {});
    const canal = supabase
      .channel(`chat-${conversa.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "mensagens", filter: `conversa_id=eq.${conversa.id}` }, (p) =>
        setMsgs((m) => [...m, p.new as Mensagem])
      )
      .subscribe();
    return () => { supabase.removeChannel(canal); };
  }, [conversa.id]);

  useEffect(() => { fim.current?.scrollIntoView({ behavior: "smooth" }); }, [msgs.length]);

  const enviar = async () => {
    if (!texto.trim()) return;
    setEnviando(true);
    try {
      await api("enviar-mensagem", { conversa_id: conversa.id, texto });
      setTexto("");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setEnviando(false);
    }
  };

  const mudarStatus = async (status: Conversa["status"]) => {
    const patch: Partial<Conversa> = { status };
    if (status === "humano") patch.atribuido_a = meuId;
    if (status === "ia" || status === "encerrada") { patch.motivo_humano = null; patch.atribuido_a = null; }
    const { error } = await supabase.from("conversas").update(patch).eq("id", conversa.id);
    if (error) return toast.error(error.message);
    if (status !== "humano") {
      await supabase.from("pendencias").update({ resolvido_em: new Date().toISOString(), resolvido_por: meuId })
        .eq("conversa_id", conversa.id).eq("tipo", "atendimento").is("resolvido_em", null);
    }
    toast.success(status === "ia" ? "Conversa devolvida para a assistente" : status === "humano" ? "Você assumiu a conversa" : "Conversa encerrada");
  };

  // Ao encerrar: se o aluno tem tarefas (cards) abertas, oferece finalizá-las junto — sem pular de tela.
  const codAluEnc = conversa.contexto?.grupo?.alunos?.[0]?.cod_alu || null;
  const [encCards, setEncCards] = useState<any[] | null>(null);
  const [encSel, setEncSel] = useState<Set<string>>(new Set());
  const [encBusy, setEncBusy] = useState(false);

  const iniciarEncerrar = async () => {
    try {
      const r = await api<{ cards: any[] }>("crm", { acao: "cards_abertos", unidade: conversa.unit_id, conversa_id: conversa.id, cod_alu: codAluEnc });
      if (!r.cards?.length) { await mudarStatus("encerrada"); return; }
      setEncSel(new Set()); setEncCards(r.cards);
    } catch { await mudarStatus("encerrada"); }
  };

  const confirmarEncerrar = async (ids: string[]) => {
    setEncBusy(true);
    let falhas = 0;
    for (const id of ids) {
      const c = (encCards || []).find((x) => x.id === id);
      try { await api("crm", { acao: "card_mover", card_id: id, status: "resolvido", departamento: c?.departamento, unidade: conversa.unit_id }); }
      catch { falhas++; }
    }
    await mudarStatus("encerrada");
    if (falhas) toast.error(`${falhas} tarefa(s) sem permissão para finalizar.`);
    else if (ids.length) toast.success(`${ids.length} tarefa(s) finalizada(s).`);
    setEncBusy(false); setEncCards(null);
  };

  const abrir = async (path: string) => {
    const u = await urlArquivo(path);
    if (u) window.open(u, "_blank", "noopener"); else toast.error("Não foi possível abrir o arquivo.");
  };

  const alunos: { nome: string; cod_alu: string }[] = conversa.contexto?.grupo?.alunos ?? [];

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <Button variant="ghost" size="sm" className="md:hidden" onClick={voltar}>←</Button>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{conversa.nome_responsavel || conversa.nome_contato || "Contato"}</p>
          <p className="text-xs text-muted-foreground">
            {telefoneBonito(conversa.telefone)}
            {conversa.identidade_confirmada ? " · identidade confirmada" : " · não identificado"}
            {alunos.length ? ` · alunos: ${alunos.map((a) => `${a.nome} (${a.cod_alu})`).join(", ")}` : ""}
          </p>
          {conversa.motivo_humano && conversa.status !== "ia" && (
            <p className="mt-1 text-xs text-destructive">Motivo: {conversa.motivo_humano}</p>
          )}
        </div>
        <Badge className={cn("border-0", STATUS[conversa.status].cor)}>{STATUS[conversa.status].rotulo}</Badge>
        <VincularAluno conversa={conversa} />
        {conversa.status !== "humano" && <Button size="sm" variant="outline" onClick={() => mudarStatus("humano")}><UserRound className="mr-1 h-4 w-4" />Assumir</Button>}
        {conversa.status !== "ia" && <Button size="sm" variant="outline" onClick={() => mudarStatus("ia")}><Bot className="mr-1 h-4 w-4" />Devolver à assistente</Button>}
        {conversa.status !== "encerrada" && <Button size="sm" variant="outline" onClick={iniciarEncerrar}><CheckCircle2 className="mr-1 h-4 w-4" />Encerrar</Button>}
      </header>

      <Dialog open={!!encCards} onOpenChange={(o) => !o && !encBusy && setEncCards(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Encerrar conversa</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Este aluno tem {encCards?.length} tarefa(s) aberta(s). Marque as que você já resolveu para finalizar junto — ou só encerre a conversa e deixe as tarefas abertas.</p>
          <div className="max-h-64 space-y-1.5 overflow-y-auto">
            {(encCards || []).map((c) => (
              <label key={c.id} className="flex items-start gap-2 rounded-lg border p-2.5 text-sm">
                <input type="checkbox" className="mt-1" checked={encSel.has(c.id)} onChange={(e) => setEncSel((s) => { const n = new Set(s); e.target.checked ? n.add(c.id) : n.delete(c.id); return n; })} />
                <span><span className="font-medium">{c.titulo}</span> <span className="text-xs text-muted-foreground">· {ROTULO_DEP[c.departamento] || c.departamento}</span></span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => confirmarEncerrar([])} disabled={encBusy}>Só encerrar conversa</Button>
            <Button onClick={() => confirmarEncerrar([...encSel])} disabled={encBusy || !encSel.size}>Encerrar e finalizar ({encSel.size})</Button>
          </div>
        </DialogContent>
      </Dialog>

      <div className="flex-1 space-y-2 overflow-y-auto bg-muted/40 p-4">
        {msgs.map((m) => (
          <div key={m.id} className={cn("flex", m.direcao === "out" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[80%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm shadow-sm",
                m.direcao === "in" ? "bg-card" : m.autor === "ia" ? "bg-blue-50 dark:bg-blue-950" : "bg-amber-50 dark:bg-amber-950"
              )}
            >
              {m.midia_path && (
                <button onClick={() => abrir(m.midia_path!)} className="mb-1 flex items-center gap-1 text-primary underline">
                  {m.midia_tipo?.includes("pdf") ? <FileText className="h-4 w-4" /> : <Paperclip className="h-4 w-4" />}
                  {m.midia_nome || "arquivo"}
                </button>
              )}
              {m.texto}
              <div className="mt-1 text-right text-[10px] text-muted-foreground">
                {m.autor === "ia" ? "Assistente · " : m.autor === "humano" ? "Secretaria · " : ""}
                {dataHora(m.criado_em)}
                {m.status_envio?.startsWith("erro") && <span className="text-destructive"> · não enviada</span>}
              </div>
            </div>
          </div>
        ))}
        <div ref={fim} />
      </div>

      <footer className="flex gap-2 border-t p-3">
        <Textarea
          rows={2}
          placeholder="Responder como secretaria (a assistente pausa nesta conversa)"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); } }}
        />
        <Button onClick={enviar} disabled={enviando || !texto.trim()} className="self-end"><Send className="h-4 w-4" /></Button>
      </footer>
    </div>
  );
}
