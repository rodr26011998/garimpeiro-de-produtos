// Garimpeiro de Produtos (agente3d): página simples que conversa com a API rodando no PC (ver docs/web.md).
// Sem prompt()/confirm(): o navegador embutido do VS Code não mostra essas janelas.
// Todo texto vindo da API entra com textContent, nunca como HTML.

const $ = (id) => document.getElementById(id);
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
// ?servidor=https://... no link preenche o endereço da API (muda a cada reinício do túnel).
const SERVIDOR_LINK = new URLSearchParams(location.search).get("servidor");
if (SERVIDOR_LINK && /^https?:\/\//.test(SERVIDOR_LINK)) localStorage.setItem("api", SERVIDOR_LINK.replace(/\/+$/, ""));
let api = localStorage.getItem("api") || (LOCAL ? "http://127.0.0.1:8000" : "");
let token = localStorage.getItem("token") || "";
let timer = null;
let produtos = [];
let selecionado = null; // id do produto aberto no painel
let estado = null;
let pendente = null; // ação que espera a confirmação de gasto
const fotos = {}; // id -> { versao, url } (a foto precisa do token, então vem por fetch)

const STATUS_PEDIDO = {
  fila: ["na fila", "secondary"], rodando: ["rodando", "primary"], concluido: ["concluído", "success"],
  erro: ["erro", "danger"], recusado: ["recusado", "danger"], interrompido: ["interrompido", "warning"],
};
const VENDA = {
  permitida: ["pode vender", "success"], proibida: ["não pode vender", "danger"], verificar: ["conferir licença", "warning"],
};
const MARKET = { mercado_livre: "Mercado Livre", shopee: "Shopee" };

// --- utilidades -------------------------------------------------------------
function avisar(texto, tipo = "danger") {
  const m = $("mensagem");
  m.hidden = !texto;
  m.textContent = texto || "";
  m.className = `alert alert-${tipo} py-2`;
}
async function chamar(caminho, opcoes = {}) {
  let resp;
  try {
    resp = await fetch(api + caminho, {
      ...opcoes,
      headers: { "Content-Type": "application/json", ...opcoes.headers, Authorization: "Bearer " + token },
    });
  } catch {
    throw new Error("Não consegui falar com o servidor. Ele está ligado? O endereço está certo?");
  }
  if (resp.status === 401 && caminho !== "/api/login") { sair(); throw new Error("Sessão expirada. Entre de novo."); }
  if (!resp.ok) {
    const erro = await resp.json().catch(() => ({}));
    throw new Error(typeof erro.detail === "string" ? erro.detail : `Erro ${resp.status}`);
  }
  return resp;
}
const json = (caminho, opcoes) => chamar(caminho, opcoes).then((r) => r.json());
const postar = (caminho, corpo) => json(caminho, { method: "POST", body: JSON.stringify(corpo) });

function el(tag, texto, classe) {
  const e = document.createElement(tag);
  if (texto != null) e.textContent = texto;
  if (classe) e.className = classe;
  return e;
}
const badge = (texto, cor) => el("span", texto, `badge text-bg-${cor}`);
const reais = (v) => "R$ " + Number(v).toFixed(2).replace(".", ",");
const comErro = (fn) => (ev) => { ev?.preventDefault?.(); fn(ev).catch((e) => avisar(e.message)); };

// Põe a foto do produto num <img>; sem foto, o ícone apagado.
function mostrarFoto(img, p) {
  if (!p.foto) { img.src = "icone.svg"; img.classList.add("sem-foto"); return; }
  img.classList.remove("sem-foto");
  const cache = fotos[p.id];
  if (cache && cache.versao === p.foto) { img.src = cache.url; return; }
  img.src = "icone.svg";
  chamar(`/api/produtos/${p.id}/foto`).then((r) => r.blob()).then((blob) => {
    if (fotos[p.id]) URL.revokeObjectURL(fotos[p.id].url);
    fotos[p.id] = { versao: p.foto, url: URL.createObjectURL(blob) };
    document.querySelectorAll(`img[data-foto="${p.id}"]`).forEach((i) => { i.src = fotos[p.id].url; });
  }).catch(() => {});
}

function situacaoFicha(p) {
  if (p.pedido_ativo) return ["gerando…", "primary"];
  if (p.tem_pdf) return ["pronta", "success"];
  if (p.status === "descartada") return ["descartado", "secondary"];
  return ["não gerada", "secondary"];
}
// centavos -> "R$ 20,00"
const brl = (c) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const cobra = () => Boolean(estado && estado.cobranca && estado.cobranca.ligada);
function precoAcao(tipo, n = 1) {
  const c = estado.cobranca;
  return tipo === "garimpo" ? c.produto_garimpo_centavos * n : c.ficha_centavos;
}

function precoTexto(p) {
  if (p.precos.length) return p.precos.map((x) => `${MARKET[x.marketplace] || x.marketplace} ${reais(x.preco)}`).join(" · ");
  return p.tem_pdf ? "falta peso e tempo" : "–";
}

// --- telas ------------------------------------------------------------------
function mostrar(logado) {
  $("tela-login").hidden = logado;
  $("tela-app").hidden = !logado;
  $("usuario").hidden = !logado;
  clearTimeout(timer);
  if (logado) ciclo();
}

function sair() {
  if (token) fetch(api + "/api/logout", { method: "POST", headers: { Authorization: "Bearer " + token } }).catch(() => {});
  token = "";
  localStorage.removeItem("token");
  selecionado = null;
  mostrar(false);
}

// Atualiza a cada 4 s enquanto há pedido na fila ou rodando; senão, a cada 15 s.
let ocupado = false;
async function ciclo() {
  await atualizar();
  if (!$("tela-app").hidden) timer = setTimeout(ciclo, ocupado ? 4000 : 15000);
}

async function atualizar() {
  try {
    const [e, lista, pedidos] = await Promise.all([json("/api/estado"), json("/api/produtos"), json("/api/pedidos")]);
    estado = e;
    produtos = lista;
    $("nome").textContent = e.nome;
    $("g-qtd").max = e.max_produtos_garimpo;
    desenharSaldo();
    desenharBloqueio();
    desenharFontes(e.fontes || []);
    desenharProdutos();
    desenharPainel();
    desenharPedidos(pedidos);
    ocupado = pedidos.some((p) => p.status === "fila" || p.status === "rodando");
  } catch (err) { avisar(err.message); }
}

// [web] liberar_gasto = false: o que gasta crédito fica desligado (a API também recusa)
// "usa em média US$ 1,12 de crédito (estimativa)" ou "(média de 3 fichas)"
function mediaFicha() {
  const m = estado.media_ficha;
  if (!m || m.usd == null) return "";
  const usd = m.usd.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fonte = m.estimada ? "estimativa" : `média de ${m.fichas} ficha${m.fichas === 1 ? "" : "s"}`;
  return `usa em média US$ ${usd} de crédito (${fonte})`;
}

function desenharBloqueio() {
  const livre = estado.liberar_gasto !== false;
  const media = mediaFicha();
  const aviso = "desligado por enquanto: gasta crédito";
  $("custo-gerar").textContent = media ? `gasta ${media.replace("usa ", "")}` : "gasta crédito: ~US$ 2 a 3";
  $("bt-gerar").disabled = !livre;
  $("form-garimpo").querySelector("button").disabled = !livre;
  $("g-qtd").disabled = !livre;
  if (cobra()) {
    $("custo-gerar").textContent = `custa ${brl(precoAcao("produto"))} do seu saldo` + (media ? ` · ${media}` : "");
  }
  if (!livre) {
    $("custo-gerar").textContent = aviso + (media ? ` · cada ficha ${media}` : "");
    $("custo-garimpo").textContent = aviso;
  }
  return livre;
}

function desenharSaldo() {
  const ligada = cobra();
  $("saldo").hidden = !ligada;
  if (!ligada) {
    $("topo-saldo").textContent = `gasto hoje US$ ${estado.gasto_hoje_usd.toFixed(2)}`;
    return;
  }
  const c = estado.cobranca;
  $("topo-saldo").textContent = `saldo ${brl(c.saldo_centavos)}`;
  $("saldo-valor").textContent = brl(c.saldo_centavos);
  $("saldo-precos").replaceChildren(
    el("div", `Ficha de impressão: ${brl(c.ficha_centavos)}`),
    el("div", `Garimpo: ${brl(c.produto_garimpo_centavos)} por produto`),
    el("div", "Peso e tempo, cadastro e foto: grátis"),
  );
  $("saldo-recarga").textContent = c.como_recarregar || "fale com o Rodrigo.";
  // quantas fichas o saldo paga: é o que diz quando recarregar
  const rende = c.ficha_centavos > 0 ? Math.floor(c.saldo_centavos / c.ficha_centavos) : 0;
  const media = mediaFicha();
  $("saldo-rende").textContent = (rende === 0
    ? `Seu saldo não paga uma ficha (${brl(c.ficha_centavos)}). Recarregue antes de gerar a próxima.`
    : `Seu saldo paga ${rende} ficha${rende === 1 ? "" : "s"} de ${brl(c.ficha_centavos)}.`)
    + (media ? ` Cada ficha ${media}.` : "");
  $("saldo-rende").className = `small mb-1 mt-2 ${rende === 0 ? "text-warning" : ""}`;
  const ul = $("extrato");
  ul.replaceChildren();
  if (!c.movimentos.length) ul.append(el("li", "Nenhuma movimentação ainda.", "text-secondary"));
  for (const m of c.movimentos) {
    const li = el("li", null, "d-flex justify-content-between gap-2 border-bottom py-1");
    const quando = new Date(m.em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    const esq = el("span");
    esq.append(el("span", quando + " ", "text-secondary"), el("span", m.motivo));
    const valor = el("span", (m.valor_centavos > 0 ? "+" : "") + brl(m.valor_centavos),
      `text-nowrap ${m.valor_centavos > 0 ? "text-success" : ""}`);
    li.append(esq, valor);
    ul.append(li);
  }
  atualizarCustoGarimpo();
}

function atualizarCustoGarimpo() {
  if (!cobra()) return;
  const n = Math.max(1, Number($("g-qtd").value) || 1);
  const total = precoAcao("garimpo", n);
  $("custo-garimpo").textContent = n > 1
    ? `custa ${brl(total)} do seu saldo (${brl(precoAcao("garimpo"))} por produto)`
    : `custa ${brl(total)} do seu saldo`;
}
$("g-qtd").oninput = atualizarCustoGarimpo;

function desenharFontes(fontes) {
  const ul = $("fontes");
  ul.replaceChildren();
  for (const f of fontes) {
    const li = el("li", null, "mb-1");
    li.append(badge(f.ativa ? "ligada" : "desligada", f.ativa ? "success" : "secondary"), " ",
      el("span", f.nome, "fw-semibold"), el("span", " — " + f.traz, "text-secondary"));
    if (f.situacao !== "ligada") li.append(el("div", f.situacao, "text-secondary fst-italic ms-5"));
    ul.append(li);
  }
}

function desenharProdutos() {
  const corpo = $("produtos");
  corpo.replaceChildren();
  if (!produtos.length) {
    const td = el("td", "Nenhum produto no banco ainda. Cadastre um (seção 2) ou garimpe (seção 3).", "text-secondary");
    td.colSpan = 4;
    const tr = el("tr");
    tr.append(td);
    corpo.append(tr);
  }
  for (const p of produtos) {
    const tr = el("tr", null, p.id === selecionado ? "table-active" : "");
    const tdFoto = el("td");
    const mini = el("img", null, "foto-mini rounded border");
    mini.alt = "";
    mini.dataset.foto = p.id;
    mostrarFoto(mini, p);
    tdFoto.append(mini);
    const nome = el("td");
    nome.append(el("div", p.produto), el("div", `código ${p.codigo}`, "small text-secondary"));
    // no celular a coluna de preço some e o preço vai para baixo do nome
    if (p.precos.length) nome.append(el("div", precoTexto(p), "small d-sm-none"));
    const ficha = el("td");
    ficha.append(badge(...situacaoFicha(p)));
    const preco = el("td", precoTexto(p), `d-none d-sm-table-cell ${p.precos.length ? "" : "text-secondary small"}`);
    tr.append(tdFoto, nome, ficha, preco);
    tr.onclick = () => { selecionado = p.id; desenharProdutos(); desenharPainel(); $("painel").scrollIntoView({ behavior: "smooth" }); };
    corpo.append(tr);
  }
}

function desenharPainel() {
  const p = produtos.find((x) => x.id === selecionado);
  $("painel").hidden = !p;
  if (!p) return;
  $("pn-titulo").textContent = p.produto;
  $("pn-foto").dataset.foto = p.id;
  mostrarFoto($("pn-foto"), p);

  const dados = $("pn-dados");
  dados.replaceChildren();
  const linha = (rotulo, valor) => {
    dados.append(el("dt", rotulo, "col-sm-3 text-secondary fw-normal"));
    const dd = el("dd", null, "col-sm-9 mb-1");
    if (valor instanceof Node) dd.append(valor); else dd.textContent = valor ?? "–";
    dados.append(dd);
  };
  if (p.descricao) linha("O que é", p.descricao);
  linha("Ficha", badge(...situacaoFicha(p)));
  if (p.motivo_descarte) linha("Descartado por", p.motivo_descarte);
  linha("Procura no Brasil", p.demanda == null ? "ainda não medida" : `${p.demanda}/100 · concorrência ${p.concorrencia}`);
  linha("Preço no mercado", p.preco_mediano ? `${reais(p.preco_mediano)} (mediano)` : "–");
  linha("Modelo 3D", p.modelo);
  linha("Licença", p.venda ? badge(...VENDA[p.venda]) : "–");
  linha("Preço sugerido", precoTexto(p));

  $("pn-baixar").hidden = !p.tem_pdf;
  $("form-medir").hidden = !p.tem_pdf || p.pedido_ativo;
  $("pn-gerar").hidden = p.tem_pdf || p.pedido_ativo;
}

// --- etapas do fluxo, lidas do log do pedido ----------------------------------
// Cada etapa: [nome, para que serve]. A ordem é a do fluxo (docs/mvp.md).
const ETAPAS_PRODUTO = [
  ["Termômetro Brasil", "mede a procura e os preços dos concorrentes no Mercado Livre e na Shopee"],
  ["Caçador de modelos 3D", "procura o arquivo 3D e confere a licença de venda"],
  ["Custo e preço", "calcula filamento, tempo de máquina, taxas e o preço com margem"],
  ["Anúncio", "escreve título, descrição e avisos para publicar"],
  ["Ficha de impressão", "monta o PDF com tudo"],
];
const ETAPAS_MEDIR = [
  ["Peso e tempo", "registra a medição real de uma unidade"],
  ["Custo e preço", "recalcula com os números reais"],
  ["Ficha de impressão", "atualiza o PDF"],
];
const RADAR = ["Radar", "procura produtos impressos em 3D em alta no exterior"];
const ICONE = { feito: "✓", rodando: "●", aguardando: "○", descartado: "✕", erro: "✕", pulado: "–" };
const COR = { feito: "text-success", rodando: "text-primary", aguardando: "text-secondary",
  descartado: "text-danger", erro: "text-danger", pulado: "text-secondary" };

const novaEtapa = ([nome, ajuda]) => ({ nome, ajuda, estado: "aguardando", detalhe: "" });

// Lê o log e devolve { radar, produtos: [{ nome, etapas }] }.
function lerEtapas(pedido) {
  const linhas = (pedido.log || "").split("\n").map((l) => l.trim());
  const ativo = pedido.status === "rodando" || pedido.status === "fila";

  if (pedido.tipo === "medir") {
    const etapas = ETAPAS_MEDIR.map(novaEtapa);
    const ok = linhas.some((l) => l.startsWith("[ok]"));
    const pdf = linhas.find((l) => l.startsWith("PDF atualizado"));
    if (ok) { etapas[0].estado = "feito"; etapas[1].estado = "feito"; }
    if (pdf) etapas[2].estado = "feito";
    else if (ok && !ativo) { etapas[2].estado = "pulado"; etapas[2].detalhe = "o produto ainda não tinha ficha"; }
    fecharComFalha(etapas, pedido, ativo);
    return { radar: null, produtos: [{ nome: null, etapas }] };
  }

  const radar = pedido.tipo === "garimpo" ? novaEtapa(RADAR) : null;
  const produtos = [];
  const precos = lerPrecosFinais(linhas);
  let atual = null;
  const etapa = (i) => atual.etapas[i];
  const marcar = (i, estado, detalhe) => { etapa(i).estado = estado; if (detalhe) etapa(i).detalhe = detalhe; };

  for (const l of linhas) {
    let m;
    if (radar && l.startsWith("Radar: pesquisando")) radar.estado = "rodando";
    else if (radar && (m = l.match(/^Radar: (\d+) nova\(s\), (\d+) atualizada/))) {
      radar.estado = "feito";
      radar.detalhe = `${m[1]} produto(s) novo(s), ${m[2]} já conhecido(s)`;
    } else if ((m = l.match(/^\[(\d+)\] (.+?) \(força/))) {
      atual = { nome: m[2], etapas: ETAPAS_PRODUTO.map(novaEtapa) };
      produtos.push(atual);
    } else if (!atual) continue;
    else if (l === "Termômetro Brasil...") marcar(0, "rodando");
    else if ((m = l.match(/^demanda (\d+)\/100, concorrência (\w+), (\d+) anúncios, mediano R\$ ([\d.,-]+)/))) {
      const preco = m[4] === "-" ? "sem preço" : `mediano ${reais(m[4])}`;
      const conc = { media: "média" }[m[2]] || m[2];
      marcar(0, "feito", `procura ${m[1]}/100 · concorrência ${conc} · ${m[3]} anúncios · ${preco}`);
    } else if (l === "Caçador de modelos 3D...") marcar(1, "rodando");
    else if ((m = l.match(/^modelo: (.+) \(([\w-]+)\)$/))) {
      if (etapa(0).estado !== "feito") marcar(0, "feito", "já medido antes");
      marcar(1, "feito", `${m[1]} · licença ${m[2]}`);
      marcar(2, "feito", precos[atual.nome] || "");
    } else if (l.startsWith("ATENÇÃO: o modelo exige licença")) etapa(1).detalhe += " · precisa comprar a licença antes de vender";
    else if (l === "Anúncio...") { marcar(2, "feito"); marcar(3, "rodando"); }
    else if (l.startsWith("concluído:")) {
      atual.etapas.forEach((e, i) => { if (i < 4 && e.estado !== "feito") e.estado = "feito"; });
      marcar(4, "feito", "pronta para baixar em \"1. Seus produtos\"");
    } else if ((m = l.match(/^descartado: (.+)/))) {
      const i = atual.etapas.findIndex((e) => e.estado === "rodando");
      // procura baixa é decisão do Termômetro, mesmo que ele já tenha terminado
      const onde = m[1].startsWith("demanda baixa") ? 0
        : i >= 0 ? i : atual.etapas.findIndex((e) => e.estado === "aguardando");
      if (onde >= 0) marcar(onde, "descartado", m[1]);
      atual.etapas.forEach((e, j) => { if (j > onde && e.estado === "aguardando") e.estado = "pulado"; });
    }
  }
  for (const p of produtos) fecharComFalha(p.etapas, pedido, ativo);
  if (radar) fecharComFalha([radar], pedido, ativo);
  if (!produtos.length && pedido.tipo === "produto") produtos.push({ nome: null, etapas: ETAPAS_PRODUTO.map(novaEtapa) });
  return { radar, produtos };
}

// Preços do resumo final ("- produto" seguido de "mercado_livre R$ ...").
function lerPrecosFinais(linhas) {
  const precos = {};
  for (let i = 0; i < linhas.length - 1; i++) {
    if (linhas[i].startsWith("- ") && /R\$|custo pendente/.test(linhas[i + 1])) {
      precos[linhas[i].slice(2)] = linhas[i + 1]
        .replace(/mercado_livre/g, "Mercado Livre").replace(/shopee/g, "Shopee")
        .replace("custo pendente (sem peso/tempo)", "pendente: falta peso e tempo reais")
        .replace(/R\$ (\d+)\.(\d{2})/g, "R$ $1,$2");
    }
  }
  return precos;
}

// Pedido que terminou com erro: a etapa que estava rodando vira erro, as seguintes ficam puladas.
function fecharComFalha(etapas, pedido, ativo) {
  if (ativo) return;
  const falhou = pedido.status === "erro" || pedido.status === "interrompido";
  for (const e of etapas) {
    if (e.estado === "rodando") {
      e.estado = falhou ? "erro" : "feito";
      if (falhou) e.detalhe = motivoCurto(pedido);
    } else if (e.estado === "aguardando" && falhou) e.estado = "pulado";
  }
}
function motivoCurto(pedido) {
  const log = pedido.log || "";
  if (/credit balance is too low/i.test(log)) return "sem crédito na Anthropic";
  const m = log.match(/execução interrompida: ([^\n]{0,120})/i);
  if (m) return m[1];
  if (pedido.status === "interrompido") return pedido.motivo || "pedido interrompido";
  return pedido.motivo || "falhou";
}

function listaEtapas(etapas) {
  const ol = el("ol", null, "etapas list-unstyled small mb-1");
  for (const e of etapas) {
    const li = el("li");
    li.title = e.ajuda;
    li.append(el("span", ICONE[e.estado], `icone ${COR[e.estado]}`), el("span", e.nome, e.estado === "rodando" ? "fw-semibold" : ""));
    if (e.estado === "rodando") li.append(el("span", " em andamento…", "text-primary"));
    if (e.detalhe) li.append(el("span", " — " + e.detalhe, e.estado === "descartado" || e.estado === "erro" ? "text-danger" : "text-secondary"));
    ol.append(li);
  }
  return ol;
}

function desenharPedidos(lista) {
  const ul = $("pedidos");
  ul.replaceChildren();
  if (!lista.length) ul.append(el("li", "Nenhum pedido ainda.", "list-group-item text-secondary px-0"));
  for (const p of lista) {
    const li = el("li", null, "list-group-item px-0");
    const [rotulo, cor] = STATUS_PEDIDO[p.status];
    const topo = el("div", null, "d-flex justify-content-between align-items-start gap-2 text-break");
    topo.append(el("span", p.descricao, "fw-semibold"), badge(rotulo, cor));
    const quando = new Date(p.criado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    let custo = p.custo_usd != null ? ` · crédito usado US$ ${p.custo_usd.toFixed(2)}` : "";
    if (p.cobrado_centavos) custo += ` · ${brl(p.cobrado_centavos)} do saldo${p.estornado ? " (devolvido)" : ""}`;
    li.append(topo, el("div", `${p.usuario} · ${quando}${custo}`, "small text-secondary mb-2"));
    if (p.status === "recusado" && p.motivo) li.append(el("div", p.motivo, "small text-danger"));

    if (p.status !== "recusado") {
      const { radar, produtos: itens } = lerEtapas(p);
      if (radar) li.append(listaEtapas([radar]));
      for (const item of itens) {
        if (item.nome) li.append(el("div", item.nome, "small fw-semibold mt-2"));
        li.append(listaEtapas(item.etapas));
      }
      if (radar && radar.estado === "feito" && !itens.length && p.status !== "rodando") {
        li.append(el("div", "Nenhum produto chegou às etapas seguintes.", "small text-secondary"));
      }
    }
    if (p.log) {
      const det = el("details", null, "small mt-1");
      det.append(el("summary", "ver o log completo"), el("pre", p.log));
      li.append(det);
    }
    ul.append(li);
  }
}

// --- confirmação de gasto (na própria página) -------------------------------
// Com cobrança: mostra preço e saldo; sem saldo, nem oferece confirmar.
function confirmarGasto(texto, acao, preco) {
  let extra = estado ? ` Gasto de hoje: US$ ${estado.gasto_hoje_usd.toFixed(2)} de ${estado.teto_diario_usd.toFixed(2)}.` : "";
  if (cobra()) {
    const saldo = estado.cobranca.saldo_centavos;
    if (saldo < preco) {
      avisar(`Saldo insuficiente: você tem ${brl(saldo)} e isso custa ${brl(preco)}. ${estado.cobranca.como_recarregar}`, "warning");
      $("saldo").scrollIntoView({ behavior: "smooth" });
      return;
    }
    extra = ` Custa ${brl(preco)}: seu saldo vai de ${brl(saldo)} para ${brl(saldo - preco)}.`;
  }
  $("cf-texto").textContent = texto + extra;
  pendente = acao;
  $("confirmar").hidden = false;
  $("cf-sim").focus();
}
$("cf-nao").onclick = () => { pendente = null; $("confirmar").hidden = true; };
$("cf-sim").onclick = comErro(async () => {
  const acao = pendente;
  pendente = null;
  $("confirmar").hidden = true;
  if (acao) await acao();
});

async function pedir(corpo, sucesso) {
  await postar("/api/pedidos", corpo);
  avisar(sucesso, "success");
  await atualizar();
}

// --- ações ------------------------------------------------------------------
$("bt-gerar").onclick = () => {
  const p = produtos.find((x) => x.id === selecionado);
  if (!p) return;
  const texto = cobra()
    ? `Gerar a ficha de impressão de "${p.produto}" (5 a 15 minutos).`
    : `Gerar a ficha de impressão de "${p.produto}" gasta cerca de US$ 2 a 3 de crédito.`;
  confirmarGasto(texto,
    () => pedir({ tipo: "produto", produto_id: p.id }, "Pedido na fila. Acompanhe em \"4. Andamento\"."),
    cobra() ? precoAcao("produto") : 0);
};

$("bt-baixar").onclick = comErro(async () => {
  const p = produtos.find((x) => x.id === selecionado);
  const blob = await (await chamar(`/api/produtos/${p.id}/pdf`)).blob();
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${p.codigo}-ficha-impressao.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$("form-medir").onsubmit = comErro(async (ev) => {
  const p = produtos.find((x) => x.id === selecionado);
  await pedir(
    { tipo: "medir", produto_id: p.id, gramas: $("m-gramas").value, horas: $("m-horas").value },
    "Recalculando. O preço novo aparece em alguns segundos.",
  );
  ev.target.reset();
  setTimeout(atualizar, 4000);
});

$("pn-arquivo").onchange = comErro(async (ev) => {
  const arquivo = ev.target.files[0];
  ev.target.value = "";
  if (!arquivo) return;
  if (arquivo.size > 5 * 1024 * 1024) throw new Error("A foto passa de 5 MB. Reduza e tente de novo.");
  avisar("Enviando a foto…", "info");
  await chamar(`/api/produtos/${selecionado}/foto`, {
    method: "POST", body: arquivo, headers: { "Content-Type": arquivo.type },
  });
  avisar("Foto salva.", "success");
  await atualizar();
});

$("pn-fechar").onclick = () => { selecionado = null; desenharProdutos(); desenharPainel(); };

$("form-login").onsubmit = comErro(async () => {
  api = $("api").value.trim().replace(/\/+$/, "");
  localStorage.setItem("api", api);
  const r = await postar("/api/login", { login: $("login").value, senha: $("senha").value });
  token = r.token;
  localStorage.setItem("token", token);
  $("senha").value = "";
  avisar("");
  mostrar(true);
});

$("form-produto").onsubmit = comErro(async (ev) => {
  const novo = await postar("/api/produtos", {
    produto: $("p-nome").value,
    descricao: $("p-descricao").value,
    palavras_chave: $("p-palavras").value.split(",").map((s) => s.trim()).filter(Boolean),
  });
  ev.target.reset();
  selecionado = novo.id;
  avisar("Produto cadastrado. Ele está aberto acima: use \"Gerar ficha de impressão\".", "success");
  await atualizar();
  $("painel").scrollIntoView({ behavior: "smooth" });
});

$("form-garimpo").onsubmit = comErro(async () => {
  const n = Number($("g-qtd").value);
  const texto = cobra()
    ? `Garimpar ${n} produto(s) (10 a 30 minutos).`
    : `Garimpar ${n} produto(s) gasta cerca de US$ 3 a 10 de crédito e leva de 10 a 30 minutos.`;
  confirmarGasto(texto,
    () => pedir({ tipo: "garimpo", produtos: n }, "Garimpo na fila. Acompanhe em \"4. Andamento\"."),
    cobra() ? precoAcao("garimpo", n) : 0);
});

$("sair").onclick = sair;
$("api").value = api;
mostrar(Boolean(token && api));
