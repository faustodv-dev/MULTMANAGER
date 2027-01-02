<?php
declare(strict_types=1);

namespace Ponte;

/** Consultas somente leitura ao banco de uma unidade. */
final class Escola
{
    private const CAMPOS_TELEFONE = ['WHATS', 'CEL_ALU', 'FON_ALU', 'TEL_RESP', 'FON_PAI_ALU'];

    /** Critérios de avaliação do MULT (controle_nota.php). */
    public const CRITERIOS_NOTA = [
        'TBO' => 'Trabalho',
        'PVA' => 'Prova',
        'CEP' => 'Conceito e participação',
        'AVF' => 'Avaliação Final',
    ];

    public function __construct(private Db $db)
    {
    }

    /**
     * Alunos cujo cadastro tem o telefone (aluno ou responsável), agrupados por
     * responsável financeiro, incluindo os dependentes do mesmo CPF de responsável.
     */
    public function buscarPorTelefone(string $telefone): array
    {
        $chave = Texto::chaveTelefone($telefone);
        if ($chave === '') {
            throw new ErroPonte('telefone_invalido', 'Telefone inválido.');
        }
        // Pré-filtro pelos 4 últimos dígitos (formatos variam: "(64) 99999-1234")
        $fim = '%' . substr($chave, -4);
        $conds = implode(' OR ', array_map(fn($c) => "`$c` LIKE ?", self::CAMPOS_TELEFONE));
        $linhas = $this->db->todos(
            "SELECT COD_ALU FROM s_cad_aluno WHERE $conds",
            array_fill(0, count(self::CAMPOS_TELEFONE), $fim)
        );
        $cods = array_column($linhas, 'COD_ALU');
        $alunos = $this->carregarAlunos($cods);
        $encontrados = [];
        foreach ($alunos as $a) {
            $origem = [];
            foreach (self::CAMPOS_TELEFONE as $c) {
                if (Texto::chaveTelefone($a['_raw'][$c] ?? '') === $chave) {
                    $origem[] = $c;
                }
            }
            if ($origem) {
                $a['telefone_encontrado_em'] = $origem;
                $encontrados[] = $a;
            }
        }
        return $this->agruparPorResponsavel($encontrados);
    }

    public function buscarPorCpf(string $cpf): array
    {
        $d = Texto::digitos($cpf);
        if (strlen($d) !== 11) {
            throw new ErroPonte('cpf_invalido', 'CPF inválido.');
        }
        $limpo = fn($c) => "REPLACE(REPLACE(REPLACE(`$c`,'.',''),'-',''),' ','')";
        $linhas = $this->db->todos(
            'SELECT COD_ALU FROM s_cad_aluno WHERE ' . $limpo('CPF_RES') . ' = ? OR ' . $limpo('CPF_ALU') . ' = ?',
            [$d, $d]
        );
        $alunos = $this->carregarAlunos(array_column($linhas, 'COD_ALU'));
        return $this->agruparPorResponsavel($alunos);
    }

    /** Dados completos de um aluno (sem campos sensíveis desnecessários). */
    public function aluno(string $codAlu): array
    {
        $a = $this->carregarAlunos([$codAlu]);
        if (!$a) {
            throw new ErroPonte('aluno_nao_encontrado', 'Aluno não encontrado.');
        }
        return $this->limpar($a[0]);
    }

    /** @param array<int,string|int> $cods */
    private function carregarAlunos(array $cods): array
    {
        $cods = array_values(array_unique(array_filter(array_map('strval', $cods), fn($c) => ctype_digit($c))));
        if (!$cods) {
            return [];
        }
        $in = implode(',', array_fill(0, count($cods), '?'));
        $rows = $this->db->todos(
            "SELECT COD_ALU, COD_TUR, NOM_ALU, CPF_ALU, CPF_RES, NOM_PAI_ALU, WHATS, CEL_ALU, FON_ALU,
                    TEL_RESP, FON_PAI_ALU, EMAIL_ALU, CIT_ATU_ALU, DAT_NAS_ALU
             FROM s_cad_aluno WHERE COD_ALU IN ($in) ORDER BY COD_ALU",
            $cods
        );
        $out = [];
        foreach ($rows as $r) {
            $out[] = [
                'cod_alu' => (string)$r['COD_ALU'],
                'nome' => trim(Texto::doBanco($r['NOM_ALU'])),
                'cpf_aluno' => Texto::digitos($r['CPF_ALU']),
                'cpf_responsavel' => Texto::digitos($r['CPF_RES']),
                'nome_responsavel' => trim(Texto::doBanco($r['NOM_PAI_ALU'])),
                'whatsapp' => Texto::telefoneWhatsapp($r['WHATS']) ?: Texto::telefoneWhatsapp($r['CEL_ALU']),
                'whatsapp_responsavel' => Texto::telefoneWhatsapp($r['TEL_RESP']),
                'email' => trim(Texto::doBanco($r['EMAIL_ALU'])),
                'nascimento' => Texto::dataIso($r['DAT_NAS_ALU']) ?: Texto::dataIso(str_replace('-', '/', (string)$r['DAT_NAS_ALU'])),
                'matriculas' => $this->matriculas((string)$r['COD_ALU'], $r),
                '_raw' => $r,
            ];
        }
        return $out;
    }

    /** Matrículas do aluno (modelo novo em s_cad_matricula + modelo antigo em s_cad_aluno). */
    private function matriculas(string $codAlu, array $aluno): array
    {
        $lista = [];
        if (!empty($aluno['COD_TUR'])) {
            $cur = $this->db->um('SELECT COD_CUR FROM s_cad_turma WHERE COD_TUR = ? LIMIT 1', [$aluno['COD_TUR']]);
            $lista[] = [
                'matricula' => $codAlu,
                'curso' => (string)($cur['COD_CUR'] ?? ''),
                'turma' => (string)$aluno['COD_TUR'],
                'status' => Texto::doBanco($aluno['CIT_ATU_ALU']),
                'modelo' => 'antigo',
            ];
        }
        foreach ($this->db->todos(
            'SELECT COD_MATRICULA, NOM_CUR, COD_TUR, STATUS_MAT, DAT_VENC FROM s_cad_matricula WHERE COD_ALU = ?',
            [$codAlu]
        ) as $m) {
            $lista[] = [
                'matricula' => (string)$m['COD_MATRICULA'],
                'curso' => (string)$m['NOM_CUR'],
                'turma' => (string)$m['COD_TUR'],
                'status' => Texto::doBanco($m['STATUS_MAT']),
                'dia_vencimento' => Texto::dataIso($m['DAT_VENC']),
                'modelo' => 'novo',
            ];
        }
        $nomes = $this->nomesCursos(array_column($lista, 'curso'));
        foreach ($lista as &$l) {
            $l['curso_nome'] = $nomes[$l['curso']] ?? $l['curso'];
        }
        return $lista;
    }

    private array $cacheCursos = [];

    private function nomesCursos(array $cods): array
    {
        $faltam = array_values(array_diff(array_unique(array_filter($cods)), array_keys($this->cacheCursos)));
        if ($faltam) {
            $in = implode(',', array_fill(0, count($faltam), '?'));
            foreach ($this->db->todos("SELECT COD_CUR, NOM_CUR FROM s_cad_curso WHERE COD_CUR IN ($in)", $faltam) as $c) {
                $this->cacheCursos[(string)$c['COD_CUR']] = trim(Texto::doBanco($c['NOM_CUR']));
            }
        }
        return $this->cacheCursos;
    }

    /**
     * Lista enxuta das matrículas ATIVAS da unidade, para o Diário de Bordo sincronizar
     * os alunos 1x/dia. Somente leitura, UMA consulta (+ nomes de turma/curso).
     * Dados mínimos (LGPD): sem CPF, telefone, e-mail ou endereço.
     * @param array<int,string> $cursos filtra por código de curso (s_cad_matricula.NOM_CUR); vazio = todos
     */
    public function alunosAtivos(array $cursos = [], int $limite = 5000): array
    {
        $limite = max(1, min($limite, 10000));
        $cursos = array_values(array_filter(array_map(fn($c) => trim((string)$c), $cursos), fn($c) => $c !== ''));
        $sql = "SELECT m.COD_ALU, m.COD_MATRICULA, m.NOM_CUR, m.COD_TUR, m.STATUS_MAT, a.NOM_ALU
                FROM s_cad_matricula m
                JOIN s_cad_aluno a ON a.COD_ALU = m.COD_ALU
                WHERE m.STATUS_MAT = 'Ativo'";
        if ($cursos) {
            $sql .= ' AND m.NOM_CUR IN (' . implode(',', array_fill(0, count($cursos), '?')) . ')';
        }
        $sql .= " ORDER BY m.COD_ALU LIMIT $limite";
        $mats = $this->db->todos($sql, $cursos);

        $codTurs = array_values(array_unique(array_filter(array_map(fn($m) => (string)$m['COD_TUR'], $mats))));
        $turmas = [];
        foreach (array_chunk($codTurs, 500) as $chunk) {
            $ph = implode(',', array_fill(0, count($chunk), '?'));
            foreach ($this->db->todos("SELECT COD_TUR, NOM_TUR FROM s_cad_turma WHERE COD_TUR IN ($ph)", $chunk) as $t) {
                $turmas[(string)$t['COD_TUR']] = trim(Texto::doBanco($t['NOM_TUR'] ?? ''));
            }
        }
        $nomes = $this->nomesCursos(array_map(fn($m) => (string)$m['NOM_CUR'], $mats));
        $out = [];
        foreach ($mats as $m) {
            $cur = trim((string)$m['NOM_CUR']);
            $tur = trim((string)$m['COD_TUR']);
            $out[] = [
                'cod_alu' => (string)$m['COD_ALU'],
                'nome' => trim(Texto::doBanco($m['NOM_ALU'] ?? '')),
                'matricula' => (string)$m['COD_MATRICULA'],
                'curso' => $cur,
                'curso_nome' => $nomes[$cur] ?? $cur,
                'turma' => $tur,
                'turma_nome' => $turmas[$tur] ?? '',
            ];
        }
        return ['total' => count($out), 'limite_atingido' => count($out) >= $limite, 'alunos' => $out];
    }

    /** Agrupa por CPF do responsável e acrescenta os demais dependentes desse CPF. */
    private function agruparPorResponsavel(array $alunos): array
    {
        $grupos = [];
        $semCpf = [];
        foreach ($alunos as $a) {
            if (strlen($a['cpf_responsavel']) === 11) {
                $grupos[$a['cpf_responsavel']] = true;
            } else {
                $semCpf[] = $a;
            }
        }
        $resultado = [];
        foreach (array_keys($grupos) as $cpf) {
            $dep = $this->buscarDependentes((string)$cpf);
            $nomeResp = '';
            foreach ($dep as $d) {
                if ($d['nome_responsavel'] !== '') {
                    $nomeResp = $d['nome_responsavel'];
                    break;
                }
            }
            $resultado[] = [
                'cpf_responsavel' => (string)$cpf,
                'nome_responsavel' => $nomeResp,
                'responsavel_e_aluno' => count(array_filter($dep, fn($d) => $d['cpf_aluno'] === (string)$cpf)) > 0,
                'alunos' => array_map(fn($d) => $this->limpar($d), $dep),
            ];
        }
        foreach ($semCpf as $a) {
            $resultado[] = [
                'cpf_responsavel' => '',
                'nome_responsavel' => $a['nome_responsavel'],
                'responsavel_e_aluno' => false,
                'alunos' => [$this->limpar($a)],
            ];
        }
        return $resultado;
    }

    private function buscarDependentes(string $cpf): array
    {
        $limpo = "REPLACE(REPLACE(REPLACE(`CPF_RES`,'.',''),'-',''),' ','')";
        $linhas = $this->db->todos("SELECT COD_ALU FROM s_cad_aluno WHERE $limpo = ?", [$cpf]);
        return $this->carregarAlunos(array_column($linhas, 'COD_ALU'));
    }

    private function limpar(array $a): array
    {
        unset($a['_raw']);
        $a['ativo'] = count(array_filter($a['matriculas'], fn($m) => strcasecmp($m['status'], 'Ativo') === 0)) > 0;
        return $a;
    }

    /**
     * Parcelas em aberto dos alunos, já organizadas em documentos (carnês) com
     * o valor devido na data de referência.
     *
     * @param array<int,string> $codAlus
     */
    public function parcelasEmAberto(array $codAlus, string $dataRef): array
    {
        $codAlus = array_values(array_unique(array_filter(array_map('strval', $codAlus), 'ctype_digit')));
        if (!$codAlus) {
            return ['documentos' => [], 'total_vencido' => 0, 'total_a_vencer' => 0];
        }
        $in = implode(',', array_fill(0, count($codAlus), '?'));
        $rows = $this->db->todos(
            "SELECT COD_PAR, COD_ALU, NUM_MATRICULA, TIPO_PAR, VLR_PAR, DAT_VEN
             FROM s_cad_parcela
             WHERE COD_ALU IN ($in) AND (DAT_BAI IS NULL OR DAT_BAI = '')
             ORDER BY DAT_VEN, COD_PAR",
            $codAlus
        );
        $parcelas = [];
        foreach ($rows as $r) {
            $parcelas[] = [
                'cod_par' => (int)$r['COD_PAR'],
                'cod_alu' => (string)$r['COD_ALU'],
                'num_matricula' => (string)$r['NUM_MATRICULA'],
                'tipo_par' => (string)$r['TIPO_PAR'],
                'valor' => (int)Texto::centavos($r['VLR_PAR']),
                'vencimento' => Texto::dataIso($r['DAT_VEN']),
            ];
        }
        $docs = Calculo::documentos($parcelas, $dataRef);
        $vencido = 0;
        $aVencer = 0;
        foreach ($docs as $d) {
            if ($d['vencimento'] <= $dataRef) {
                $vencido += $d['valor_devido'];
            } else {
                $aVencer += $d['valor_devido'];
            }
        }
        return ['data_referencia' => $dataRef, 'documentos' => $docs, 'total_vencido' => $vencido, 'total_a_vencer' => $aVencer];
    }

    /** Frequência por matrícula: totais, % e faltas seguidas mais recentes. */
    public function frequencia(string $codAlu): array
    {
        $rows = $this->db->todos(
            'SELECT COD_MATRICULA_PRES, COD_TUR, FAL_PRE, DAT_FAL FROM s_cad_pres_aluno WHERE COD_ALU = ? ORDER BY DAT_FAL',
            [$codAlu]
        );
        $por = [];
        foreach ($rows as $r) {
            $mat = (string)($r['COD_MATRICULA_PRES'] ?: $codAlu);
            $por[$mat][] = $r;
        }
        $out = [];
        foreach ($por as $mat => $aulas) {
            $pres = 0;
            $falt = 0;
            $seguidas = 0;
            foreach ($aulas as $a) {
                // FAL_PRE = 'S' presença, 'N' falta
                if (strtoupper((string)$a['FAL_PRE']) === 'S') {
                    $pres++;
                    $seguidas = 0;
                } else {
                    $falt++;
                    $seguidas++;
                }
            }
            $total = $pres + $falt;
            $ultima = end($aulas);
            $out[] = [
                'matricula' => $mat,
                'turma' => (string)$ultima['COD_TUR'],
                'aulas' => $total,
                'presencas' => $pres,
                'faltas' => $falt,
                'percentual_presenca' => $total ? round($pres * 100 / $total, 1) : null,
                'faltas_seguidas_atuais' => $seguidas,
                'ultima_aula' => Texto::dataIso($ultima['DAT_FAL']),
                'ultimas_aulas' => array_map(fn($a) => [
                    'data' => Texto::dataIso($a['DAT_FAL']),
                    'presente' => strtoupper((string)$a['FAL_PRE']) === 'S',
                ], array_slice($aulas, -8)),
            ];
        }
        return $out;
    }

    /**
     * Situação de parcelas específicas (para a reconciliação com o Asaas):
     * se foram baixadas no sistema escolar e quando.
     *
     * @param array<int,int> $codPars
     * @return array<int,array{cod_par:int,baixada:bool,data_baixa:string}>
     */
    public function parcelasStatus(array $codPars): array
    {
        $codPars = array_values(array_unique(array_map('intval', array_filter($codPars))));
        if (!$codPars) {
            return [];
        }
        $in = implode(',', array_fill(0, count($codPars), '?'));
        $rows = $this->db->todos("SELECT COD_PAR, DAT_BAI, VLR_COB FROM s_cad_parcela WHERE COD_PAR IN ($in)", $codPars);
        return array_map(fn($r) => [
            'cod_par' => (int)$r['COD_PAR'],
            'baixada' => !empty($r['DAT_BAI']),
            'data_baixa' => Texto::dataIso($r['DAT_BAI']),
            'valor_cobrado' => (int)Texto::centavos($r['VLR_COB']),
        ], $rows);
    }

    public function ocorrencias(string $codAlu, int $limite = 15): array
    {
        $limite = max(1, min(50, $limite));
        $rows = $this->db->todos(
            "SELECT COD_OCO, MATRICULA_OCO, TURMA_OCO, DAT_OCO, HOR_OCO, STATUS_ANT_OCO, STATUS_OCO, OCO_OCO, PRO_OCO
             FROM s_cad_ocorrencia WHERE COD_ALU = ? ORDER BY COD_OCO DESC LIMIT $limite",
            [$codAlu]
        );
        return array_map(fn($o) => [
            'cod_oco' => (int)$o['COD_OCO'],
            'matricula' => (string)$o['MATRICULA_OCO'],
            'data' => Texto::dataIso($o['DAT_OCO']),
            'hora' => (string)$o['HOR_OCO'],
            'acao' => Texto::doBanco($o['STATUS_OCO']),
            'status_anterior' => Texto::doBanco($o['STATUS_ANT_OCO']),
            'texto' => trim(strip_tags(str_replace(['<br>', '</br>', '<br/>'], "\n", Texto::doBanco($o['OCO_OCO'])))),
            'usuario' => Texto::doBanco($o['PRO_OCO']),
        ], $rows);
    }

    public function agendamentos(array $codAlus, string $aPartirDe): array
    {
        $codAlus = array_values(array_filter(array_map('strval', $codAlus), 'ctype_digit'));
        if (!$codAlus) {
            return [];
        }
        $in = implode(',', array_fill(0, count($codAlus), '?'));
        $rows = $this->db->todos(
            "SELECT ID, COD_ALU, DAT_VENC, DAT_PAG, COD_MATRICULA FROM s_cad_agend_pag
             WHERE COD_ALU IN ($in) AND DAT_PAG >= ? ORDER BY DAT_PAG",
            array_merge($codAlus, [$aPartirDe])
        );
        return array_map(fn($r) => [
            'id' => (int)$r['ID'],
            'cod_alu' => (string)$r['COD_ALU'],
            'vencimento' => (string)$r['DAT_VENC'],
            'data_pagamento' => (string)$r['DAT_PAG'],
            'matricula' => (string)$r['COD_MATRICULA'],
        ], $rows);
    }

    /** Turma/curso ativos do aluno (matrícula nova ativa; senão COD_TUR do cadastro). */
    private function turmaDoAluno(string $codAlu): string
    {
        $m = $this->db->um(
            "SELECT COD_TUR FROM s_cad_matricula WHERE COD_ALU = ? ORDER BY (STATUS_MAT = 'Ativo') DESC, COD_MATRICULA DESC LIMIT 1",
            [$codAlu]
        );
        if ($m && !empty($m['COD_TUR'])) {
            return (string)$m['COD_TUR'];
        }
        $a = $this->db->um('SELECT COD_TUR FROM s_cad_aluno WHERE COD_ALU = ? LIMIT 1', [$codAlu]);
        return (string)($a['COD_TUR'] ?? '');
    }

    /** Certificados emitidos + solicitações em andamento do aluno. */
    public function statusCertificado(string $codAlu): array
    {
        $emitidos = $this->db->todos(
            "SELECT NUM_CERT, EMISSOR, `data`, DESC_CERT FROM s_cad_certificado WHERE COD_ALU = ? ORDER BY `data` DESC",
            [$codAlu]
        );
        $solic = $this->db->todos(
            'SELECT curso, data_solicitacao, data_previsao, data_entrega, status FROM s_cad_solicita_certificado WHERE cod_alu = ? ORDER BY id DESC',
            [$codAlu]
        );
        $rot = fn($s) => match (strtoupper(trim((string)$s))) {
            'S' => 'solicitado', 'G' => 'em_processamento', 'I' => 'impresso', 'E' => 'entregue', default => (string)$s
        };
        return [
            'emitidos' => array_map(fn($c) => [
                'numero' => Texto::doBanco($c['NUM_CERT'] ?? ''),
                'curso' => Texto::doBanco($c['DESC_CERT'] ?? ''),
                'emissor' => Texto::doBanco($c['EMISSOR'] ?? ''),
                'data' => Texto::dataIso($c['data'] ?? ''),
            ], $emitidos),
            'solicitacoes' => array_map(fn($x) => [
                'curso' => Texto::doBanco($x['curso'] ?? ''),
                'status' => $rot($x['status'] ?? ''),
                'solicitado_em' => Texto::dataIso($x['data_solicitacao'] ?? ''),
                'previsao' => Texto::dataIso($x['data_previsao'] ?? ''),
                'entregue_em' => Texto::dataIso($x['data_entrega'] ?? ''),
            ], $solic),
        ];
    }

    /** Turma do aluno + método do curso (rotativo/individual/sequencial) + módulos. */
    public function cronogramaTurma(string $codAlu): array
    {
        $turmaCod = $this->turmaDoAluno($codAlu);
        if ($turmaCod === '') {
            return ['encontrou' => false];
        }
        $t = $this->db->um(
            'SELECT COD_CUR, NOM_TUR, DIA_SEMANA, PERIODO, HS_INICIO, HS_FIM, SAL_TUR FROM s_cad_turma WHERE COD_TUR = ? LIMIT 1',
            [$turmaCod]
        ) ?? [];
        $curCod = (string)($t['COD_CUR'] ?? '');
        $crono = $this->db->todos('SELECT TIPO, NOME FROM s_cad_cronograma WHERE COD_CUR = ? ORDER BY COD', [$curCod]);
        $metodos = ['I' => 'individual', 'R' => 'rotativo', 'S' => 'sequencial'];
        $tipo = strtoupper(trim((string)($crono[0]['TIPO'] ?? '')));
        return [
            'encontrou' => true,
            'curso' => $this->nomesCursos([$curCod])[$curCod] ?? Texto::doBanco($t['NOM_TUR'] ?? ''),
            'turma' => Texto::doBanco($t['NOM_TUR'] ?? ''),
            'metodo' => $metodos[$tipo] ?? (string)$tipo,
            'dia_semana' => Texto::doBanco($t['DIA_SEMANA'] ?? ''),
            'periodo' => Texto::doBanco($t['PERIODO'] ?? ''),
            'horario' => trim(Texto::doBanco($t['HS_INICIO'] ?? '') . ' - ' . Texto::doBanco($t['HS_FIM'] ?? ''), ' -'),
            'sala' => Texto::doBanco($t['SAL_TUR'] ?? ''),
            'modulos' => array_values(array_filter(array_map(fn($c) => Texto::doBanco($c['NOME'] ?? ''), $crono))),
        ];
    }

    /** Outras turmas do mesmo curso com vaga (para remanejamento). */
    public function vagasTurmas(string $codAlu): array
    {
        $turmaCod = $this->turmaDoAluno($codAlu);
        if ($turmaCod === '') {
            return [];
        }
        $t = $this->db->um('SELECT COD_CUR FROM s_cad_turma WHERE COD_TUR = ? LIMIT 1', [$turmaCod]);
        $curCod = (string)($t['COD_CUR'] ?? '');
        if ($curCod === '') {
            return [];
        }
        // Só turmas ATIVAS (STATUS_TUR = 'Ativo'): nunca oferecer reposição/remanejamento em
        // turma INATIVA, mesmo que tenha vaga (ex.: 028INF — inativa, mas com vaga). Nome da
        // coluna descoberto em runtime para resistir a variações de schema entre unidades.
        $colStatus = $this->colunaReal('s_cad_turma', ['STATUS_TUR', 'SIT_TUR', 'STATUS']);
        $sql = 'SELECT COD_TUR, NOM_TUR, DIA_SEMANA, PERIODO, HS_INICIO, HS_FIM, VAG_TUR FROM s_cad_turma WHERE COD_CUR = ?';
        $params = [$curCod];
        if ($colStatus !== '') {
            $sql .= " AND $colStatus = 'Ativo'";
        }
        $rows = $this->db->todos($sql, $params);
        // Candidatas (exclui a turma do próprio aluno).
        $cands = [];
        foreach ($rows as $r) {
            $cod = (string)($r['COD_TUR'] ?? '');
            if ($cod === '' || $cod === $turmaCod) {
                continue;
            }
            $cands[$cod] = $r;
        }
        if (!$cands) {
            return [];
        }
        // VAG_TUR é a CAPACIDADE da turma, não o saldo (ex.: 007INF Vag 16 mas MT 17 → restam 0).
        // Vaga REAL = VAG_TUR - matriculados ativos. Conta os matriculados por turma.
        // Fail-closed: se não der para contar, não oferece nada (evita oferecer turma lotada).
        $matric = [];
        $codTurs = array_keys($cands);
        $ph = implode(',', array_fill(0, count($codTurs), '?'));
        try {
            foreach ($this->db->todos("SELECT COD_TUR, COUNT(*) n FROM s_cad_matricula WHERE COD_TUR IN ($ph) AND STATUS_MAT = 'Ativo' GROUP BY COD_TUR", $codTurs) as $m) {
                $matric[(string)$m['COD_TUR']] = (int)$m['n'];
            }
        } catch (\Throwable $e) {
            return [];
        }
        $out = [];
        foreach ($cands as $cod => $r) {
            $cap = (int)preg_replace('/\D/', '', (string)($r['VAG_TUR'] ?? '0'));
            $restam = $cap - ($matric[$cod] ?? 0);
            if ($restam <= 0) {
                continue;
            }
            $out[] = [
                'cod_tur' => $cod,
                'turma' => Texto::doBanco($r['NOM_TUR'] ?? ''),
                'dia_semana' => Texto::doBanco($r['DIA_SEMANA'] ?? ''),
                'periodo' => Texto::doBanco($r['PERIODO'] ?? ''),
                'horario' => trim(Texto::doBanco($r['HS_INICIO'] ?? '') . ' - ' . Texto::doBanco($r['HS_FIM'] ?? ''), ' -'),
                'vagas' => $restam,
            ];
        }
        return $out;
    }

    /**
     * Reposição ainda não ocorrida do aluno. O MULT só deixa UMA reposição por vez, até a aula
     * acontecer. Definição (padrão): pendente = reposição com DAT_REP >= hoje.
     */
    public function reposicaoPendente(string $codAlu, string $hoje = ''): array
    {
        $codAlu = trim($codAlu);
        if ($codAlu === '') {
            return ['pendente' => false];
        }
        $colAlu = $this->colunaReal('s_cad_reposicao', ['COD_ALU']);
        $colTur = $this->colunaReal('s_cad_reposicao', ['COD_TUR', 'COD_TURMA']);
        $alu = $colAlu !== '' ? $colAlu : 'COD_ALU';
        $tur = $colTur !== '' ? $colTur : 'COD_TUR';
        if ($hoje === '') {
            $hoje = (new \DateTime('now', new \DateTimeZone('America/Sao_Paulo')))->format('Y-m-d');
        }
        $p = $this->db->um("SELECT COD_REP, $tur AS COD_TUR, DAT_REP FROM s_cad_reposicao WHERE $alu = ? AND DAT_REP >= ? ORDER BY DAT_REP ASC LIMIT 1", [$codAlu, $hoje]);
        if ($p === null) {
            return ['pendente' => false];
        }
        return [
            'pendente' => true,
            'cod_rep' => (string)$p['COD_REP'],
            'turma' => (string)$p['COD_TUR'],
            'data' => date('d/m/Y', strtotime(((string)$p['DAT_REP']) . ' 12:00:00')),
        ];
    }

    /**
     * Alunos que TÊM aula numa data (para o lembrete de aula / régua de avisos, na véspera).
     * Cruza turmas ATIVAS cujo dia da semana bate com a data × matrículas ativas × cadastro.
     * Retorna o telefone do ALUNO (e o do responsável como fallback), turma, dia e horário.
     */
    public function alunosComAula(string $data): array
    {
        $dataIso = Texto::dataIso($data);
        if ($dataIso === '') {
            return [];
        }
        $norm = function ($s) {
            $s = mb_strtolower(trim((string)$s), 'UTF-8');
            $s = strtr($s, ['á' => 'a', 'à' => 'a', 'â' => 'a', 'ã' => 'a', 'é' => 'e', 'ê' => 'e', 'í' => 'i', 'ó' => 'o', 'ô' => 'o', 'õ' => 'o', 'ú' => 'u', 'ü' => 'u', 'ç' => 'c']);
            return preg_replace('/[^a-z]/', '', $s);
        };
        $dias = [0 => 'Domingo', 1 => 'Segunda-Feira', 2 => 'Terça-Feira', 3 => 'Quarta-Feira', 4 => 'Quinta-Feira', 5 => 'Sexta-Feira', 6 => 'Sábado'];
        $alvo = $norm($dias[(int)date('w', strtotime($dataIso . ' 12:00:00'))]);

        // Turmas ativas cujo dia da semana bate com a data (comparação sem acento, resistente a schema).
        $colStatus = $this->colunaReal('s_cad_turma', ['STATUS_TUR', 'SIT_TUR', 'STATUS']);
        $sql = 'SELECT COD_TUR, NOM_TUR, COD_CUR, DIA_SEMANA, HS_INICIO, HS_FIM FROM s_cad_turma';
        if ($colStatus !== '') {
            $sql .= " WHERE $colStatus = 'Ativo'";
        }
        $turmas = [];
        foreach ($this->db->todos($sql) as $t) {
            if ($norm(Texto::doBanco($t['DIA_SEMANA'] ?? '')) === $alvo) {
                $turmas[(string)$t['COD_TUR']] = $t;
            }
        }
        if (!$turmas) {
            return [];
        }
        // Matrículas ATIVAS nessas turmas.
        $codTurs = array_keys($turmas);
        $ph = implode(',', array_fill(0, count($codTurs), '?'));
        $mats = $this->db->todos(
            "SELECT COD_ALU, COD_TUR, NOM_CUR, COD_MATRICULA FROM s_cad_matricula WHERE STATUS_MAT = 'Ativo' AND COD_TUR IN ($ph)",
            $codTurs
        );
        if (!$mats) {
            return [];
        }
        // Cadastro dos alunos (telefones + nome).
        $codAlus = array_values(array_unique(array_map(fn($m) => (string)$m['COD_ALU'], $mats)));
        $alunos = [];
        foreach (array_chunk($codAlus, 500) as $chunk) {
            $inA = implode(',', array_fill(0, count($chunk), '?'));
            foreach ($this->db->todos(
                "SELECT COD_ALU, NOM_ALU, NOM_PAI_ALU, WHATS, CEL_ALU, FON_ALU, TEL_RESP, FON_PAI_ALU
                 FROM s_cad_aluno WHERE COD_ALU IN ($inA)",
                $chunk
            ) as $a) {
                $alunos[(string)$a['COD_ALU']] = $a;
            }
        }
        $out = [];
        foreach ($mats as $m) {
            $t = $turmas[(string)$m['COD_TUR']] ?? null;
            $a = $alunos[(string)$m['COD_ALU']] ?? null;
            if (!$t || !$a) {
                continue;
            }
            $telAluno = Texto::telefoneWhatsapp($a['WHATS'] ?? '')
                ?: Texto::telefoneWhatsapp($a['CEL_ALU'] ?? '')
                ?: Texto::telefoneWhatsapp($a['FON_ALU'] ?? '');
            $telResp = Texto::telefoneWhatsapp($a['TEL_RESP'] ?? '')
                ?: Texto::telefoneWhatsapp($a['FON_PAI_ALU'] ?? '');
            $out[] = [
                'cod_alu' => (string)$m['COD_ALU'],
                'nome_aluno' => trim(Texto::doBanco($a['NOM_ALU'] ?? '')),
                'nome_responsavel' => trim(Texto::doBanco($a['NOM_PAI_ALU'] ?? '')),
                'telefone_aluno' => $telAluno,
                'telefone_responsavel' => $telResp,
                'turma' => Texto::doBanco($t['NOM_TUR'] ?? ''),
                'dia_semana' => Texto::doBanco($t['DIA_SEMANA'] ?? ''),
                'horario' => trim(Texto::doBanco($t['HS_INICIO'] ?? '') . ' - ' . Texto::doBanco($t['HS_FIM'] ?? ''), ' -'),
                'curso' => trim(Texto::doBanco($m['NOM_CUR'] ?? '')),
                'matricula' => (string)($m['COD_MATRICULA'] ?? ''),
            ];
        }
        return $out;
    }

    /** Histórico de entrega de material/apostila do aluno. */
    public function entregaApostila(string $codAlu): array
    {
        $rows = $this->db->todos(
            'SELECT COD_CUR, SIT_AP, QTD, DAT_ENT FROM historico_apostila WHERE COD_ALU = ? ORDER BY COD_HIST DESC',
            [$codAlu]
        );
        $cursos = $this->nomesCursos(array_column($rows, 'COD_CUR'));
        return array_map(fn($r) => [
            'curso' => $cursos[(string)($r['COD_CUR'] ?? '')] ?? (string)($r['COD_CUR'] ?? ''),
            'situacao' => Texto::doBanco($r['SIT_AP'] ?? ''),
            'quantidade' => (string)($r['QTD'] ?? ''),
            'entregue_em' => Texto::dataIso($r['DAT_ENT'] ?? ''),
        ], $rows);
    }

    /** Nome real de uma coluna (1ª candidata que existir) numa tabela MySQL; '' se não achar. */
    public function colunaReal(string $tabela, array $candidatas): string
    {
        if ($this->db->driver() !== 'mysql') {
            return '';
        }
        try {
            $cols = [];
            foreach ($this->db->todos('SHOW COLUMNS FROM `' . str_replace('`', '', $tabela) . '`') as $c) {
                $cols[strtolower((string)($c['Field'] ?? ''))] = (string)($c['Field'] ?? '');
            }
            foreach ($candidatas as $cand) {
                if (isset($cols[strtolower($cand)])) {
                    return $cols[strtolower($cand)];
                }
            }
        } catch (\Throwable $e) {
            // Tabela pode não existir nesta unidade — melhor-esforço, sem quebrar a régua.
        }
        return '';
    }

    /**
     * Faltantes de um dia (FAL_PRE='N' em DAT_FAL), com contato, status da matrícula,
     * faltas seguidas, % de FREQUÊNCIA (participações ÷ aulas previstas da turma) e se já
     * há justificativa registrada perto da data. Base da régua de faltantes. Somente leitura.
     *
     * @param array<int,string> $statuses filtra por STATUS_MAT (ex.: ['Ativo'])
     */
    public function faltantesDoDia(string $dataIso, array $statuses = []): array
    {
        $data = Texto::dataIso($dataIso);
        if ($data === '') {
            return [];
        }
        $statuses = array_values(array_filter(array_map(fn($x) => trim((string)$x), $statuses), fn($x) => $x !== ''));

        $sql = "SELECT p.COD_ALU, p.COD_MATRICULA_PRES, p.COD_TUR,
                       a.NOM_ALU, a.NOM_PAI_ALU, a.WHATS, a.CEL_ALU, a.TEL_RESP, a.FON_ALU,
                       m.STATUS_MAT, m.NOM_CUR
                FROM s_cad_pres_aluno p
                JOIN s_cad_aluno a ON a.COD_ALU = p.COD_ALU
                LEFT JOIN s_cad_matricula m ON m.COD_MATRICULA = p.COD_MATRICULA_PRES
                WHERE p.FAL_PRE = 'N' AND p.DAT_FAL = ?";
        $params = [$data];
        if ($statuses) {
            $sql .= ' AND m.STATUS_MAT IN (' . implode(',', array_fill(0, count($statuses), '?')) . ')';
            $params = array_merge($params, $statuses);
        }
        $faltas = $this->db->todos($sql, $params);
        if (!$faltas) {
            return [];
        }

        return $this->indicadoresDeMatriculas($faltas, $data);
    }

    /**
     * Calcula os indicadores (frequência, faltas seguidas, notas, telefone, cursos) para um
     * conjunto de matrículas-semente. $faltas: linhas com COD_ALU, COD_MATRICULA_PRES, COD_TUR,
     * NOM_ALU, NOM_PAI_ALU, telefones, STATUS_MAT, NOM_CUR. $data = data-limite do histórico.
     * Reaproveitado pela régua de faltantes (semente = ausentes do dia) e pela de formandos
     * (semente = matrículas ativas). Lógica idêntica à de antes — só foi extraída.
     */
    private function indicadoresDeMatriculas(array $faltas, string $data): array
    {
        $codAlus = array_values(array_unique(array_map(fn($r) => (string)$r['COD_ALU'], $faltas)));
        $hist = [];        // [COD_ALU][MATRICULA] => [ ['data'=>ISO, 'v'=>'S'|'N'|outro] ]
        $matInfo = [];     // [COD_ALU][MATRICULA] => ['curso'=>..., 'status'=>...]
        $turmaAtual = [];  // ["COD_ALU|MATRICULA"] => ['data'=>ISO, 'turma'=>COD_TUR] (mais recente)
        $turmasDaMat = []; // ["COD_ALU|MATRICULA"] => [COD_TUR => true]
        $just = [];
        $repoMat = [];     // ["COD_ALU|MATRICULA"] => nº reposições
        $repoTur = [];     // ["COD_ALU|COD_TUR"]   => nº reposições
        $repoAlu = [];     // [COD_ALU]             => nº reposições
        $notas = [];       // média das notas por aluno (4d termômetro)

        // Nomes reais das colunas (as tabelas de reposição variam) — descobertos em runtime.
        $colRepAlu = $this->colunaReal('s_cad_reposicao', ['COD_ALU']);
        $colRepMat = $this->colunaReal('s_cad_reposicao', ['COD_MATRICULA_PRES', 'COD_MATRICULA', 'COD_MAT']);
        $colRepTur = $this->colunaReal('s_cad_reposicao', ['COD_TUR', 'COD_TURMA']);

        for ($i = 0; $i < count($codAlus); $i += 200) {
            $slice = array_slice($codAlus, $i, 200);
            $ph = implode(',', array_fill(0, count($slice), '?'));
            // Histórico de presença POR MATRÍCULA (+ a turma atual de cada matrícula).
            foreach ($this->db->todos("SELECT COD_ALU, COD_MATRICULA_PRES, COD_TUR, FAL_PRE, DAT_FAL FROM s_cad_pres_aluno WHERE COD_ALU IN ($ph) ORDER BY COD_ALU, COD_MATRICULA_PRES, DAT_FAL", $slice) as $r) {
                $iso = Texto::dataIso($r['DAT_FAL']);
                if ($iso === '' || $iso > $data) {
                    continue;
                }
                $alu = (string)$r['COD_ALU'];
                $mat = (string)($r['COD_MATRICULA_PRES'] ?? '');
                $tur = (string)($r['COD_TUR'] ?? '');
                $km = $alu . '|' . $mat;
                $hist[$alu][$mat][] = ['data' => $iso, 'v' => strtoupper((string)$r['FAL_PRE'])];
                if ($tur !== '') {
                    $turmasDaMat[$km][$tur] = true;
                    if (!isset($turmaAtual[$km]) || $iso >= $turmaAtual[$km]['data']) {
                        $turmaAtual[$km] = ['data' => $iso, 'turma' => $tur];
                    }
                }
            }
            // Curso + status de cada matrícula (uma linha por matrícula) para o cabeçalho.
            foreach ($this->db->todos("SELECT DISTINCT p.COD_ALU, p.COD_MATRICULA_PRES, m.NOM_CUR, m.STATUS_MAT FROM s_cad_pres_aluno p LEFT JOIN s_cad_matricula m ON m.COD_MATRICULA = p.COD_MATRICULA_PRES WHERE p.COD_ALU IN ($ph)", $slice) as $r) {
                $matInfo[(string)$r['COD_ALU']][(string)($r['COD_MATRICULA_PRES'] ?? '')] = [
                    'curso' => Texto::doBanco($r['NOM_CUR'] ?? ''),
                    'status' => trim(Texto::doBanco($r['STATUS_MAT'] ?? '')),
                ];
            }
            foreach ($this->db->todos("SELECT COD_ALU, DAT_OCO, DAT_FALT FROM s_cad_ocorrencia WHERE STATUS_OCO = 'Justificativa de falta' AND COD_ALU IN ($ph)", $slice) as $r) {
                $just[(string)$r['COD_ALU']][] = ['falt' => Texto::dataIso($r['DAT_FALT'] ?? ''), 'oco' => Texto::dataIso($r['DAT_OCO'] ?? '')];
            }
            // Reposições (contam como participação na frequência). Fonte: s_cad_reposicao.
            if ($colRepAlu !== '') {
                $g = $colRepAlu;
                if ($colRepMat !== '') { $g .= ", $colRepMat"; }
                elseif ($colRepTur !== '') { $g .= ", $colRepTur"; }
                try {
                    foreach ($this->db->todos("SELECT $g, COUNT(*) n FROM s_cad_reposicao WHERE $colRepAlu IN ($ph) GROUP BY $g", $slice) as $r) {
                        $a = (string)$r[$colRepAlu];
                        $n = (int)$r['n'];
                        if ($colRepMat !== '') {
                            $repoMat[$a . '|' . (string)$r[$colRepMat]] = $n;
                        } elseif ($colRepTur !== '') {
                            $repoTur[$a . '|' . (string)$r[$colRepTur]] = $n;
                        } else {
                            $repoAlu[$a] = $n;
                        }
                    }
                } catch (\Throwable $e) {
                    // Sem reposição a frequência usa só as presenças — não quebra a régua.
                }
            }
            // 4d: média das notas (s_cad_nota)
            foreach ($this->db->todos("SELECT COD_ALU, AVG(VALOR) media FROM s_cad_nota WHERE COD_ALU IN ($ph) GROUP BY COD_ALU", $slice) as $r) {
                $notas[(string)$r['COD_ALU']] = $r['media'] !== null ? round((float)$r['media'], 1) : null;
            }
        }

        // Aulas previstas (qtd_tot_aul da turma atual) = denominador da frequência.
        $qtdAul = [];
        $colTurKey = $this->colunaReal('s_cad_turma', ['COD_TUR', 'COD_TURMA', 'TURMA']);
        $colTurQtd = $this->colunaReal('s_cad_turma', ['qtd_tot_aul']);
        if ($colTurKey !== '' && $colTurQtd !== '') {
            // Denominador = TODAS as turmas (módulos) de cada matrícula, não só a atual. Assim o
            // total de aulas bate com o curso inteiro (ex.: Informática = 3 módulos de 32 = 96;
            // AAS = 40 num módulo só), consistente com o numerador (presenças+reposições de todos
            // os módulos). Antes usava só a turma atual (ex.: 32) e a frequência estourava (>100%).
            $turmasDenom = [];
            foreach ($turmasDaMat as $set) {
                foreach (array_keys($set) as $tt) { $turmasDenom[$tt] = true; }
            }
            $turmasDenom = array_keys($turmasDenom);
            for ($j = 0; $j < count($turmasDenom); $j += 500) {
                $sl2 = array_slice($turmasDenom, $j, 500);
                if (!$sl2) { break; }
                $ph2 = implode(',', array_fill(0, count($sl2), '?'));
                try {
                    foreach ($this->db->todos("SELECT $colTurKey k, $colTurQtd q FROM s_cad_turma WHERE $colTurKey IN ($ph2)", $sl2) as $r) {
                        $qtdAul[(string)$r['k']] = (int)$r['q'];
                    }
                } catch (\Throwable $e) {
                    // Sem qtd_tot_aul caímos no cálculo antigo (abaixo) — não quebra.
                }
            }
        }

        // Cabeçalho: UMA turma por matrícula = a turma ATUAL (não todas as históricas).
        $turmas = [];
        foreach ($matInfo as $alu => $mats) {
            foreach ($mats as $mat => $info) {
                $tur = $turmaAtual[$alu . '|' . $mat]['turma'] ?? '';
                if ($tur === '') { continue; }
                $turmas[$alu][] = ['turma' => $tur, 'curso' => $info['curso'], 'status' => $info['status']];
            }
        }

        $out = [];
        foreach ($faltas as $r) {
            $codAlu = (string)$r['COD_ALU'];
            $mat = (string)($r['COD_MATRICULA_PRES'] ?? '');
            $km = $codAlu . '|' . $mat;
            // Presenças e faltas seguidas do CURSO (matrícula) — as turmas da matrícula somam juntas.
            $aulas = $hist[$codAlu][$mat] ?? [];
            usort($aulas, fn($x, $y) => strcmp($x['data'], $y['data']));
            $pres = 0;
            $falt = 0;
            $seguidas = 0;
            foreach ($aulas as $au) {
                if ($au['v'] === 'S') {
                    $pres++;
                    $seguidas = 0;
                } elseif ($au['v'] === 'N') {
                    $falt++;
                    $seguidas++;
                }
                // Reposição/demais marcações não são falta (o MULT credita a reposição).
            }
            // Reposições desta matrícula (pela coluna que a tabela tiver).
            $reposicoes = 0;
            if ($colRepMat !== '') {
                $reposicoes = $repoMat[$km] ?? 0;
            } elseif ($colRepTur !== '') {
                foreach (array_keys($turmasDaMat[$km] ?? []) as $t) {
                    $reposicoes += $repoTur[$codAlu . '|' . $t] ?? 0;
                }
            } else {
                // Só por aluno: aplica apenas quando o aluno tem 1 matrícula (senão não separa por curso).
                $reposicoes = (count($matInfo[$codAlu] ?? []) <= 1) ? ($repoAlu[$codAlu] ?? 0) : 0;
            }
            // FREQUÊNCIA (modelo MULT) = (presenças + reposições) ÷ aulas previstas do CURSO.
            // Soma as aulas de TODAS as turmas (módulos) da matrícula (bate com o total do curso),
            // com fallback para a turma atual se não achar as aulas dos módulos.
            $turAtual = $turmaAtual[$km]['turma'] ?? (string)($r['COD_TUR'] ?? '');
            $previstas = 0;
            foreach (array_keys($turmasDaMat[$km] ?? []) as $tt) { $previstas += $qtdAul[$tt] ?? 0; }
            if ($previstas <= 0) { $previstas = $qtdAul[$turAtual] ?? 0; }
            $participacoes = $pres + $reposicoes;
            if ($previstas > 0) {
                $percentual = round($participacoes * 100 / $previstas, 1);
            } else {
                // Fallback (sem qtd_tot_aul): mantém o cálculo antigo para não ficar sem número.
                $total = $pres + $falt;
                $percentual = $total ? round($pres * 100 / $total, 1) : null;
            }
            $temJust = false;
            foreach ($just[$codAlu] ?? [] as $dj) {
                if ($dj['falt'] !== '') {
                    // Registro novo: casa o DIA EXATO da falta (DAT_FALT).
                    if ($dj['falt'] === $data) { $temJust = true; break; }
                } elseif ($dj['oco'] !== '' && abs((strtotime($dj['oco']) - strtotime($data)) / 86400) <= 7) {
                    // Registro antigo (sem DAT_FALT): janela no dia do registro.
                    $temJust = true;
                    break;
                }
            }
            $tel = Texto::telefoneWhatsapp($r['TEL_RESP'] ?? '')
                ?: Texto::telefoneWhatsapp($r['WHATS'] ?? '')
                ?: Texto::telefoneWhatsapp($r['CEL_ALU'] ?? '')
                ?: Texto::telefoneWhatsapp($r['FON_ALU'] ?? '');
            $out[] = [
                'cod_alu' => $codAlu,
                'nome_aluno' => trim(Texto::doBanco($r['NOM_ALU'] ?? '')),
                'nome_responsavel' => trim(Texto::doBanco($r['NOM_PAI_ALU'] ?? '')),
                'telefone' => $tel,
                'curso' => Texto::doBanco($r['NOM_CUR'] ?? ''),
                'turma' => $turAtual,
                'status' => trim(Texto::doBanco($r['STATUS_MAT'] ?? '')),
                'matricula' => $mat,
                'faltas_seguidas' => $seguidas,
                'percentual_presenca' => $percentual,
                'aulas_previstas' => $previstas ?: null,
                'participacoes' => $participacoes,
                'tem_justificativa' => $temJust,
                'reposicoes' => $reposicoes,
                'media_notas' => $notas[$codAlu] ?? null,
                'turmas' => $turmas[$codAlu] ?? [],
            ];
        }
        return $out;
    }

    /**
     * Alunos "formandos": matrículas ativas com frequência >= $minPct (padrão 80%).
     * Reaproveita o MESMO cálculo da régua de faltantes (presenças+reposições ÷ aulas previstas),
     * só que a semente são os ATIVOS (não os ausentes do dia). Uma linha por matrícula.
     */
    public function formandos(array $statuses = [], float $minPct = 80.0, int $limite = 3000): array
    {
        $statuses = array_values(array_filter(array_map(fn($x) => trim((string)$x), $statuses), fn($x) => $x !== ''));
        if (!$statuses) {
            $statuses = ['Ativo'];
        }
        $hoje = date('Y-m-d');

        $sql = "SELECT DISTINCT m.COD_ALU, m.COD_MATRICULA AS COD_MATRICULA_PRES, '' AS COD_TUR,
                       a.NOM_ALU, a.NOM_PAI_ALU, a.WHATS, a.CEL_ALU, a.TEL_RESP, a.FON_ALU,
                       m.STATUS_MAT, m.NOM_CUR
                FROM s_cad_matricula m
                JOIN s_cad_aluno a ON a.COD_ALU = m.COD_ALU
                WHERE m.STATUS_MAT IN (" . implode(',', array_fill(0, count($statuses), '?')) . ")
                LIMIT " . (int)max(1, $limite);
        $seed = $this->db->todos($sql, $statuses);
        if (!$seed) {
            return [];
        }

        $todos = $this->indicadoresDeMatriculas($seed, $hoje);
        $out = [];
        foreach ($todos as $r) {
            $pct = $r['percentual_presenca'];
            if ($pct !== null && (float)$pct >= $minPct) {
                $out[] = $r;
            }
        }
        return $out;
    }

    /** Justificativas de falta (ocorrência 'Justificativa de falta') do aluno; marca se cobre a data. */
    public function justificativaDeFalta(string $codAlu, string $dataIso = '', int $diasJanela = 7): array
    {
        $rows = $this->db->todos(
            "SELECT DAT_OCO, DAT_FALT, OCO_OCO FROM s_cad_ocorrencia WHERE COD_ALU = ? AND STATUS_OCO = 'Justificativa de falta' ORDER BY COD_OCO DESC LIMIT 20",
            [$codAlu]
        );
        $data = Texto::dataIso($dataIso);
        $lista = [];
        $justificado = false;
        foreach ($rows as $r) {
            $datFalt = Texto::dataIso($r['DAT_FALT'] ?? '');
            $datOco = Texto::dataIso($r['DAT_OCO'] ?? '');
            $lista[] = [
                'data' => $datFalt ?: $datOco,
                'texto' => trim(strip_tags(str_replace(['<br>', '<br/>', '<br />'], ' ', Texto::doBanco($r['OCO_OCO'] ?? '')))),
            ];
            if ($data !== '' && !$justificado) {
                if ($datFalt !== '') {
                    // Registro novo: casa o DIA EXATO da falta (coluna DAT_FALT).
                    if ($datFalt === $data) { $justificado = true; }
                } elseif ($datOco !== '' && abs((strtotime($datOco) - strtotime($data)) / 86400) <= $diasJanela) {
                    // Registro antigo (sem DAT_FALT): janela no dia do registro.
                    $justificado = true;
                }
            }
        }
        return ['justificado' => $justificado, 'justificativas' => $lista];
    }

    /** Data (ISO) da falta mais recente do aluno (FAL_PRE='N'); '' se não houver. Base p/ DAT_FALT. */
    public function ultimaFalta(string $codAlu): string
    {
        $r = $this->db->um(
            "SELECT DAT_FAL FROM s_cad_pres_aluno WHERE COD_ALU = ? AND UPPER(FAL_PRE) = 'N' ORDER BY DAT_FAL DESC LIMIT 1",
            [$codAlu]
        );
        return $r ? Texto::dataIso($r['DAT_FAL']) : '';
    }

    /**
     * Carteira para a régua de cobrança: parcelas EM ABERTO filtradas por vencimento
     * (datas exatas OU intervalo de/ate, ISO AAAA-MM-DD) e, opcionalmente, pelo STATUS
     * da matrícula financeira da parcela (s_cad_matricula.STATUS_MAT). Já traz o contato.
     * Somente leitura.
     *
     * @param array{datas?:array<int,string>,de?:string,ate?:string,statuses?:array<int,string>} $opts
     * @return array<int,array<string,mixed>>
     */
    public function carteiraPorVencimento(array $opts): array
    {
        $datas = array_values(array_unique(array_filter(array_map(fn($d) => Texto::dataIso((string)$d) ?: (string)$d, (array)($opts['datas'] ?? [])))));
        $de = Texto::dataIso((string)($opts['de'] ?? ''));
        $ate = Texto::dataIso((string)($opts['ate'] ?? ''));
        $statuses = array_values(array_filter(array_map(fn($x) => trim((string)$x), (array)($opts['statuses'] ?? [])), fn($x) => $x !== ''));
        if (!$datas && !($de && $ate)) {
            return [];
        }

        $sql = "SELECT p.COD_PAR, p.COD_ALU, p.NUM_MATRICULA, p.VLR_PAR, p.DAT_VEN,
                       a.NOM_ALU, a.CPF_RES, a.NOM_PAI_ALU, a.WHATS, a.CEL_ALU, a.TEL_RESP, a.FON_ALU, a.EMAIL_ALU,
                       m.STATUS_MAT, m.NOM_CUR
                FROM s_cad_parcela p
                JOIN s_cad_aluno a ON a.COD_ALU = p.COD_ALU
                LEFT JOIN s_cad_matricula m ON m.COD_MATRICULA = p.NUM_MATRICULA
                WHERE (p.DAT_BAI IS NULL OR p.DAT_BAI = '')";
        $params = [];
        if ($statuses) {
            // STATUS_MAT costuma ter collation case-insensitive; IN cobre Ativo/ativo/ATIVO.
            $sql .= ' AND m.STATUS_MAT IN (' . implode(',', array_fill(0, count($statuses), '?')) . ')';
            $params = $statuses;
        }
        $rows = $this->db->todos($sql, $params);

        $out = [];
        foreach ($rows as $r) {
            $venc = Texto::dataIso($r['DAT_VEN']);
            if ($datas) {
                if (!in_array($venc, $datas, true)) {
                    continue;
                }
            } elseif ($venc === '' || $venc < $de || $venc > $ate) {
                continue;
            }
            $tel = Texto::telefoneWhatsapp($r['TEL_RESP'] ?? '')
                ?: Texto::telefoneWhatsapp($r['WHATS'] ?? '')
                ?: Texto::telefoneWhatsapp($r['CEL_ALU'] ?? '')
                ?: Texto::telefoneWhatsapp($r['FON_ALU'] ?? '');
            $out[] = [
                'cod_par' => (int)$r['COD_PAR'],
                'cod_alu' => (string)$r['COD_ALU'],
                'num_matricula' => (string)($r['NUM_MATRICULA'] ?? ''),
                'nome_aluno' => trim(Texto::doBanco($r['NOM_ALU'] ?? '')),
                'cpf_responsavel' => Texto::digitos($r['CPF_RES'] ?? ''),
                'nome_responsavel' => trim(Texto::doBanco($r['NOM_PAI_ALU'] ?? '')),
                'telefone' => $tel,
                'email' => trim(Texto::doBanco($r['EMAIL_ALU'] ?? '')),
                'vencimento' => $venc,
                'valor' => (int)Texto::centavos($r['VLR_PAR']),
                'status' => trim(Texto::doBanco($r['STATUS_MAT'] ?? '')),
                'curso' => trim(Texto::doBanco($r['NOM_CUR'] ?? '')),
            ];
        }
        return $out;
    }

    /**
     * Opções para lançar nota de um aluno: matrículas ativas e, em cada uma, os
     * módulos do curso (cadeia matrícula -> curso -> cronograma -> conteúdo),
     * espelhando controle_nota.php OP=1 e OP=2. Critérios são fixos no MULT.
     */
    public function notaOpcoes(string $codAlu): array
    {
        $mats = $this->db->todos(
            "SELECT COD_MATRICULA, NOM_CUR FROM s_cad_matricula WHERE COD_ALU = ? AND STATUS_MAT = 'Ativo'",
            [$codAlu]
        );
        $out = [];
        foreach ($mats as $m) {
            $nomCur = (string)($m['NOM_CUR'] ?? '');
            $cur = $nomCur !== '' ? $this->db->um('SELECT ID_CUR, NOM_CUR FROM s_cad_curso WHERE COD_CUR = ? LIMIT 1', [$nomCur]) : null;
            $out[] = [
                'cod_mat' => (string)$m['COD_MATRICULA'],
                // Nome amigável do curso quando a tabela de cursos tiver; senão o próprio campo da matrícula.
                'curso' => trim(Texto::doBanco($cur['NOM_CUR'] ?? '')) ?: trim(Texto::doBanco($nomCur)),
                'modulos' => $cur ? $this->modulosDoCronograma((string)$cur['ID_CUR']) : [],
            ];
        }
        return [
            'criterios' => self::CRITERIOS_NOTA,
            'matriculas' => $out,
        ];
    }

    /** Módulos do curso (nome -> COD do conteúdo), no modelo de cronograma. */
    private function modulosDoCronograma(string $idCur): array
    {
        $cron = $this->db->um('SELECT COD FROM s_cad_cronograma WHERE COD_CUR = ? LIMIT 1', [$idCur]);
        if (!$cron) {
            return [];
        }
        // Um COD representativo por módulo (MIN p/ determinismo); o MULT guarda esses COD em s_cad_nota.MODULO.
        $mods = $this->db->todos(
            'SELECT MIN(COD) AS COD, MODULO FROM s_cad_conteudo WHERE COD_CRON = ? GROUP BY MODULO ORDER BY MIN(COD)',
            [$cron['COD']]
        );
        return array_map(
            fn($x) => ['cod' => (string)$x['COD'], 'nome' => trim(Texto::doBanco($x['MODULO'] ?? ''))],
            $mods
        );
    }

    /** Lista as notas lançadas de um aluno, com critério e módulos já resolvidos (OP=5). */
    public function notas(string $codAlu, int $limite = 50): array
    {
        $limite = max(1, min($limite, 300));
        $rows = $this->db->todos(
            'SELECT COD, COD_MAT, CRIT_AVAL, VALOR, MODULO, DAT_LANC FROM s_cad_nota WHERE COD_ALU = ? ORDER BY DAT_LANC DESC, COD DESC LIMIT ' . $limite,
            [$codAlu]
        );
        $out = [];
        foreach ($rows as $n) {
            $out[] = [
                'cod' => (string)$n['COD'],
                'cod_mat' => (string)$n['COD_MAT'],
                'curso' => trim(Texto::doBanco($this->cursoDaMatricula((string)$n['COD_MAT']))),
                'criterio' => (string)$n['CRIT_AVAL'],
                'criterio_nome' => self::CRITERIOS_NOTA[$n['CRIT_AVAL']] ?? (string)$n['CRIT_AVAL'],
                'valor' => (float)str_replace(',', '.', (string)$n['VALOR']),
                'modulos' => $this->nomesDosModulos((string)($n['MODULO'] ?? '')),
                'data' => Texto::dataBr((string)($n['DAT_LANC'] ?? '')),
            ];
        }
        return $out;
    }

    /** Nome do curso de uma matrícula (para exibir na lista de notas). */
    private function cursoDaMatricula(string $codMat): string
    {
        $m = $this->db->um('SELECT NOM_CUR FROM s_cad_matricula WHERE COD_MATRICULA = ? LIMIT 1', [$codMat]);
        return (string)($m['NOM_CUR'] ?? '');
    }

    /** Resolve "22|32|17" em "Módulo A, Módulo B, …" via s_cad_conteudo (OP=5). */
    private function nomesDosModulos(string $pipe): string
    {
        $ids = array_values(array_filter(array_map('intval', explode('|', $pipe))));
        if (!$ids) {
            return '';
        }
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $rows = $this->db->todos("SELECT MODULO FROM s_cad_conteudo WHERE COD IN ($ph)", $ids);
        $nomes = array_map(fn($r) => trim(Texto::doBanco($r['MODULO'] ?? '')), $rows);
        return implode(', ', array_filter($nomes));
    }

    /**
     * Resumo agregado da unidade para o BI (snapshot diário). Reaproveita o
     * cálculo de frequência das matrículas ativas e devolve só números — payload
     * minúsculo, barato para o cron puxar 1x/dia. A frequência é capada a 100%
     * para neutralizar a contagem a mais de reposição (pendência 4d).
     */
    public function resumoBi(): array
    {
        $hoje = date('Y-m-d');
        $seed = $this->db->todos(
            "SELECT DISTINCT m.COD_ALU, m.COD_MATRICULA AS COD_MATRICULA_PRES, '' AS COD_TUR,
                    a.NOM_ALU, a.NOM_PAI_ALU, a.WHATS, a.CEL_ALU, a.TEL_RESP, a.FON_ALU,
                    m.STATUS_MAT, m.NOM_CUR
             FROM s_cad_matricula m
             JOIN s_cad_aluno a ON a.COD_ALU = m.COD_ALU
             WHERE m.STATUS_MAT = 'Ativo' LIMIT 5000"
        );
        $ativas = count($seed);
        $ind = $seed ? $this->indicadoresDeMatriculas($seed, $hoje) : [];
        $soma = 0.0;
        $com = 0;
        $form80 = 0;
        foreach ($ind as $r) {
            $p = $r['percentual_presenca'];
            if ($p === null) {
                continue;
            }
            $p = min((float)$p, 100.0);
            $soma += $p;
            $com++;
            if ($p >= 80.0) {
                $form80++;
            }
        }
        // Novas matrículas no mês corrente (DAT_MAT_ALU no formato aaaa/mm/dd;
        // normaliza '-' -> '/' por segurança). O dia não importa, só o prefixo aaaa/mm.
        $novas = (int)(($this->db->um(
            "SELECT COUNT(*) AS n FROM s_cad_matricula WHERE REPLACE(DAT_MAT_ALU, '-', '/') LIKE ?",
            [date('Y/m') . '/%']
        ) ?? [])['n'] ?? 0);

        return [
            'matriculas_ativas' => $ativas,
            'novas_mes' => $novas,
            'frequencia_media' => $com ? round($soma / $com, 1) : 0.0,
            'formandos_80' => $form80,
        ];
    }

    /**
     * Dados do BOLETIM MENSAL para TODAS as matrículas ativas, em UMA leitura batch
     * (nada de uma chamada por aluno — pesaria no cPanel). Por matrícula traz: contato,
     * curso, % de frequência acumulada (reusa indicadoresDeMatriculas), e DO MÊS pedido:
     * presenças/faltas e notas lançadas. O CRM agrupa por responsável e monta o texto.
     *
     * @param string $mes 'AAAA-MM' (o mês que fechou). Somente leitura.
     */
    public function boletimDoMes(string $mes, array $statuses = [], int $limite = 5000): array
    {
        if (!preg_match('/^\d{4}-\d{2}$/', $mes)) {
            $mes = date('Y-m');
        }
        $mesIni = $mes . '-01';
        $mesFim = date('Y-m-t', strtotime($mesIni));
        $statuses = array_values(array_filter(array_map(fn($x) => trim((string)$x), $statuses), fn($x) => $x !== ''));
        if (!$statuses) {
            $statuses = ['Ativo'];
        }
        $hoje = date('Y-m-d');

        $sql = "SELECT DISTINCT m.COD_ALU, m.COD_MATRICULA AS COD_MATRICULA_PRES, '' AS COD_TUR,
                       a.NOM_ALU, a.NOM_PAI_ALU, a.WHATS, a.CEL_ALU, a.TEL_RESP, a.FON_ALU,
                       m.STATUS_MAT, m.NOM_CUR
                FROM s_cad_matricula m
                JOIN s_cad_aluno a ON a.COD_ALU = m.COD_ALU
                WHERE m.STATUS_MAT IN (" . implode(',', array_fill(0, count($statuses), '?')) . ")
                LIMIT " . (int)max(1, $limite);
        $seed = $this->db->todos($sql, $statuses);
        if (!$seed) {
            return ['mes' => $mes, 'alunos' => []];
        }

        $ind = $this->indicadoresDeMatriculas($seed, $hoje);
        $codAlus = array_values(array_unique(array_map(fn($r) => (string)$r['COD_ALU'], $seed)));

        $presMes = [];   // [alu|mat] => ['p'=>int,'f'=>int]
        $notasRaw = [];  // [alu] => [ ['crit'=>, 'valor'=>, 'modulo'=>pipe, 'data'=>] ]
        $codsMod = [];   // COD de conteúdo a resolver (nome do módulo)
        for ($i = 0; $i < count($codAlus); $i += 200) {
            $slice = array_slice($codAlus, $i, 200);
            $ph = implode(',', array_fill(0, count($slice), '?'));
            $pp = array_merge($slice, [$mesIni, $mesFim]);
            foreach ($this->db->todos("SELECT COD_ALU, COD_MATRICULA_PRES, FAL_PRE, COUNT(*) n FROM s_cad_pres_aluno WHERE COD_ALU IN ($ph) AND DAT_FAL >= ? AND DAT_FAL <= ? GROUP BY COD_ALU, COD_MATRICULA_PRES, FAL_PRE", $pp) as $r) {
                $k = (string)$r['COD_ALU'] . '|' . (string)($r['COD_MATRICULA_PRES'] ?? '');
                if (!isset($presMes[$k])) { $presMes[$k] = ['p' => 0, 'f' => 0]; }
                $v = strtoupper((string)$r['FAL_PRE']);
                if ($v === 'S') { $presMes[$k]['p'] += (int)$r['n']; }
                elseif ($v === 'N') { $presMes[$k]['f'] += (int)$r['n']; }
            }
            foreach ($this->db->todos("SELECT COD_ALU, CRIT_AVAL, VALOR, MODULO, DAT_LANC FROM s_cad_nota WHERE COD_ALU IN ($ph) AND DAT_LANC >= ? AND DAT_LANC <= ? ORDER BY DAT_LANC", $pp) as $r) {
                $a = (string)$r['COD_ALU'];
                $notasRaw[$a][] = [
                    'crit' => (string)$r['CRIT_AVAL'],
                    'valor' => (float)str_replace(',', '.', (string)$r['VALOR']),
                    'modulo' => (string)($r['MODULO'] ?? ''),
                    'data' => Texto::dataBr((string)($r['DAT_LANC'] ?? '')),
                ];
                foreach (explode('|', (string)$r['MODULO']) as $c) { $c = (int)$c; if ($c > 0) { $codsMod[$c] = true; } }
            }
        }

        // Resolve TODOS os nomes de módulo numa tacada (não por nota).
        $mapMod = [];
        if ($codsMod) {
            $ids = array_keys($codsMod);
            for ($j = 0; $j < count($ids); $j += 500) {
                $sl = array_slice($ids, $j, 500);
                $ph2 = implode(',', array_fill(0, count($sl), '?'));
                foreach ($this->db->todos("SELECT COD, MODULO FROM s_cad_conteudo WHERE COD IN ($ph2)", $sl) as $r) {
                    $mapMod[(int)$r['COD']] = trim(Texto::doBanco($r['MODULO'] ?? ''));
                }
            }
        }
        $nomeMods = function (string $pipe) use ($mapMod): string {
            $ns = [];
            foreach (explode('|', $pipe) as $c) { $c = (int)$c; if ($c > 0 && isset($mapMod[$c])) { $ns[] = $mapMod[$c]; } }
            return implode(', ', array_filter($ns));
        };

        $out = [];
        foreach ($ind as $r) {
            $k = (string)$r['cod_alu'] . '|' . (string)($r['matricula'] ?? '');
            $pm = $presMes[$k] ?? ['p' => 0, 'f' => 0];
            $notas = array_map(fn($n) => [
                'criterio' => self::CRITERIOS_NOTA[$n['crit']] ?? $n['crit'],
                'valor' => $n['valor'],
                'modulos' => $nomeMods($n['modulo']),
                'data' => $n['data'],
            ], $notasRaw[(string)$r['cod_alu']] ?? []);
            $out[] = [
                'cod_alu' => $r['cod_alu'],
                'nome_aluno' => $r['nome_aluno'],
                'nome_responsavel' => $r['nome_responsavel'],
                'telefone' => $r['telefone'],
                'curso' => $r['curso'],
                'percentual_presenca' => $r['percentual_presenca'],
                'presencas_mes' => $pm['p'],
                'faltas_mes' => $pm['f'],
                'notas_mes' => $notas,
            ];
        }
        return ['mes' => $mes, 'alunos' => $out];
    }

    /** Dados da unidade (tabela franquia) para o carnê. */
    public function unidade(): array
    {
        $f = $this->db->um('SELECT Empresa, razao_social, CNPJ_EMP FROM franquia LIMIT 1') ?? [];
        return [
            'nome' => mb_strtoupper(trim(Texto::doBanco($f['Empresa'] ?? ''))),
            'razao_social' => trim(Texto::doBanco($f['razao_social'] ?? '')),
            'cnpj' => Texto::digitos($f['CNPJ_EMP'] ?? ''),
        ];
    }
}
