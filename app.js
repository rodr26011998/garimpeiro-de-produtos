// Garimpeiro de Produtos (agente3d): página simples que conversa com a API (Render ou este PC; ver docs/web.md).
// Sem prompt()/confirm(): o navegador embutido do VS Code não mostra essas janelas.
// Todo texto vindo da API entra com textContent, nunca como HTML.

const $ = (id) => document.getElementById(id);
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
// Endereço da API (D28, docs/web.md): vem de servidor.json, publicado junto com a página
// (`agente3d no-ar` atualiza a cada túnel novo; no Render é fixo). Ninguém digita nada, e
// só quem escreve no repositório da página decide para onde vão a senha e o token; o link
// ?servidor= saiu por isso (D27). O campo "Servidor" só aparece no teste local ou se o
// arquivo faltar.
const ENDERECO_VALIDO = /^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/i;
let api = LOCAL ? localStorage.getItem("api") || "http://127.0.0.1:8000" : "";
let token = localStorage.getItem("token") || "";
let foraDoAr = false; // a última chamada não achou o servidor
let timer = null;
let produtos = [];
let pedidos = [];
let selecionado = null; // id do produto aberto (#produto/<id>)
let aba = "produtos"; // produtos | buscar | andamento
let filtro = "ativos";
let estado = null;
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
  // Aviso de sucesso some sozinho; erro fica até a próxima ação.
  if (texto && tipo !== "danger") setTimeout(() => { if (m.textContent === texto) avisar(""); }, 6000);
}
// Lê o endereço publicado em servidor.json ("" se faltar ou for inválido).
async function lerServidor() {
  try {
    const r = await fetch(`servidor.json?t=${Date.now()}`, { cache: "no-store" });
    const endereco = String((await r.json()).api || "").replace(/\/+$/, "");
    return ENDERECO_VALIDO.test(endereco) ? endereco : "";
  } catch { return ""; }
}

async function chamar(caminho, opcoes = {}, depoisDeReler = false) {
  let resp;
  try {
    resp = await fetch(api + caminho, {
      ...opcoes,
      headers: { "Content-Type": "application/json", ...opcoes.headers, Authorization: "Bearer " + token },
    });
  } catch {
    // O túnel pode ter trocado de endereço: relê o publicado e tenta de novo, uma vez.
    if (!LOCAL && !depoisDeReler) {
      const novo = await lerServidor();
      if (novo && novo !== api) { api = novo; return chamar(caminho, opcoes, true); }
    }
    foraDoAr = true;
    throw new Error("O servidor está fora do ar agora. A página tenta de novo sozinha.");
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

// Onde o produto está no caminho até o anúncio: [selo, cor, próximo passo].
const descartado = (p) => p.status === "descartada" && !p.tem_pdf;
const licencaOk = (p) => p.venda === "permitida";
function situacao(p) {
  if (p.pedido_ativo) return ["gerando ficha…", "primary", "aguarde de 5 a 15 min"];
  if (descartado(p)) return ["descartado", "secondary", ""];
  if (!p.tem_pdf) return ["sem ficha", "secondary", "Próximo: gerar a ficha"];
  if (p.venda === "proibida") return ["licença não permite", "danger", "Compre a licença ou troque o modelo"];
  if (!p.medido) return ["ficha pronta", "info", "Próximo: informar peso e tempo"];
  if (!licencaOk(p)) return ["pronto", "warning", "Confira a licença antes de vender"];
  return ["pronto para anunciar", "success", ""];
}

// Os 4 passos de um produto, para a linha de progresso da tela do produto.
function passos(p) {
  const s = (feito, agora) => (feito ? "feito" : agora ? "agora" : "depois");
  return [
    ["Encontrado", "feito"],
    ["Ficha gerada", p.pedido_ativo ? "rodando" : s(p.tem_pdf, !p.tem_pdf)],
    ["Peso e tempo reais", s(p.medido, p.tem_pdf && !p.medido)],
    ["Pronto para anunciar", p.tem_pdf && p.medido ? (licencaOk(p) ? "feito" : "atencao") : "depois"],
  ];
}

const FILTROS = {
  ativos: ["Em aberto", (p) => !descartado(p)],
  com: ["Com ficha", (p) => p.tem_pdf],
  sem: ["Sem ficha", (p) => !p.tem_pdf && !descartado(p)],
  descartados: ["Descartados", descartado],
  todos: ["Todos", () => true],
};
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
  if (logado) { irPara(); ciclo(); }
}

// Lê o endereço (#produtos, #buscar, #andamento, #produto/<id>) e mostra a tela certa.
function irPara() {
  const [tela, id] = (location.hash.slice(1) || "produtos").split("/");
  selecionado = tela === "produto" && id ? id : null;
  aba = selecionado ? "produtos" : ["buscar", "andamento"].includes(tela) ? tela : "produtos";
  document.querySelectorAll(".abas a").forEach((a) => {
    const atual = a.dataset.aba === aba;
    a.classList.toggle("ativa", atual);
    if (atual) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  $("tela-produtos").hidden = aba !== "produtos" || Boolean(selecionado);
  $("tela-buscar").hidden = aba !== "buscar";
  $("tela-andamento").hidden = aba !== "andamento";
  desenharPainel();
}
const abrirProduto = (id) => { location.hash = `#produto/${id}`; };
window.addEventListener("hashchange", () => { irPara(); window.scrollTo(0, 0); });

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
    const [e, lista, ped] = await Promise.all([json("/api/estado"), json("/api/produtos"), json("/api/pedidos")]);
    estado = e;
    produtos = lista;
    pedidos = ped;
    $("nome").textContent = e.nome;
    $("g-qtd").max = e.max_produtos_garimpo;
    $("foco").hidden = !e.foco;
    $("foco").replaceChildren(el("b", "Foco: "), e.foco || "");
    desenharLimite();
    desenharBloqueio();
    desenharFontes(e.fontes || []);
    desenharProdutos();
    desenharPainel();
    desenharPedidos(pedidos);
    ocupado = pedidos.some((p) => p.status === "fila" || p.status === "rodando");
    if (foraDoAr) { foraDoAr = false; avisar(""); } // voltou: tira o aviso
  } catch (err) { avisar(err.message); }
}

const dataHora = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// Faixa no topo só quando a IA grátis parou. A cota do dia fica em "Buscar novos".
function desenharLimite() {
  const ia = estado.ia || {};
  const modelos = ia.modelos || [];
  $("limite").hidden = !ia.limite_atingido || Boolean(estado.bloqueio_geracao);
  if (ia.limite_atingido) {
    $("limite-titulo").textContent = `Limite ${ia.limite_atingido} atingido: gerar ficha e garimpar estão parados`;
    $("limite-texto").textContent = `Voltam sozinhos em ${dataHora(ia.parado_ate)}. Nada é cobrado. `
      + "Baixar fichas prontas, informar peso e tempo e cadastrar produtos continuam funcionando.";
  }
  const fim = modelos.filter((m) => m.esgotado_ate).length;
  const usados = modelos.reduce((soma, m) => soma + m.pedidos_hoje, 0);
  $("cota").textContent = !modelos.length || ia.limite_atingido ? ""
    : `IA grátis: ${usados} consulta${usados === 1 ? "" : "s"} hoje`
      + (fim ? ` · ${fim} de ${modelos.length} modelos já no limite do dia` : "")
      + ". Nada é cobrado.";
}

// Sem a IA grátis no servidor, gerar ficha e garimpar ficam desligados (a API também recusa).
function desenharBloqueio() {
  const ia = estado.ia || {};
  const motivo = estado.bloqueio_geracao
    || (ia.limite_atingido ? `parado: limite ${ia.limite_atingido} atingido. Volta em ${dataHora(ia.parado_ate)}` : "");
  for (const id of ["aviso-gerar", "aviso-garimpo"]) {
    $(id).textContent = motivo;
    $(id).hidden = !motivo;
  }
  $("bt-gerar").disabled = Boolean(motivo);
  $("form-garimpo").querySelector("button").disabled = Boolean(motivo);
  $("g-qtd").disabled = Boolean(motivo);
}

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

function desenharFiltros() {
  const caixa = $("filtros");
  caixa.replaceChildren();
  for (const [chave, [rotulo, regra]] of Object.entries(FILTROS)) {
    const n = produtos.filter(regra).length;
    if (!n && chave !== "ativos" && chave !== filtro) continue; // sem filtro vazio à toa
    const b = el("button", `${rotulo} (${n})`, `btn btn-sm ${chave === filtro ? "btn-primary" : "btn-outline-secondary"}`);
    b.type = "button";
    b.setAttribute("aria-pressed", String(chave === filtro));
    b.onclick = () => { filtro = chave; desenharProdutos(); };
    caixa.append(b);
  }
}

function desenharProdutos() {
  desenharFiltros();
  $("n-produtos").textContent = produtos.filter(FILTROS.ativos[1]).length || "";
  const termo = $("busca").value.trim().toLowerCase();
  const lista = produtos.filter(FILTROS[filtro][1]).filter((p) =>
    !termo || p.produto.toLowerCase().includes(termo) || p.codigo.startsWith(termo));
  const corpo = $("produtos");
  corpo.replaceChildren();
  if (!lista.length) {
    const vazio = !produtos.length
      ? "Nenhum produto ainda. Use \"Buscar novos\" para garimpar ou cadastrar uma ideia."
      : "Nenhum produto neste filtro.";
    const td = el("td", vazio, "text-secondary");
    td.colSpan = 4;
    const tr = el("tr");
    tr.append(td);
    corpo.append(tr);
  }
  for (const p of lista) {
    const tr = el("tr");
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
    const [rotulo, cor, proximo] = situacao(p);
    const sit = el("td");
    sit.append(badge(rotulo, cor));
    if (proximo) sit.append(el("div", proximo, "small text-secondary mt-1"));
    const preco = el("td", precoTexto(p), `d-none d-sm-table-cell ${p.precos.length ? "" : "text-secondary small"}`);
    tr.append(tdFoto, nome, sit, preco);
    tr.tabIndex = 0; // dá para abrir pelo teclado
    tr.onclick = () => abrirProduto(p.id);
    tr.onkeydown = (ev) => { if (ev.key === "Enter") abrirProduto(p.id); };
    corpo.append(tr);
  }
}

function desenharPainel() {
  const p = selecionado && produtos.find((x) => x.id === selecionado);
  $("tela-produto").hidden = !p;
  if (selecionado && produtos.length && !p) { location.hash = "#produtos"; return; } // apagado
  if (!p) return;
  $("pn-titulo").textContent = p.produto;
  const [rotulo, cor] = situacao(p);
  $("pn-sub").replaceChildren(`código ${p.codigo} · `, badge(rotulo, cor));
  $("pn-foto").dataset.foto = p.id;
  mostrarFoto($("pn-foto"), p);
  $("bt-baixar").hidden = !p.tem_pdf;

  // Linha de progresso: Encontrado → Ficha → Peso e tempo → Pronto para anunciar
  const ol = $("pn-passos");
  ol.replaceChildren();
  ol.hidden = descartado(p);
  for (const [nome, est] of passos(p)) {
    const li = el("li", null, `passo ${est}`);
    li.append(el("span", { feito: "✓", rodando: "●", agora: "→", atencao: "!", depois: "" }[est], "marca-passo"), el("span", nome));
    if (est === "agora" || est === "rodando") li.setAttribute("aria-current", "step");
    ol.append(li);
  }
  $("pn-licenca").hidden = !p.tem_pdf || p.venda !== "proibida";
  $("pn-descartado").hidden = !descartado(p);
  $("pn-descartado").textContent = descartado(p)
    ? `Descartado: ${p.motivo_descarte || "não passou nos critérios de venda"}. Se mesmo assim quiser a ficha, gere abaixo.`
    : "";

  // Próximo passo: um bloco só
  $("pn-gerando").hidden = !p.pedido_ativo;
  $("pn-gerar").hidden = p.pedido_ativo || p.tem_pdf;
  $("pn-medir").hidden = p.pedido_ativo || !p.tem_pdf;
  $("pn-pronto").hidden = p.pedido_ativo || !p.tem_pdf || !p.medido;
  // Já medido: o formulário fica dobrado em "Corrigir peso e tempo".
  $("pn-medir-titulo").hidden = Boolean(p.medido);
  $("pn-medir-dobra").hidden = !p.medido;
  const lugar = p.medido ? $("pn-medir-dobra") : $("pn-medir");
  if ($("form-medir").parentElement !== lugar) lugar.append($("form-medir"));
  if (p.medido) $("pn-medir").before($("pn-pronto")); else $("pn-medir").after($("pn-pronto"));

  const dados = $("pn-dados");
  dados.replaceChildren();
  const linha = (rotulo, valor) => {
    dados.append(el("dt", rotulo, "col-sm-4 text-secondary fw-normal"));
    const dd = el("dd", null, "col-sm-8 mb-1");
    if (valor instanceof Node) dd.append(valor); else dd.textContent = valor ?? "–";
    dados.append(dd);
  };
  if (p.descricao) linha("O que é", p.descricao);
  if (p.vantagem_3d) linha("Por que vende", p.vantagem_3d);
  linha("Procura no Brasil", p.demanda == null ? "ainda não medida" : `${p.demanda}/100 · concorrência ${p.concorrencia}`);
  linha("Preço no mercado", p.preco_mediano ? `${reais(p.preco_mediano)} (mediano)` : "–");
  linha("Preço sugerido", precoTexto(p));
  linha("Modelo 3D", p.modelo);
  linha("Licença", p.venda ? badge(...VENDA[p.venda]) : "–");
  if (p.variacoes?.length) {
    const lista = el("ul", null, "mb-0 ps-3");
    for (const v of p.variacoes) lista.append(el("li", v));
    linha("Kits e variações", lista);
  }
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
      marcar(4, "feito", "pronta: clique no nome do produto para baixar");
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
  if (/limite grátis de hoje acabou em todos|limite grátis do mês/i.test(log)) return "limite grátis da IA atingido: tente de novo mais tarde";
  if (/(\[erro\]|execução interrompida)[^\n]*(serviço sobrecarregado|limite grátis por minuto)/i.test(log)) return "a IA grátis está sobrecarregada agora: tente de novo mais tarde";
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

// Etapas de um pedido; o nome de cada produto abre a tela dele.
function conteudoPedido(p, alvo) {
  if (p.status === "recusado" && p.motivo) alvo.append(el("div", p.motivo, "small text-danger"));
  if (p.status !== "recusado") {
    const { radar, produtos: itens } = lerEtapas(p);
    if (radar) alvo.append(listaEtapas([radar]));
    for (const item of itens) {
      const achado = item.nome && produtos.find((x) => x.produto === item.nome);
      if (achado) {
        const a = el("a", item.nome, "small fw-semibold d-inline-block mt-2");
        a.href = `#produto/${achado.id}`;
        alvo.append(a);
      } else if (item.nome) alvo.append(el("div", item.nome, "small fw-semibold mt-2"));
      alvo.append(listaEtapas(item.etapas));
    }
    if (radar && radar.estado === "feito" && !itens.length && p.status !== "rodando") {
      alvo.append(el("div", "Nenhum produto chegou às etapas seguintes.", "small text-secondary"));
    }
  }
  if (p.log) {
    const det = el("details", null, "small mt-1");
    det.append(el("summary", "ver o log completo"), el("pre", p.log));
    alvo.append(det);
  }
}

// Garimpo que terminou sem nenhum produto aprovado: o programa sai com código 1 e a
// fila grava "erro", mas não é falha: os critérios de venda (D30) descartaram todos.
function semAprovados(p) {
  if (p.status !== "erro" || !/=== 0 produto\(s\) completo/.test(p.log || "")) return 0;
  const bloco = (p.log.split("Descartados:")[1] || "").split("\n");
  return bloco.filter((l) => l.trim().startsWith("- ")).length;
}

function topoPedido(p) {
  const n = semAprovados(p);
  const [rotulo, cor] = n ? ["nenhum aprovado", "warning"] : STATUS_PEDIDO[p.status];
  const topo = el("span", null, "d-flex justify-content-between align-items-start gap-2 text-break flex-grow-1");
  const quando = new Date(p.criado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  const texto = el("span");
  texto.append(el("span", p.descricao, "fw-semibold"), el("span", ` · ${p.usuario} · ${quando}`, "small text-secondary"));
  if (n) texto.append(el("div", `${n} produto(s) não passaram nos critérios de venda. Abra para ver os motivos.`, "small text-warning-emphasis"));
  else if (p.status === "erro" || p.status === "interrompido") texto.append(el("div", motivoCurto(p), "small text-danger fw-normal"));
  topo.append(texto, badge(rotulo, cor));
  return topo;
}

// Rodando e na fila: abertos, no alto. Os que terminaram: fechados, um clique abre.
function desenharPedidos(lista) {
  const ativo = (p) => p.status === "fila" || p.status === "rodando";
  const ativos = lista.filter(ativo);
  const anteriores = lista.filter((p) => !ativo(p));
  $("n-andamento").hidden = !ativos.length;
  $("n-andamento").textContent = ativos.length;
  $("sem-pedidos").hidden = lista.length > 0;
  $("bloco-anteriores").hidden = !anteriores.length;

  // <details> abertos pela pessoa continuam abertos depois da atualização automática
  const abertos = new Set([...document.querySelectorAll("#pedidos details[open][data-id]")].map((d) => d.dataset.id));

  const caixa = $("pedidos-ativos");
  caixa.replaceChildren();
  if (lista.length && !ativos.length) caixa.append(el("p", "Nada rodando agora.", "small text-secondary mb-0"));
  for (const p of ativos) {
    const card = el("div", null, "card mb-2 border-primary");
    const corpo = el("div", null, "card-body py-2");
    corpo.append(topoPedido(p));
    conteudoPedido(p, corpo);
    card.append(corpo);
    caixa.append(card);
  }

  const ul = $("pedidos");
  ul.replaceChildren();
  for (const p of anteriores) {
    const li = el("li", null, "list-group-item");
    const det = el("details");
    det.dataset.id = p.id;
    det.open = abertos.has(p.id);
    const resumo = el("summary", null, "d-flex gap-2");
    resumo.append(topoPedido(p));
    det.append(resumo);
    conteudoPedido(p, det);
    li.append(det);
    ul.append(li);
  }
}

async function pedir(corpo, sucesso) {
  await postar("/api/pedidos", corpo);
  avisar(sucesso, "success");
  await atualizar();
}

// --- ações ------------------------------------------------------------------
$("bt-gerar").onclick = comErro(async () => {
  const p = produtos.find((x) => x.id === selecionado);
  if (!p) return;
  $("bt-gerar").disabled = true; // evita pedir duas vezes; atualizar() religa
  try {
    await pedir({ tipo: "produto", produto_id: p.id }, "Pedido na fila. A ficha fica pronta em 5 a 15 minutos.");
  } finally { desenharBloqueio(); }
});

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

$("busca").oninput = () => desenharProdutos();

$("form-login").onsubmit = comErro(async () => {
  if (!$("campo-servidor").hidden) {
    api = $("api").value.trim().replace(/\/+$/, "");
    if (LOCAL) localStorage.setItem("api", api);
  }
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
  avisar("Produto cadastrado. Próximo passo: gerar a ficha.", "success");
  await atualizar();
  abrirProduto(novo.id);
});

$("form-garimpo").onsubmit = comErro(async () => {
  const botao = $("form-garimpo").querySelector("button");
  botao.disabled = true; // evita pedir duas vezes
  try {
    await pedir({ tipo: "garimpo", produtos: Number($("g-qtd").value) }, "Garimpo na fila. Acompanhe aqui.");
    location.hash = "#andamento";
  } finally { desenharBloqueio(); }
});

$("sair").onclick = sair;
(async () => {
  if (!LOCAL) api = await lerServidor();
  $("api").value = api;
  const pedirServidor = LOCAL || !api; // começa escondido no HTML: sem piscar na tela
  $("campo-servidor").hidden = !pedirServidor;
  $("api").required = pedirServidor;
  mostrar(Boolean(token && api));
})();
