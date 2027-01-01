import { useState, useRef, useEffect } from "react";
import { Sparkles, Send, X, Loader2, RefreshCw, FileCheck2, Beaker } from "lucide-react";
import { api } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

// Manter em sincronia com AGENTE_NOME no backend (api/_lib/agente_interno.js).
const NOME = "Mia";

type Msg = { papel: "usuario" | "assistente"; texto: string };

export function AgenteInterno() {
  const { perfil, pode } = useAuth();
  const [aberto, setAberto] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [reindex, setReindex] = useState<string | null>(null);
  const [tpl, setTpl] = useState<string | null>(null);
  const [testeAberto, setTesteAberto] = useState(false);
  const [testeTel, setTesteTel] = useState("");
  const [testeCat, setTesteCat] = useState("cob1");
  const [teste, setTeste] = useState<string | null>(null);
  const [testeLoad, setTesteLoad] = useState(false);
  const fimRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fimRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, carregando, aberto]);

  // Mesma permissão do backend (lança ocorrência pedagógica).
  if (!pode("pedagogico")) return null;

  const saudacao: Msg = {
    papel: "assistente",
    texto: `Oi! Sou a ${NOME} (Mult IA). Posso lançar informativo nas ocorrências (por código ou CPF — sempre confirmo antes de gravar) e responder dúvidas dos manuais internos. Como posso ajudar?`,
  };

  async function reindexar() {
    setReindex("Sincronizando manuais…");
    try {
      const r = await api<{ inseridos: number; processados: number; pendentes: number }>("crm", { acao: "kb_reindexar" });
      const partes: string[] = [];
      if (r.inseridos) partes.push(`+${r.inseridos} trecho(s) novo(s)`);
      partes.push(`${r.processados} embedding(s)`);
      partes.push(r.pendentes ? `${r.pendentes} pendente(s) — clique de novo` : "base pronta ✓");
      setReindex(partes.join(" · "));
    } catch (e: any) {
      setReindex(`Erro: ${e?.message || "falha"}`);
    }
  }

  async function criarTemplates() {
    setTpl("Criando templates na Meta…");
    try {
      const r = await api<{ total: number; criados: number; existentes: number; erros: { nome: string; erro: string }[] }>("crm", { acao: "wa_templates_criar" });
      const partes = [`${r.criados} criado(s)`, `${r.existentes} já existia(m)`];
      if (r.erros?.length) partes.push(`${r.erros.length} erro(s): ${r.erros.map((e) => e.nome).join(", ")}`);
      setTpl(partes.join(" · "));
    } catch (e: any) {
      setTpl(`Erro: ${e?.message || "falha"}`);
    }
  }

  // Teste de template (Cloud API) — envia um template real pro WhatsApp informado. Só master.
  // O número precisa estar na allowlist de destinatários de teste do app Meta. Usa o número de teste (env).
  const TPL_TESTE: { cat: string; nome: string }[] = [
    { cat: "cob1", nome: "cobranca_atraso" },
    { cat: "cob0", nome: "vencimento_hoje" },
    { cat: "cob-3", nome: "pre_vencimento" },
    { cat: "lembrete_aula", nome: "lembrete_aula" },
    { cat: "falta1", nome: "faltante_aviso" },
    { cat: "consec2", nome: "faltante_consecutivo" },
  ];
  function varsExemplo(cat: string): Record<string, string> {
    if (cat === "lembrete_aula") return { aluno: "João Silva", curso: "Informática", dia_semana: "segunda-feira", horario: "14:00", turma: "T-01" };
    if (cat === "falta1" || cat === "consec2") return { aluno: "João Silva", curso: "Informática" };
    return { responsavel: "Maria Souza", aluno: "João Silva", vencimento: "10/01/2027" };
  }
  async function enviarTeste() {
    const tel = testeTel.replace(/\D/g, "");
    if (tel.length < 10 || testeLoad) { setTeste("Informe um número válido com DDD (ex.: 5564...)."); return; }
    setTesteLoad(true);
    setTeste("Enviando…");
    try {
      const r = await api<{ ok: boolean; status: number; msgId?: string; erro?: string }>("crm", {
        acao: "wa_cloud_teste",
        telefone: tel,
        categoria: testeCat,
        vars: varsExemplo(testeCat),
      });
      setTeste(r.ok ? "Enviado ✓ — confira no WhatsApp" : `Falhou: ${r.erro || r.status}`);
    } catch (e: any) {
      setTeste(`Erro: ${e?.message || "falha"}`);
    } finally {
      setTesteLoad(false);
    }
  }

  async function enviar() {
    const texto = input.trim();
    if (!texto || carregando) return;
    const novo: Msg[] = [...msgs, { papel: "usuario", texto }];
    setMsgs(novo);
    setInput("");
    setCarregando(true);
    try {
      const r = await api<{ texto: string }>("crm", {
        acao: "agente_interno",
        unidade: perfil?.unit_id,
        mensagens: novo,
      });
      setMsgs([...novo, { papel: "assistente", texto: r.texto || "(sem resposta)" }]);
    } catch (e: any) {
      setMsgs([...novo, { papel: "assistente", texto: `⚠️ ${e?.message || "Erro ao falar com o servidor."}` }]);
    } finally {
      setCarregando(false);
    }
  }

  const lista = msgs.length ? msgs : [saudacao];

  return (
    <>
      {!aberto && (
        <button
          onClick={() => setAberto(true)}
          aria-label={`Abrir assistente ${NOME}`}
          className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-full bg-sidebar-primary px-4 py-3 text-sidebar-primary-foreground shadow-lg transition-transform hover:scale-105 focus:outline-none focus:ring-2 focus:ring-sidebar-primary"
        >
          <Sparkles className="h-5 w-5" />
          <span className="hidden text-sm font-medium sm:inline">{NOME}</span>
        </button>
      )}

      {aberto && (
        <div className="fixed inset-x-0 bottom-0 z-50 flex h-[85vh] flex-col overflow-hidden rounded-t-2xl border bg-card shadow-2xl sm:inset-x-auto sm:bottom-5 sm:right-5 sm:h-[32rem] sm:w-96 sm:rounded-2xl">
          <div className="flex items-center justify-between border-b bg-sidebar-primary px-4 py-3 text-sidebar-primary-foreground">
            <div className="flex items-center gap-2">
              <Sparkles className="h-5 w-5" />
              <div>
                <p className="text-sm font-semibold leading-none">{NOME}</p>
                <p className="mt-0.5 text-[11px] opacity-80">Assistente interna · informativos</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {perfil?.papel === "master" && (
                <button onClick={reindexar} aria-label="Reindexar manuais" title="Reindexar base de manuais da MIA" className="rounded-md p-1 hover:bg-black/10">
                  <RefreshCw className="h-4 w-4" />
                </button>
              )}
              {perfil?.papel === "master" && (
                <button onClick={criarTemplates} aria-label="Criar templates WhatsApp" title="Criar/atualizar os templates da WhatsApp Cloud API na Meta" className="rounded-md p-1 hover:bg-black/10">
                  <FileCheck2 className="h-4 w-4" />
                </button>
              )}
              {perfil?.papel === "master" && (
                <button onClick={() => setTesteAberto((v) => !v)} aria-label="Testar template WhatsApp" title="Enviar um template real pro seu WhatsApp (teste)" className="rounded-md p-1 hover:bg-black/10">
                  <Beaker className="h-4 w-4" />
                </button>
              )}
              <button onClick={() => setAberto(false)} aria-label="Fechar" className="rounded-md p-1 hover:bg-black/10">
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {reindex && (
            <div className="border-b bg-background px-3 py-1.5 text-xs text-muted-foreground">{reindex}</div>
          )}
          {tpl && (
            <div className="border-b bg-background px-3 py-1.5 text-xs text-muted-foreground">{tpl}</div>
          )}
          {perfil?.papel === "master" && testeAberto && (
            <div className="space-y-2 border-b bg-background px-3 py-2">
              <p className="text-[11px] font-medium text-muted-foreground">Teste de template (Cloud API) — envia pro seu WhatsApp (número precisa estar na allowlist de teste)</p>
              <input
                value={testeTel}
                onChange={(e) => setTesteTel(e.target.value)}
                placeholder="WhatsApp com DDD (ex.: 5564...)"
                inputMode="numeric"
                className="w-full rounded-md border bg-card px-2 py-1 text-xs"
              />
              <div className="flex gap-2">
                <select
                  value={testeCat}
                  onChange={(e) => setTesteCat(e.target.value)}
                  className="flex-1 rounded-md border bg-card px-2 py-1 text-xs"
                >
                  {TPL_TESTE.map((t) => (
                    <option key={t.cat} value={t.cat}>{t.nome}</option>
                  ))}
                </select>
                <button
                  onClick={enviarTeste}
                  disabled={testeLoad}
                  className="rounded-md bg-sidebar-primary px-3 py-1 text-xs font-medium text-sidebar-primary-foreground disabled:opacity-50"
                >
                  {testeLoad ? "…" : "Enviar teste"}
                </button>
              </div>
              {teste && <p className="text-[11px] text-muted-foreground">{teste}</p>}
            </div>
          )}

          <div className="flex-1 space-y-3 overflow-y-auto p-3">
            {lista.map((m, i) => (
              <div key={i} className={cn("flex", m.papel === "usuario" ? "justify-end" : "justify-start")}>
                <div
                  className={cn(
                    "max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm",
                    m.papel === "usuario" ? "bg-sidebar-primary text-sidebar-primary-foreground" : "border bg-background"
                  )}
                >
                  {m.texto}
                </div>
              </div>
            ))}
            {carregando && (
              <div className="flex justify-start">
                <div className="flex items-center gap-2 rounded-2xl border bg-background px-3 py-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> {NOME} está pensando…
                </div>
              </div>
            )}
            <div ref={fimRef} />
          </div>

          <div className="border-t p-2">
            <div className="flex items-end gap-2">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    enviar();
                  }
                }}
                rows={1}
                placeholder="Ex.: lança um informativo nos alunos 14017 e 14122: ..."
                className="max-h-28 min-h-[2.5rem] flex-1 resize-none rounded-lg border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sidebar-primary"
              />
              <button
                onClick={enviar}
                disabled={carregando || !input.trim()}
                aria-label="Enviar"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
