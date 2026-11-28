import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/lib/auth";
import { api, reais, dataHora } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { BellRing, Send, Save, CalendarOff, Loader2, Clock, RefreshCw, Users, Megaphone } from "lucide-react";

type Passo = { offset: number; ativo: boolean; texto: string };
type Regua = { ativa: boolean; horario: number; pula_domingo: boolean; via_fila: boolean; statuses: string[]; passos: Passo[] };
type Envio = { offset_dias?: number | null; vencimento?: string | null; telefone: string | null; alunos: string | null; valor_centavos?: number | null; status: string; enviado_em: string | null; categoria?: string | null; texto?: string | null; agendado_para?: string | null };
type Previa = { responsaveis: number; parcelas: number; sem_telefone: number; valor_total: number };

const STATUS_FALLBACK = ["Ativo", "Desistente", "Rescindido", "Trancado", "Formado"];
const rotulo = (o: number) => {
  const n = Math.abs(o);
  if (o < 0) return `${n} dia${n > 1 ? "s" : ""} antes de vencer`;
  if (o === 0) return "No dia do vencimento";
  return `${n} dia${n > 1 ? "s" : ""} depois de vencer`;
};
const tom = (o: number) =>
  o < 0 ? { chip: "bg-emerald-100 text-emerald-700", ponto: "bg-emerald-500" }
  : o <= 7 ? { chip: "bg-orange-100 text-orange-700", ponto: "bg-orange-500" }
  : { chip: "bg-rose-100 text-rose-700", ponto: "bg-rose-500" };
const statusRotulo: Record<string, string> = { enviado: "Enviado", simulado: "Simulado", erro: "Erro", pulado_boleto_ativo: "Pulado (já tinha boleto)", enfileirado: "Na fila", pendente: "Na fila", enviando: "Enviando", cancelado: "Cancelado" };
const hojeISO = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const somaDiasISO = (dias: number) => { const d = new Date(); d.setDate(d.getDate() + dias); return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d); };

function StatusPicker({ opcoes, value, onChange, disabled }: { opcoes: string[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const toggle = (s: string) => (value.includes(s) ? onChange(value.filter((x) => x !== s)) : onChange([...value, s]));
  return (
    <div className="flex flex-wrap gap-2">
      {opcoes.map((s) => {
        const on = value.includes(s);
        return (
          <button key={s} type="button" disabled={disabled} onClick={() => toggle(s)}
            className={cn("rounded-full border px-3 py-1 text-xs font-medium transition-colors",
              on ? "border-emerald-500 bg-emerald-50 text-emerald-700" : "bg-background text-muted-foreground hover:bg-muted",
              disabled && "cursor-not-allowed opacity-60")}>
            {s}
          </button>
        );
      })}
    </div>
  );
}

export default function Regua() {
  const { perfil, unidades } = useAuth();
  const [unidade, setUnidade] = useState(perfil?.unit_id || unidades[0]?.id || "");
  const [regua, setRegua] = useState<Regua | null>(null);
  const [statusOpcoes, setStatusOpcoes] = useState<string[]>(STATUS_FALLBACK);
  const [ultimos, setUltimos] = useState<Envio[]>([]);
  const [logPag, setLogPag] = useState(0);
  const [temMais, setTemMais] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [telTeste, setTelTeste] = useState("");
  const [offsetTeste, setOffsetTeste] = useState<number>(-3);
  const [testando, setTestando] = useState(false);

  // Disparo manual
  const [mDe, setMDe] = useState(somaDiasISO(-30));
  const [mAte, setMAte] = useState(hojeISO());
  const [mStatus, setMStatus] = useState<string[]>(["Ativo"]);
  const [mOffset, setMOffset] = useState<number>(7);
  const [mCustom, setMCustom] = useState(false);
  const [mTexto, setMTexto] = useState("");
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [calcPrevia, setCalcPrevia] = useState(false);
  const [disparando, setDisparando] = useState(false);
  const [relatorio, setRelatorio] = useState<any | null>(null);

  const podeEditar = perfil?.papel === "master" || perfil?.papel === "admin";

  const carregar = async (pag = 0) => {
    setCarregando(true);
    try {
      const r = await api<{ regua: Regua; statuses_disponiveis: string[]; ultimos: Envio[]; tem_mais?: boolean }>("regua", { acao: "obter", unit_id: unidade, log_pagina: pag });
      setRegua(r.regua);
      setStatusOpcoes(r.statuses_disponiveis?.length ? r.statuses_disponiveis : STATUS_FALLBACK);
      setUltimos(r.ultimos || []);
      setTemMais(!!r.tem_mais);
      setLogPag(pag);
      if (pag === 0 && r.regua.passos[0]) setOffsetTeste(r.regua.passos[0].offset);
    } catch (e: any) { toast.error(e.message); }
    setCarregando(false);
  };
  useEffect(() => { if (unidade) carregar(0); /* eslint-disable-next-line */ }, [unidade]);

  const setPasso = (i: number, patch: Partial<Passo>) =>
    setRegua((r) => (r ? { ...r, passos: r.passos.map((p, j) => (j === i ? { ...p, ...patch } : p)) } : r));

  const salvar = async () => {
    if (!regua) return;
    setSalvando(true);
    try { await api("regua", { acao: "salvar", unit_id: unidade, regua }); toast.success("Régua salva."); carregar(); }
    catch (e: any) { toast.error(e.message); }
    setSalvando(false);
  };

  const testar = async () => {
    if (!telTeste.replace(/\D/g, "")) return toast.error("Informe um número com DDD.");
    setTestando(true);
    try {
      const r = await api<{ ok: boolean; status: string; erro?: string }>("regua", { acao: "testar", unit_id: unidade, telefone: telTeste, offset: offsetTeste });
      if (r.ok) toast.success(r.status === "simulado" ? "Teste simulado (WhatsApp ainda não conectado)." : "Mensagem de teste enviada! 📲");
      else toast.error(r.erro || "Falha no envio — o WhatsApp desta unidade está conectado?");
    } catch (e: any) { toast.error(e.message); }
    setTestando(false);
  };

  const verPrevia = async () => {
    setCalcPrevia(true); setPrevia(null); setRelatorio(null);
    try {
      const r = await api<{ previa: Previa }>("regua", { acao: "previa_manual", unit_id: unidade, de: mDe, ate: mAte, statuses: mStatus });
      setPrevia(r.previa);
    } catch (e: any) { toast.error(e.message); }
    setCalcPrevia(false);
  };

  const dispararManual = async () => {
    setDisparando(true);
    try {
      const r = await api<{ resumo: any }>("regua", { acao: "disparar_manual", unit_id: unidade, de: mDe, ate: mAte, statuses: mStatus, offset: mOffset, texto_custom: mCustom ? mTexto : undefined });
      setRelatorio(r.resumo);
      setPrevia(null);
      toast.success("Disparo concluído. Veja o relatório.");
      carregar();
    } catch (e: any) { toast.error(e.message); }
    setDisparando(false);
  };
  const limparManual = () => { setRelatorio(null); setPrevia(null); };

  const ativos = useMemo(() => regua?.passos.filter((p) => p.ativo).length ?? 0, [regua]);

  if (carregando && !regua) return <div className="p-8 text-muted-foreground">Carregando régua…</div>;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-4 md:p-8">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-xl font-bold"><BellRing className="h-5 w-5 text-orange-500" /> Régua de cobrança</h1>
            <p className="text-sm text-muted-foreground">Mensagens no WhatsApp por template, nos prazos de vencimento. Quando o aluno responde, a assistente assume. Só cobra os status escolhidos.</p>
          </div>
          <div className="flex items-end gap-2">
            {unidades.length > 1 && (
              <div>
                <Label className="text-xs">Unidade</Label>
                <select className="h-10 w-48 rounded-md border bg-background px-2 text-sm" value={unidade} onChange={(e) => setUnidade(e.target.value)} disabled={perfil?.papel !== "master"}>
                  {unidades.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </div>
            )}
            <Button variant="outline" onClick={carregar} disabled={carregando} title="Atualizar"><RefreshCw className={`h-4 w-4 ${carregando ? "animate-spin" : ""}`} /></Button>
          </div>
        </header>

        {regua && (
          <Tabs defaultValue="auto">
            <TabsList>
              <TabsTrigger value="auto"><Clock className="mr-1 h-4 w-4" /> Automática</TabsTrigger>
              <TabsTrigger value="manual"><Megaphone className="mr-1 h-4 w-4" /> Disparo manual</TabsTrigger>
            </TabsList>

            {/* ---------- AUTOMÁTICA ---------- */}
            <TabsContent value="auto" className="space-y-4">
              <div className="rounded-lg border bg-card p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold">{regua.ativa ? "Régua ativa" : "Régua desligada"}</p>
                    <p className="text-sm text-muted-foreground">
                      {regua.ativa ? `${ativos} passo(s) ativo(s). Disparos automáticos toda manhã (~09h).` : "Ligue para começar os disparos automáticos."}
                    </p>
                  </div>
                  <Switch checked={regua.ativa} disabled={!podeEditar} onCheckedChange={(v) => setRegua({ ...regua, ativa: v })} />
                </div>
                <div className="mt-3 border-t pt-3">
                  <Label className="text-xs text-muted-foreground">Status cobrados (quem não estiver marcado nunca recebe)</Label>
                  <div className="mt-2"><StatusPicker opcoes={statusOpcoes} value={regua.statuses} onChange={(v) => setRegua({ ...regua, statuses: v.length ? v : ["Ativo"] })} disabled={!podeEditar} /></div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-t pt-3 text-sm">
                  <span className="flex items-center gap-2 text-muted-foreground"><Clock className="h-4 w-4" /> Envios pela manhã (~09h)</span>
                  <label className="flex items-center gap-2">
                    <Switch checked={regua.pula_domingo} disabled={!podeEditar} onCheckedChange={(v) => setRegua({ ...regua, pula_domingo: v })} />
                    <span className="flex items-center gap-1"><CalendarOff className="h-4 w-4" /> Não enviar aos domingos</span>
                  </label>
                </div>
                <label className="mt-3 flex items-start gap-3 border-t pt-3 text-sm">
                  <Switch checked={regua.via_fila} disabled={!podeEditar} onCheckedChange={(v) => setRegua({ ...regua, via_fila: v })} />
                  <span>
                    <span className="font-medium">Enviar pela fila (hora real)</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">O gateway envia no horário da unidade, registra a <b>hora real</b> do envio e anota a ocorrência no cadastro do aluno. Desligado = envio direto (comportamento antigo).</span>
                  </span>
                </label>
                {regua.ativa && (
                  <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">⚠️ Com a régua ativa, as mensagens são enviadas de verdade. Requer o WhatsApp desta unidade conectado. Quem já tem boleto ativo ou já pagou não é cobrado.</p>
                )}
              </div>

              <div className="rounded-lg border bg-card p-4">
                <div className="mb-3 flex items-center justify-between">
                  <p className="font-semibold">Mensagens por prazo</p>
                  <span className="text-xs text-muted-foreground">Variáveis: {"{responsavel}  {aluno}  {valor}  {vencimento}"}</span>
                </div>
                <div className="space-y-4">
                  {regua.passos.map((p, i) => {
                    const t = tom(p.offset);
                    return (
                      <div key={p.offset} className="flex gap-3">
                        <div className="flex flex-col items-center pt-1">
                          <span className={`h-3 w-3 rounded-full ${t.ponto} ${p.ativo ? "" : "opacity-30"}`} />
                          {i < regua.passos.length - 1 && <span className="mt-1 w-px flex-1 bg-border" />}
                        </div>
                        <div className={`flex-1 rounded-lg border p-3 ${p.ativo ? "" : "opacity-60"}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${t.chip}`}>{rotulo(p.offset)}</span>
                            <Switch checked={p.ativo} disabled={!podeEditar} onCheckedChange={(v) => setPasso(i, { ativo: v })} />
                          </div>
                          <Textarea className="mt-2 min-h-[72px] text-sm" value={p.texto} maxLength={600} disabled={!podeEditar} onChange={(e) => setPasso(i, { texto: e.target.value })} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-lg border bg-card p-4">
                <p className="mb-2 font-semibold">Enviar um teste</p>
                <p className="mb-3 text-sm text-muted-foreground">Manda a mensagem do prazo escolhido, com dados de exemplo, para um número seu.</p>
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <Label className="text-xs">Prazo</Label>
                    <select className="h-10 w-56 rounded-md border bg-background px-2 text-sm" value={offsetTeste} onChange={(e) => setOffsetTeste(Number(e.target.value))}>
                      {regua.passos.map((p) => <option key={p.offset} value={p.offset}>{rotulo(p.offset)}</option>)}
                    </select>
                  </div>
                  <div><Label className="text-xs">Seu WhatsApp (com DDD)</Label><Input className="w-44" placeholder="(64) 99999-9999" value={telTeste} onChange={(e) => setTelTeste(e.target.value)} /></div>
                  <Button variant="secondary" onClick={testar} disabled={testando || !podeEditar}>{testando ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Send className="mr-1 h-4 w-4" />} Enviar teste</Button>
                </div>
              </div>

              {ultimos.length > 0 && (
                <div className="rounded-lg border bg-card p-4">
                  <p className="mb-2 font-semibold">Últimos disparos</p>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="text-left text-xs text-muted-foreground"><tr><th className="py-1 pr-3">Quando</th><th className="pr-3">Prazo</th><th className="pr-3">Aluno(s)</th><th className="pr-3">Valor</th><th>Status</th></tr></thead>
                      <tbody>
                        {ultimos.map((e, i) => (
                          <tr key={i} className="border-t">
                            <td className="py-1 pr-3 whitespace-nowrap">{(e.enviado_em || e.agendado_para) ? dataHora((e.enviado_em || e.agendado_para) as string) : "na fila"}</td>
                            <td className={cn("pr-3 whitespace-nowrap", e.texto && "cursor-help underline decoration-dotted")} title={e.texto || undefined}>{e.offset_dias != null ? rotulo(e.offset_dias) : "—"}</td>
                            <td className="pr-3">{e.alunos || "—"}</td>
                            <td className="pr-3 whitespace-nowrap">{e.valor_centavos != null ? reais(e.valor_centavos) : "—"}</td>
                            <td className="whitespace-nowrap"><span className={e.status === "enviado" ? "text-emerald-600" : e.status === "erro" ? "text-rose-600" : "text-muted-foreground"}>{statusRotulo[e.status] || e.status}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                    <span>Página {logPag + 1} · passe o mouse na etapa p/ ver a mensagem</span>
                    <div className="flex gap-1">
                      <Button variant="outline" size="sm" disabled={logPag === 0 || carregando} onClick={() => carregar(logPag - 1)}>Anterior</Button>
                      <Button variant="outline" size="sm" disabled={!temMais || carregando} onClick={() => carregar(logPag + 1)}>Próxima</Button>
                    </div>
                  </div>
                </div>
              )}

              {podeEditar && (
                <div className="sticky bottom-0 -mx-4 flex justify-end border-t bg-background/80 px-4 py-3 backdrop-blur md:mx-0 md:rounded-lg md:border">
                  <Button onClick={salvar} disabled={salvando} className="bg-emerald-600 hover:bg-emerald-700">{salvando ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} Salvar régua</Button>
                </div>
              )}
            </TabsContent>

            {/* ---------- DISPARO MANUAL ---------- */}
            <TabsContent value="manual" className="space-y-4">
              <div className="rounded-lg border bg-card p-4">
                <p className="font-semibold">Campanha manual</p>
                <p className="mb-3 text-sm text-muted-foreground">Envia uma mensagem escolhida para quem tem parcela em aberto no período e status abaixo. Uma mensagem por responsável. Quem já tem boleto ativo é pulado.</p>

                <Label className="text-xs text-muted-foreground">Status</Label>
                <div className="mb-3 mt-1"><StatusPicker opcoes={statusOpcoes} value={mStatus} onChange={setMStatus} disabled={!podeEditar} /></div>

                <div className="flex flex-wrap items-end gap-3">
                  <div><Label className="text-xs">Vencimento de</Label><Input type="date" className="w-40" value={mDe} onChange={(e) => { setMDe(e.target.value); setPrevia(null); setRelatorio(null); }} /></div>
                  <div><Label className="text-xs">até</Label><Input type="date" className="w-40" value={mAte} onChange={(e) => { setMAte(e.target.value); setPrevia(null); setRelatorio(null); }} /></div>
                  <div>
                    <Label className="text-xs">Mensagem</Label>
                    <select
                      className="h-10 w-56 rounded-md border bg-background px-2 text-sm"
                      value={mCustom ? "custom" : String(mOffset)}
                      onChange={(e) => {
                        if (e.target.value === "custom") setMCustom(true);
                        else { setMCustom(false); setMOffset(Number(e.target.value)); }
                        setRelatorio(null);
                      }}
                    >
                      {regua.passos.map((p) => <option key={p.offset} value={p.offset}>{rotulo(p.offset)}</option>)}
                      <option value="custom">✍️ Outra (personalizada)</option>
                    </select>
                  </div>
                  <Button variant="secondary" onClick={verPrevia} disabled={calcPrevia || !mStatus.length}>{calcPrevia ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Users className="mr-1 h-4 w-4" />} Ver prévia</Button>
                </div>

                {mCustom && (
                  <div className="mt-3">
                    <Label className="text-xs">Mensagem personalizada</Label>
                    <Textarea
                      className="mt-1 min-h-[96px] text-sm"
                      value={mTexto}
                      maxLength={600}
                      disabled={!podeEditar}
                      placeholder="Escreva a mensagem da campanha. Ex.: Olá {responsavel}! Temos uma condição especial de renegociação para a mensalidade de {aluno}…"
                      onChange={(e) => { setMTexto(e.target.value); setRelatorio(null); }}
                    />
                    <p className="mt-1 text-xs text-muted-foreground">
                      {mTexto.length}/600 · variáveis disponíveis: <code>{"{responsavel}"}</code> <code>{"{aluno}"}</code> <code>{"{valor}"}</code> <code>{"{vencimento}"}</code>
                    </p>
                  </div>
                )}

                {disparando && (
                  <p className="mt-3 text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" /> Disparando… enfileirando as mensagens, aguarde.</p>
                )}

                {previa && !relatorio && !disparando && (
                  <div className="mt-3 rounded-md border bg-muted/40 p-3 text-sm">
                    <p><b>{previa.responsaveis}</b> responsável(is) · <b>{previa.parcelas}</b> parcela(s) · total {reais(previa.valor_total)}</p>
                    {previa.sem_telefone > 0 && <p className="text-xs text-muted-foreground">{previa.sem_telefone} parcela(s) sem telefone válido — não entram.</p>}
                    {podeEditar && previa.responsaveis > 0 && (
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button className="mt-3 bg-orange-600 hover:bg-orange-700" disabled={mCustom && !mTexto.trim()}><Megaphone className="mr-1 h-4 w-4" /> Disparar para {previa.responsaveis} responsável(is)</Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Confirmar disparo manual</AlertDialogTitle>
                            <AlertDialogDescription>
                              Vai enviar {mCustom ? <b>a mensagem personalizada</b> : <>a mensagem "{rotulo(mOffset)}"</>} para <b>{previa.responsaveis}</b> responsável(is) com parcela entre {mDe.split("-").reverse().join("/")} e {mAte.split("-").reverse().join("/")} ({mStatus.join(", ")}). As mensagens são enviadas de verdade pelo WhatsApp, em ritmo seguro. Confirmar?
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancelar</AlertDialogCancel>
                            <AlertDialogAction onClick={dispararManual} className="bg-orange-600 hover:bg-orange-700">Disparar agora</AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    )}
                    {!previa.responsaveis && <p className="mt-1 text-xs text-muted-foreground">Ninguém se encaixa nesse filtro.</p>}
                  </div>
                )}

                {relatorio && (
                  <div className="mt-3 rounded-md border bg-card p-3 text-sm">
                    <p className="font-semibold">Relatório do disparo</p>
                    <p className="mt-1">
                      ✅ <b>{relatorio.enviados}</b> enviada(s) · ⏭️ {relatorio.pulados} pulada(s) ·{" "}
                      {relatorio.erros ? <span className="text-rose-600">❌ {relatorio.erros} erro(s)</span> : "sem erros"} · de {relatorio.total}
                      {relatorio.limitado ? " (parcial — rode de novo p/ enviar o restante)" : ""}
                    </p>
                    {relatorio.erros_detalhe?.length > 0 && (
                      <div className="mt-2 max-h-40 overflow-y-auto rounded border bg-rose-50 p-2 text-xs text-rose-800">
                        {relatorio.erros_detalhe.map((e: any, i: number) => (
                          <div key={i}>{e.telefone || "—"}{e.aluno ? ` (${e.aluno})` : ""} — {e.erro}</div>
                        ))}
                      </div>
                    )}
                    <p className="mt-2 text-xs text-muted-foreground">As mensagens saem em ritmo seguro pelo gateway (digitação + espaçamento), então podem levar alguns minutos pra todas chegarem. Quem já pagou ou tem boleto ativo foi pulado.</p>
                    <Button variant="outline" className="mt-2" onClick={limparManual}>Novo disparo</Button>
                  </div>
                )}
                {!podeEditar && <p className="mt-3 text-xs text-muted-foreground">Só admin/master pode disparar.</p>}
              </div>
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}
