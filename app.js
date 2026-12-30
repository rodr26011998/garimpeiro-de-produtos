// Garimpeiro (agente3d): página simples que conversa com a API (Render ou este PC; ver docs/web.md).
// Sem prompt()/confirm(): o navegador embutido do VS Code não mostra essas janelas.
// Todo texto vindo da API entra com textContent, nunca como HTML.
// D32: menos texto na tela. Cada produto mostra um estado e um próximo passo; o resto fica
// em "Mais detalhes". O preço sugerido saiu da página (continua no PDF).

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
let kits = []; // D39: kits de 2 ou 3 produtos diferentes
let selecionado = null; // id do produto aberto (#produto/<id>)
let kitAberto = null; // id do kit aberto (#kit/<id>)
let aba = "produtos"; // produtos | descartados | buscar | kits | andamento | guia
let rotaAnterior = ""; // de onde a pessoa veio (D34): "produtos", "buscar", "andamento" ou "produto/<id>"
let estado = null;
let base = null; // D61: { id, nome } do produto usado como referência em "Buscar parecidos"
let peca = null; // D61: medidas do STL escolhido, lidas aqui no navegador
const fotos = {}; // id -> { versao, url } (a foto precisa do token, então vem por fetch)
const detalhes = {}; // id -> { versao, dados }: a justificativa, pedida ao abrir o produto (D33)

// Pedido que ainda vai rodar: na fila, rodando ou esperando a IA grátis voltar (D35).
const ativoPed = (p) => ["fila", "rodando", "aguardando"].includes(p.status);
const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
// Estado de um pedido: [texto, classe do ponto colorido]
const STATUS_PEDIDO = {
  fila: ["na fila", "parado"], rodando: ["rodando", "acao"], aguardando: ["esperando a IA", "atencao"],
  concluido: ["concluído", "ok"],
  erro: ["erro", "atencao"], recusado: ["recusado", "atencao"], interrompido: ["interrompido", "atencao"],
};
const VENDA = { permitida: "pode vender", proibida: "não pode vender", verificar: "conferir a licença" };

// --- utilidades -------------------------------------------------------------
let avisoAtual = 0;
// acao: [rótulo, função], um botão dentro do aviso (ex.: Desfazer)
function avisar(texto, tipo = "danger", acao = null) {
  const m = $("mensagem");
  const este = ++avisoAtual;
  m.hidden = !texto;
  m.textContent = texto || "";
  m.className = `alert alert-${tipo} py-2`;
  if (acao) {
    const b = el("button", acao[0], "btn btn-link btn-sm p-0 ms-2 align-baseline");
    b.onclick = comErro(acao[1]);
    m.append(b);
  }
  // Aviso de sucesso some sozinho; erro fica até a próxima ação.
  if (texto && tipo !== "danger") setTimeout(() => { if (este === avisoAtual) avisar(""); }, acao ? 12000 : 5000);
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
      // ngrok-skip-browser-warning: sem ele o ngrok grátis responde com uma página de aviso (D52)
      headers: { "Content-Type": "application/json", ...opcoes.headers, Authorization: "Bearer " + token, "ngrok-skip-browser-warning": "1" },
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
const reais = (v) => "R$ " + Number(v).toFixed(2).replace(".", ",");
const comErro = (fn) => (ev) => { ev?.preventDefault?.(); fn(ev).catch(mostrarErro); };
// O aviso fica no alto: quem clicou no fim de um formulário precisa vê-lo.
const mostrarErro = (e) => { avisar(e.message); $("mensagem").scrollIntoView({ block: "center" }); };
const linkSeguro = (url) => (/^https?:\/\//i.test(url || "") ? url : "");

// Põe a foto do produto num <img>; sem foto, o ícone apagado.
// Sem foto: um quadro vazio (o desenho repetido em cada linha virava ruído).
const VAZIO = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
function mostrarFoto(img, p) {
  if (!p.foto) { img.src = VAZIO; img.classList.add("sem-foto"); return; }
  img.classList.remove("sem-foto");
  const cache = fotos[p.id];
  if (cache && cache.versao === p.foto) { img.src = cache.url; return; }
  img.src = VAZIO;
  chamar(`/api/produtos/${p.id}/foto`).then((r) => r.blob()).then((blob) => {
    if (fotos[p.id]) URL.revokeObjectURL(fotos[p.id].url);
    fotos[p.id] = { versao: p.foto, url: URL.createObjectURL(blob) };
    document.querySelectorAll(`img[data-foto="${p.id}"]`).forEach((i) => { i.src = fotos[p.id].url; });
  }).catch(() => {});
}

// Onde o produto está, numa frase só: [texto, classe do ponto].
// D61: o descarte à mão vale mesmo com a ficha pronta.
const descartado = (p) => p.status === "descartada" && (!p.tem_pdf || p.descarte_manual);
const fraseDescarte = (p) => (p.descarte_manual
  ? `D${(p.motivo_descarte || "descartado à mão").slice(1)}.`
  : `Descartado: ${p.motivo_descarte || "não passou nos critérios de venda"}. Dá para seguir com a análise (força de venda e modelo 3D).`);
function situacao(p) {
  if (p.pedido_ativo && pedidos.some((x) => x.produto_id === p.id && x.status === "aguardando")) {
    return ["Esperando a IA grátis (volta sozinho)", "atencao"];
  }
  if (p.pedido_ativo) return ["Gerando a ficha…", "acao"];
  if (descartado(p)) return ["Descartado", "parado"];
  if (!p.tem_pdf) return ["Gerar a ficha", "acao"];
  if (p.venda === "proibida") return ["Comprar a licença antes de vender", "atencao"];
  if (!p.medido) return ["Informar peso e tempo", "acao"];
  if (p.venda !== "permitida") return ["Conferir a licença", "atencao"];
  return ["Pronto para anunciar", "ok"];
}
const estadoEl = ([texto, classe], tag = "div") => el(tag, texto, `estado ${classe}`);
// Força de venda (D36): um número só, de 0% a 100%, com a faixa. Sem medição, nada.
const forcaTexto = (f) => (f ? `Força de venda ${f.pct}% (${f.faixa})` : "Força de venda: ainda não medida");
function forcaEl(f) {
  const caixa = el("span", null, `forca ${f ? f.faixa.replace("é", "e") : "sem"}`);
  caixa.title = "De 0% a 100%: o quanto o produto já vende no Brasil (vendidos, avaliações, época do ano).";
  caixa.append(el("b", f ? `${f.pct}%` : "—"), el("small", "força de venda"));
  return caixa;
}

// D56: os descartados têm aba própria; a lista de Produtos fica só com os em aberto.
const abertos = () => produtos.filter((p) => !descartado(p));

// --- telas ------------------------------------------------------------------
function mostrar(logado) {
  $("tela-login").hidden = logado;
  $("tela-app").hidden = !logado;
  $("topo").hidden = !logado;
  clearTimeout(timer);
  if (logado) { irPara(); ciclo(); }
}

// Lê o endereço (#produtos, #descartados, #kits, #buscar, #andamento, #guia, #produto/<id>, #kit/<id>) e mostra a tela certa.
function irPara() {
  const [tela, id] = (location.hash.slice(1) || "produtos").split("/");
  selecionado = tela === "produto" && id ? id : null;
  kitAberto = tela === "kit" && id ? id : null;
  const p = selecionado && produtos.find((x) => x.id === selecionado);
  aba = kitAberto ? "kits" : p && descartado(p) ? "descartados"
    : ["descartados", "buscar", "kits", "andamento", "guia"].includes(tela) ? tela : "produtos";
  document.querySelectorAll(".abas a").forEach((a) => {
    const atual = a.dataset.aba === aba;
    a.classList.toggle("ativa", atual);
    if (atual) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  $("tela-produtos").hidden = !["produtos", "descartados"].includes(aba) || Boolean(selecionado);
  $("tela-kits").hidden = aba !== "kits" || Boolean(kitAberto);
  $("tela-buscar").hidden = aba !== "buscar";
  $("tela-andamento").hidden = aba !== "andamento";
  $("tela-guia").hidden = aba !== "guia";
  if (estado) desenharProdutos(); // Produtos e Descartados usam a mesma lista (D56)
  desenharPainel();
  desenharKit();
  if (estado) desenharOnde();
}
const abrirProduto = (id) => { location.hash = `#produto/${id}`; };
const rotaDe = (hash) => (hash || "").replace(/^#/, "") || "produtos";
window.addEventListener("hashchange", (ev) => {
  rotaAnterior = rotaDe(new URL(ev.oldURL).hash);
  irPara();
  window.scrollTo(0, 0);
});

function sair() {
  if (token) fetch(api + "/api/logout", { method: "POST", headers: { Authorization: "Bearer " + token, "ngrok-skip-browser-warning": "1" } }).catch(() => {});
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
    const [e, lista, ped, ks] = await Promise.all([
      json("/api/estado"), json("/api/produtos"), json("/api/pedidos"), json("/api/kits"),
    ]);
    estado = e;
    produtos = lista;
    pedidos = ped;
    kits = ks;
    $("nome").textContent = e.nome;
    if (selecionado) irPara(); // o produto aberto pode ter mudado de aba (descarte)
    desenharLimite();
    desenharBloqueio();
    desenharGuia();
    desenharPrevia(); // o máximo do campo depende do estado (D54)
    desenharProdutos();
    desenharPainel();
    desenharListaKits();
    desenharKit();
    desenharPedidos(pedidos);
    desenharOnde();
    ocupado = pedidos.some((p) => p.status === "fila" || p.status === "rodando");
    if (foraDoAr) { foraDoAr = false; avisar(""); } // voltou: tira o aviso
  } catch (err) { avisar(err.message); }
}

const dataHora = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// Faixa no topo só quando a IA grátis parou.
function desenharLimite() {
  const ia = estado.ia || {};
  $("limite").hidden = !ia.limite_atingido || Boolean(estado.bloqueio_geracao);
  if (ia.limite_atingido) {
    $("limite").textContent = `A IA grátis parou por hoje: gerar ficha e garimpar voltam em ${dataHora(ia.parado_ate)}. O resto funciona.`;
  }
}

// Sem a IA grátis no servidor, gerar ficha e garimpar ficam desligados (a API também recusa).
function desenharBloqueio() {
  const ia = estado.ia || {};
  const motivo = estado.bloqueio_geracao
    || (ia.limite_atingido ? `Parado até ${dataHora(ia.parado_ate)}.` : "");
  // D54: um garimpo por vez; a API também recusa, isto só evita o clique à toa.
  const garimpando = pedidos.some((p) => p.tipo === "garimpo" && ativoPed(p));
  const motivoGarimpo = motivo || (garimpando ? "Já há um garimpo rodando ou na fila. Espere terminar para pedir outro." : "");
  $("aviso-gerar").textContent = motivo;
  $("aviso-gerar").hidden = !motivo;
  $("aviso-garimpo").textContent = motivoGarimpo;
  $("aviso-garimpo").hidden = !motivoGarimpo;
  $("bt-gerar").disabled = Boolean(motivo);
  $("bt-garimpar").disabled = Boolean(motivoGarimpo); // os campos e o cadastro seguem livres (D61)
}

function listaFiltrada(dosDescartados = aba === "descartados") {
  const termo = $("busca").value.trim().toLowerCase();
  return produtos.filter((p) => descartado(p) === dosDescartados).filter((p) =>
    !termo || p.produto.toLowerCase().includes(termo) || p.codigo.startsWith(termo));
}

function desenharProdutos() {
  $("n-produtos").textContent = abertos().length || "";
  $("n-descartados").textContent = produtos.length - abertos().length || "";
  const ul = $("produtos");
  ul.replaceChildren();
  const lista = listaFiltrada();
  if (!lista.length) {
    const vazio = $("busca").value ? "Nada encontrado." : aba === "descartados" ? "Nenhum descartado."
      : "Nenhum produto em aberto. Comece em Buscar.";
    ul.append(el("li", vazio, "vazio"));
  }
  for (const p of lista) {
    const li = el("li");
    const linha = el("div", null, "linha-produto");
    const mini = el("img", null, "foto-mini");
    mini.alt = "";
    mini.dataset.foto = p.id;
    mostrarFoto(mini, p);
    const texto = el("div");
    const nome = el("div", p.produto, "nome");
    if (p.kits?.length) {
      const tag = el("span", "kit", "etiqueta");
      tag.title = "Faz parte de: " + p.kits.map((k) => k.nome).join(", ");
      nome.append(" ", tag);
    }
    texto.append(nome, estadoEl(situacao(p)));
    linha.append(mini, texto, forcaEl(p.forca_venda), el("span", "›", "seta"));
    linha.tabIndex = 0; // dá para abrir pelo teclado
    linha.setAttribute("role", "link");
    linha.onclick = () => abrirProduto(p.id);
    linha.onkeydown = (ev) => { if (ev.key === "Enter") abrirProduto(p.id); };
    li.append(linha);
    ul.append(li);
  }
}

function desenharPainel() {
  const p = selecionado && produtos.find((x) => x.id === selecionado);
  $("tela-produto").hidden = !p;
  if (selecionado && produtos.length && !p) { location.hash = "#produtos"; return; } // apagado
  if (!p) return;
  $("pn-titulo").textContent = p.produto;
  $("pn-sub").textContent = `${forcaTexto(p.forca_venda)}. Código ${p.codigo}.`; // o estado já está no alto (D34)
  const noKit = $("pn-kit");
  noKit.replaceChildren();
  if (p.kits?.length) {
    noKit.append(el("span", "Faz parte do ", "text-secondary"));
    p.kits.forEach((k, i) => { if (i) noKit.append(", "); noKit.append(linkIr(k.nome, `#kit/${k.id}`)); });
  }
  noKit.hidden = !p.kits?.length;
  $("pn-foto").dataset.foto = p.id;
  mostrarFoto($("pn-foto"), p);
  $("pn-foto-acao").textContent = p.foto ? "trocar foto" : "adicionar foto";
  $("pn-foto-nota").hidden = !p.foto_do_modelo;
  $("bt-baixar").hidden = !p.tem_pdf;
  const url = linkSeguro(p.modelo_url);
  $("pn-modelo").hidden = !url;
  if (url) { $("pn-modelo").href = url; $("pn-modelo").title = p.modelo || "Modelo 3D"; }

  const fora = descartado(p);
  $("bt-descartar").hidden = fora || p.pedido_ativo;
  $("pn-licenca").hidden = fora || !p.tem_pdf || p.venda !== "proibida";

  // Próximo passo: um bloco só. O motivo do descarte está na faixa do alto (D34).
  const manual = fora && p.descarte_manual;
  $("pn-voltar").hidden = !manual || p.pedido_ativo;
  $("pn-gerando").hidden = !p.pedido_ativo;
  $("pn-gerar").hidden = p.pedido_ativo || p.tem_pdf || manual;
  $("pn-gerar-titulo").textContent = descartado(p)
    ? "Quer este mesmo assim?"
    : "Próximo passo: gerar a ficha";
  $("bt-gerar").textContent = descartado(p) ? "Seguir com a análise" : "Gerar ficha";
  $("pn-medir").hidden = p.pedido_ativo || !p.tem_pdf || fora;
  $("pn-pronto").hidden = p.pedido_ativo || !p.tem_pdf || !p.medido || fora;
  // Já medido: o formulário fica dobrado em "Corrigir peso e tempo".
  $("pn-medir-titulo").hidden = Boolean(p.medido);
  $("pn-medir-dobra").hidden = !p.medido;
  const lugar = p.medido ? $("pn-medir-dobra") : $("pn-medir");
  if ($("form-medir").parentElement !== lugar) lugar.append($("form-medir"));
  if (p.medido) $("pn-medir").before($("pn-pronto")); else $("pn-medir").after($("pn-pronto"));

  $("pn-descricao").textContent = p.descricao || "";
  $("pn-kits").hidden = !p.variacoes?.length;
  $("pn-kits-lista").replaceChildren(...(p.variacoes || []).map((v) => el("li", v)));

  const dados = $("pn-dados");
  dados.replaceChildren();
  const linha = (rotulo, valor) => {
    if (valor == null || valor === "") return;
    dados.append(el("dt", rotulo, "col-sm-4"), el("dd", valor, "col-sm-8 mb-1"));
  };
  linha("Por que vende", p.vantagem_3d);
  linha("Concorrência", p.concorrencia ? ({ media: "média" }[p.concorrencia] || p.concorrencia) : null);
  linha("Preço no mercado", p.preco_mediano ? `${reais(p.preco_mediano)} (mediano)` : null);
  linha("Modelo 3D", p.modelo);
  linha("Licença", VENDA[p.venda]);
  dados.closest("details").hidden = !dados.children.length;
  desenharPorque(p);
}

// --- kits (D39): 2 ou 3 produtos diferentes vendidos juntos ----------------------
function situacaoKit(k) {
  const ok = k.itens.filter((i) => i.ok).length;
  if (k.situacao === "fechado") return [`Kit fechado: ${ok} de ${k.itens.length} itens aprovados`, "ok"];
  if (k.situacao === "montando") return [`Montando: ${ok} de ${k.itens.length} aprovados até agora`, "acao"];
  return [`Não fechou: ${n(ok, "item aprovado", "itens aprovados")}; precisa de 2`, "parado"];
}

function desenharListaKits() {
  $("n-kits").textContent = kits.length || "";
  const ul = $("kits-lista");
  ul.replaceChildren();
  if (!kits.length) ul.append(el("li", "Nenhum kit ainda. Ligue \"Montar kits\" em Buscar.", "vazio"));
  for (const k of kits) {
    const li = el("li");
    const linha = el("div", null, "linha-produto");
    const texto = el("div");
    texto.append(
      el("div", k.nome, "nome"),
      el("div", k.itens.map((i) => i.produto).join(" + "), "small text-secondary text-truncate"),
      estadoEl(situacaoKit(k)),
    );
    linha.append(texto, el("span", "›", "seta"));
    linha.tabIndex = 0;
    linha.setAttribute("role", "link");
    const abrir = () => { location.hash = `#kit/${k.id}`; };
    linha.onclick = abrir;
    linha.onkeydown = (ev) => { if (ev.key === "Enter") abrir(); };
    li.append(linha);
    ul.append(li);
  }
}

const MARKETPLACE = { mercado_livre: "no Mercado Livre", shopee: "na Shopee" };
const decimal = (v) => String(v).replace(".", ",");
function desenharKit() {
  const k = kitAberto && kits.find((x) => x.id === kitAberto);
  $("tela-kit").hidden = !k;
  if (kitAberto && estado && !k) { location.hash = "#kits"; return; } // apagado
  if (!k) return;
  $("kt-titulo").textContent = k.nome;
  $("kt-sub").textContent = n(k.itens.length, "produto", "produtos diferentes") + (k.categoria ? `, categoria ${k.categoria}` : "");
  $("kt-porque").replaceChildren();
  if (k.por_que_juntos) $("kt-porque").append(el("b", "Por que vendem juntos: "), k.por_que_juntos);
  $("kt-porque").hidden = !k.por_que_juntos;

  const ul = $("kt-itens");
  ul.replaceChildren();
  for (const i of k.itens) {
    const est = i.ok ? "ok" : i.status === "descartada" ? "falha" : "pendente";
    const p = produtos.find((x) => x.id === i.id);
    const detalhe = i.ok ? (p?.tem_pdf ? "aprovado, com ficha" : "aprovado; falta gerar a ficha")
      : est === "falha" ? `fora do kit: ${i.motivo_descarte || "não passou nos critérios"}`
        : "ainda não avaliado";
    const li = el("li", null, est);
    const texto = el("span");
    texto.append(linkIr(i.produto, `#produto/${i.id}`), el("span", detalhe, "regra"));
    li.append(el("span", SINAL[est], "sinal"), texto);
    ul.append(li);
  }

  const dl = $("kt-conta");
  dl.replaceChildren();
  const c = k.conta;
  const linha = (rotulo, valor) => dl.append(el("dt", rotulo, "col-sm-5"), el("dd", valor, "col-sm-7 mb-1"));
  if (c) {
    linha("Tempo de impressão", `${decimal(c.horas)} h somando os itens`);
    linha("Filamento", `${decimal(c.gramas)} g`);
    linha("Custo de produção", reais(c.custo));
    linha("Preço de referência", c.preco_mercado
      ? `${reais(c.preco_mercado)} (soma dos preços de mercado dos itens)` : "falta o preço de mercado de um item");
    for (const v of c.vendas) {
      linha(`Lucro ${MARKETPLACE[v.marketplace] || `em ${v.marketplace}`}`, `${reais(v.lucro)} (margem de ${Math.round(v.margem * 100)}%)`);
    }
  }
  dl.hidden = !c;
  $("kt-sem-conta").hidden = Boolean(c);
}

// "Por que foi escolhido" (D33): pedido à API ao abrir o produto e guardado até ele mudar.
function desenharPorque(p) {
  const cache = detalhes[p.id];
  if (cache && cache.versao === p.atualizada_em) { preencherPorque(cache.dados); return; }
  if (!cache) $("pn-porque-corpo").replaceChildren(el("span", "Carregando…", "text-secondary"));
  json(`/api/produtos/${p.id}`).then((d) => {
    detalhes[p.id] = { versao: p.atualizada_em, dados: d.justificativa };
    if (selecionado === p.id) preencherPorque(d.justificativa);
  }).catch((e) => avisar(e.message));
}

const SINAL = { ok: "✓", falha: "✕", pendente: "○" };
function link(texto, url) {
  const seguro = linkSeguro(url);
  if (!seguro) return el("span", texto);
  const a = el("a", texto);
  a.href = seguro;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

// D62: ao lado de cada anúncio e modelo citado. Muitas páginas bloqueiam a leitura do link,
// então o título vai junto, em "O que você procura".
function acoesReferencia(r) {
  const caixa = el("span", null, "acoes-ref");
  if (!r.url) return caixa;
  const botao = (texto, fn) => {
    const b = el("button", texto, "btn btn-link btn-sm p-0");
    b.type = "button";
    b.setAttribute("aria-label", `${texto}: ${r.titulo}`);
    b.onclick = comErro(fn);
    caixa.append(b);
  };
  if (r.impresso) caixa.append(el("span", "✓ impresso", "text-success"));
  else botao("Imprimi este", () => marcarImpresso(r, true));
  botao("Usar na busca", async () => usarNaBusca(r));
  return caixa;
}
async function marcarImpresso(r, impresso) {
  await postar(`/api/produtos/${selecionado}/impresso`, { url: r.url, impresso });
  avisar(impresso ? `Marcado como impresso: ${r.titulo}.` : "Desmarcado.", "success");
  await atualizar();
}
function usarNaBusca(r) {
  const url = r.url.length > 300 ? r.url.split("?")[0] : r.url;
  const links = separar($("g-links").value, /[\s,]+/);
  if (!links.includes(url)) {
    if (links.length >= 3) throw new Error("A busca já tem 3 links de referência. Tire um em Buscar.");
    $("g-links").value = [...links, url].join("\n");
  }
  if (!$("g-ideia").value.trim()) $("g-ideia").value = r.titulo.slice(0, 120);
  location.hash = "#buscar";
}

function preencherPorque(j) {
  const corpo = $("pn-porque-corpo");
  corpo.replaceChildren();
  const titulo = (t) => corpo.append(el("h4", t));
  if (j.impressos.length) {
    titulo("O que a loja imprimiu");
    const ul = el("ul", null, "provas mb-3");
    for (const r of j.impressos) {
      const li = el("li");
      const tirar = el("button", "desmarcar", "btn btn-link btn-sm p-0 ms-2 align-baseline");
      tirar.setAttribute("aria-label", `desmarcar: ${r.titulo}`);
      tirar.onclick = comErro(() => marcarImpresso(r, false));
      li.append(link(r.titulo, r.url), tirar);
      ul.append(li);
    }
    corpo.append(ul);
  }
  if (j.motivo_em_alta) {
    const par = el("p", null, "mb-0");
    par.append(el("b", "Por que está em alta: "), j.motivo_em_alta);
    corpo.append(par);
  }
  if (j.criterios.length) {
    titulo("Critérios de venda");
    const passou = j.criterios.filter((c) => c.estado === "ok").length;
    const falhou = j.criterios.filter((c) => c.estado === "falha").length;
    corpo.append(el("p", `Passou em ${passou} de ${j.criterios.length}.`
      + (falhou ? " Avaliado antes das regras atuais ou escolhido à mão: confira os ✕ antes de investir." : ""),
    `mb-2 ${falhou ? "text-warning-emphasis" : "text-success"}`));
    const ol = el("ul", null, "checagem mb-0");
    for (const c of j.criterios) {
      const li = el("li", null, c.estado);
      const texto = el("span");
      texto.append(el("b", c.criterio + ": "), c.resultado, el("span", `regra: ${c.regra}`, "regra"));
      li.append(el("span", SINAL[c.estado], "sinal"), texto);
      ol.append(li);
    }
    corpo.append(ol);
    if (j.criterios.some((c) => c.estado === "pendente")) {
      corpo.append(el("p", "○ = ainda sem dado: aparece depois da ficha ou do peso e tempo reais.", "text-secondary mt-1 mb-0"));
    }
  }
  if (j.anuncios.length) {
    titulo("Anúncios vistos no Brasil");
    const ul = el("ul", null, "provas mb-0");
    for (const a of j.anuncios) {
      const li = el("li");
      li.append(link(a.titulo, a.url), `, ${reais(a.preco)}`);
      if (a.vendidos) li.append(`, ${a.vendidos}`);
      li.append(acoesReferencia(a));
      ul.append(li);
    }
    corpo.append(ul);
    if (j.resumo_procura) corpo.append(el("p", j.resumo_procura, "text-secondary mt-1 mb-0"));
  }
  if (j.evidencias.length) {
    titulo("Sinais encontrados pelo Radar");
    const ul = el("ul", null, "provas mb-0");
    for (const e of j.evidencias) {
      const li = el("li");
      li.append(el("b", `${e.fonte}: `), link(e.evidencia, e.url));
      ul.append(li);
    }
    corpo.append(ul);
  }
  if (j.justificativa_modelo) {
    titulo("Por que este modelo 3D");
    corpo.append(el("p", j.justificativa_modelo, "mb-0"));
  }
  if (j.modelos.length) {
    titulo("Modelos 3D encontrados");
    const ul = el("ul", null, "provas mb-0");
    for (const m of j.modelos) {
      const li = el("li");
      li.append(link(m.titulo, m.url), `, ${m.plataforma}, ${VENDA[m.venda] || m.venda}`, acoesReferencia(m));
      ul.append(li);
    }
    corpo.append(ul);
  }
  if (j.alertas.length) {
    titulo("Cuidados");
    corpo.append(el("ul", null, "mb-0"));
    for (const a of j.alertas) corpo.lastChild.append(el("li", a));
  }
  if (!corpo.children.length) {
    corpo.append(el("p", "Cadastrado à mão: ainda sem pesquisa. Gere a ficha para o agente medir a procura e conferir os critérios.", "text-secondary mb-0"));
  }
}

// Aba Guia (D53): fontes, foco e critérios em uso, vindos do config pela API.
function desenharGuia() {
  const fontes = $("guia-fontes");
  fontes.replaceChildren();
  for (const f of estado.fontes || []) {
    const li = el("li", "", f.ativa ? "ok" : "pendente");
    const corpo = el("span");
    corpo.append(el("b", f.nome), `: ${f.situacao}`, el("span", f.traz, "regra"));
    li.append(el("span", f.ativa ? "✓" : "–", "sinal"), corpo);
    fontes.append(li);
  }
  $("guia-foco").textContent = estado.foco ? ` (${estado.foco})` : "";
  $("guia-max").textContent = estado.max_produtos_garimpo || 3;
  $("guia-max-kits").textContent = estado.max_kits_garimpo || 3;
  desenharCriterios();
}
function desenharCriterios() {
  const lista = estado.criterios || [];
  const ol = $("criterios");
  ol.replaceChildren();
  for (const c of lista) {
    const li = el("li");
    li.append(el("b", `${c.criterio}: `), `${c.regra}.`, el("span", c.porque, "porque"));
    ol.append(li);
  }
  const n = lista.findIndex((c) => c.criterio === "Margem");
  $("crit-demanda").textContent = n > 0 ? `1 a ${n}` : "";
  ol.closest("section").hidden = !lista.length;
}
// D40: categorias separadas por vírgula viram buscas separadas; a prévia mostra quais e o
// total antes de pedir. As proteções de verdade ficam na API (a mesma regra vale para todos).
function categoriasDigitadas() {
  const vistas = new Set();
  return $("g-categoria").value.split(",").map((c) => c.trim().replace(/\s+/g, " ")).filter((c) => {
    const chave = c.toLowerCase();
    if (!c || vistas.has(chave)) return false;
    vistas.add(chave);
    return true;
  });
}
function desenharPrevia() {
  const cats = categoriasDigitadas();
  const qtd = Number($("g-qtd").value) || 1;
  const kits = $("g-kits").checked;
  // D54: até 10 produtos ou até 3 kits por garimpo (a API confere de novo)
  const max = (kits ? estado?.max_kits_garimpo : estado?.max_produtos_garimpo) || 3;
  const unidade = kits ? ["kit", "kits"] : ["produto", "produtos"];
  $("g-qtd").max = Math.max(1, Math.floor(max / Math.max(1, cats.length)));
  const previa = $("g-previa");
  previa.replaceChildren();
  previa.className = "form-text";
  if (cats.length > 3) {
    previa.textContent = "No máximo 3 categorias por vez.";
    previa.classList.add("text-warning-emphasis");
    return;
  }
  if (cats.length < 2) {
    if (qtd > max) {
      previa.textContent = `O máximo é ${n(max, unidade[0], unidade[1])} por vez.`;
      previa.classList.add("text-warning-emphasis");
    }
    return;
  }
  const total = qtd * cats.length;
  previa.append(`${cats.length} buscas separadas: `);
  cats.forEach((c, i) => { if (i) previa.append(" "); previa.append(el("span", c, "etiqueta")); });
  previa.append(`. ${n(qtd, unidade[0], unidade[1])} em cada, ${total} no total.`);
  if (total > max) {
    previa.append(` O máximo é ${max} por vez: diminua a quantidade ou as categorias.`);
    previa.classList.add("text-warning-emphasis");
  }
}
$("g-categoria").oninput = desenharPrevia;
$("g-qtd").oninput = desenharPrevia;

function desenharAjudaKits() {
  const ligado = $("g-kits").checked;
  desenharPrevia();
  $("g-qtd-rotulo").textContent = ligado ? "Quantos kits" : "Quantos produtos diferentes";
  $("g-qtd-ajuda").textContent = ligado
    ? "Cada kit junta 2 ou 3 produtos diferentes."
    : "Diferentes entre si, não variações do mesmo.";
}
$("g-kits").onchange = desenharAjudaKits;
desenharAjudaKits();

// --- referência da busca (D61) ------------------------------------------------
const AJUDA_STL = "O agente usa as medidas, não a forma: escreva acima o que é a peça.";
const separar = (texto, onde) => texto.split(onde).map((s) => s.trim()).filter(Boolean);

function desenharReferencia() {
  $("g-base").hidden = !base;
  $("g-base-nome").textContent = base?.nome || "";
  $("g-stl-ajuda").textContent = peca
    ? `${[peca.largura_mm, peca.profundidade_mm, peca.altura_mm].map(decimal).join(" x ")} mm, ${decimal(peca.volume_cm3)} cm³. ${AJUDA_STL}`
    : AJUDA_STL;
}

// Lê um STL (binário ou texto) e devolve as medidas em mm e o volume. O arquivo não sobe.
function medirSTL(dados) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  let triangulos = 0;
  const somar = (t) => { // t: 9 números, os 3 vértices de um triângulo
    for (let i = 0; i < 9; i++) {
      if (t[i] < min[i % 3]) min[i % 3] = t[i];
      if (t[i] > max[i % 3]) max[i % 3] = t[i];
    }
    volume += (t[0] * (t[4] * t[8] - t[5] * t[7]) - t[1] * (t[3] * t[8] - t[5] * t[6])
      + t[2] * (t[3] * t[7] - t[4] * t[6])) / 6;
    triangulos++;
  };
  const v = new DataView(dados);
  const total = dados.byteLength >= 84 ? v.getUint32(80, true) : 0;
  const t = new Array(9);
  if (total && dados.byteLength >= 84 + total * 50) { // binário: 84 bytes e 50 por triângulo
    for (let k = 0; k < total; k++) {
      for (let i = 0; i < 9; i++) t[i] = v.getFloat32(84 + k * 50 + 12 + i * 4, true);
      somar(t);
    }
  } else { // texto
    let i = 0;
    for (const m of new TextDecoder().decode(dados).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) {
      for (let j = 1; j < 4; j++) t[i++] = Number(m[j]);
      if (i === 9) { somar(t); i = 0; }
    }
  }
  const lados = max.map((x, i) => Math.round((x - min[i]) * 10) / 10);
  if (!triangulos || lados.some((x) => !(x > 0 && x <= 10000))) {
    throw new Error("Não consegui ler este STL. Confira o arquivo ou siga sem ele.");
  }
  return {
    largura_mm: lados[0], profundidade_mm: lados[1], altura_mm: lados[2],
    volume_cm3: Math.min(1e6, Math.round(Math.abs(volume) / 100) / 10),
  };
}

$("g-stl").onchange = comErro(async (ev) => {
  const arquivo = ev.target.files[0];
  peca = null;
  avisar("");
  try {
    if (!arquivo) return;
    if (arquivo.size > 100 * 1024 * 1024) throw new Error("O STL passa de 100 MB.");
    const medidas = medirSTL(await arquivo.arrayBuffer());
    if (ev.target.files[0] === arquivo) peca = { arquivo: arquivo.name.slice(-100), ...medidas };
  } catch (e) {
    ev.target.value = "";
    throw e;
  } finally { desenharReferencia(); }
});
$("g-base-tirar").onclick = () => { base = null; desenharReferencia(); };

function referenciaDigitada() {
  const r = {
    ideia: $("g-ideia").value.trim(),
    uso: $("g-uso").value.trim(),
    palavras: separar($("g-palavras").value, ","),
    links: separar($("g-links").value, /[\s,]+/),
    peca,
    produto_id: base?.id || null,
  };
  if (r.links.length > 3) throw new Error("Use no máximo 3 links de referência.");
  return Object.values(r).some((x) => (Array.isArray(x) ? x.length : x)) ? r : null;
}
function limparBusca() {
  $("form-garimpo").reset();
  base = null;
  peca = null;
  desenharReferencia();
  desenharAjudaKits();
}

// --- etapas do fluxo, lidas do log do pedido ----------------------------------
// Cada etapa: [nome, para que serve]. A ordem é a do fluxo (docs/mvp.md).
const ETAPAS_PRODUTO = [
  ["Procura no Brasil", "mede a procura e os preços dos concorrentes no Mercado Livre e na Shopee"],
  ["Modelo 3D", "procura o arquivo 3D e confere a licença de venda"],
  ["Custo", "calcula filamento, tempo de máquina, taxas e margem"],
  ["Anúncio", "escreve título, descrição e avisos para publicar"],
  ["Ficha", "monta o PDF com tudo"],
];
const ETAPAS_MEDIR = [
  ["Peso e tempo", "registra a medição real de uma unidade"],
  ["Custo", "recalcula com os números reais"],
  ["Ficha", "atualiza o PDF"],
];
const RADAR = ["Radar", "procura produtos que já vendem"];
const ICONE = { feito: "✓", rodando: "●", aguardando: "○", descartado: "✕", erro: "✕", pulado: "–" }; // aguardando: na fila ou pausado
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
  let atual = null;
  const etapa = (i) => atual.etapas[i];
  const marcar = (i, estado, detalhe) => { etapa(i).estado = estado; if (detalhe) etapa(i).detalhe = detalhe; };

  for (const l of linhas) {
    let m;
    if (radar && l.startsWith("Radar: pesquisando")) radar.estado = "rodando";
    else if (radar && (m = l.match(/^Radar: (\d+) nova\(s\), (\d+) atualizada/))) {
      radar.estado = "feito";
      radar.detalhe = `${m[1]} novo(s), ${m[2]} já conhecido(s)`;
    } else if ((m = l.match(/^\[(\d+)\] (.+?)(?: \(força \S*\))?$/))) {
      atual = produtos.find((x) => x.nome === m[2]);
      if (atual) atual.etapas = ETAPAS_PRODUTO.map(novaEtapa); // nova tentativa: recomeça
      else { atual = { nome: m[2], etapas: ETAPAS_PRODUTO.map(novaEtapa) }; produtos.push(atual); }
    } else if (!atual) continue;
    else if (l === "Termômetro Brasil...") marcar(0, "rodando");
    else if ((m = l.match(/^(?:demanda (\d+)\/100|força de venda (\d+)%[^,]*), concorrência/))) {
      marcar(0, "feito", `força de venda ${m[1] || m[2]}%`);
    } else if (l === "Caçador de modelos 3D...") marcar(1, "rodando");
    else if ((m = l.match(/^modelo: (.+) \(([\w-]+)\)$/))) {
      if (etapa(0).estado !== "feito") marcar(0, "feito", "já medido antes");
      marcar(1, "feito", m[1]);
      marcar(2, "feito");
    } else if (l.startsWith("ATENÇÃO: o modelo exige licença")) etapa(1).detalhe += "; precisa comprar a licença";
    else if (l === "Anúncio...") { marcar(2, "feito"); marcar(3, "rodando"); }
    else if (l.startsWith("concluído:")) {
      atual.etapas.forEach((e, i) => { if (i < 4 && e.estado !== "feito") e.estado = "feito"; });
      marcar(4, "feito");
    } else if ((m = l.match(/^descartado: (.+)/))) {
      const i = atual.etapas.findIndex((e) => e.estado === "rodando");
      // procura baixa é decisão do Termômetro, mesmo que ele já tenha terminado
      const onde = /^(demanda baixa|força de venda fraca)/.test(m[1]) ? 0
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

// Pedido que terminou com erro: a etapa que estava rodando vira erro, as seguintes ficam puladas.
function fecharComFalha(etapas, pedido, ativo) {
  if (ativo) return;
  if (pedido.status === "aguardando") {
    for (const e of etapas) {
      if (e.estado === "rodando" || e.estado === "erro") { e.estado = "aguardando"; e.detalhe = `pausado: volta às ${hora(pedido.tentar_em)}`; }
    }
    return;
  }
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
  if (/limite grátis de hoje acabou em todos|limite grátis do mês/i.test(log)) return "a IA grátis parou por hoje";
  if (/(\[erro\]|execução interrompida)[^\n]*(serviço sobrecarregado|limite grátis por minuto)/i.test(log)) return "a IA grátis está sobrecarregada; tente mais tarde";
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
    if (e.detalhe) li.append(el("span", ": " + e.detalhe, e.estado === "descartado" || e.estado === "erro" ? "text-danger" : "text-secondary"));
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
      alvo.append(el("div", "Nenhum produto passou para as etapas seguintes.", "small text-secondary"));
    }
  }
  if (p.log) {
    const det = el("details", null, "small mt-1 mais");
    det.append(el("summary", "log"), el("pre", p.log));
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

// Títulos antigos, gravados antes de D32, ficam curtos na tela.
const tituloPedido = (p) => p.descricao.replace(/^Garimpo completo \(Radar\) com meta de/, "Garimpo de")
  .replace(/^Levar até o PDF: /, "Ficha: ").replace(/^Medição real \([^)]*\): /, "Peso e tempo: ");

function topoPedido(p) {
  const n = semAprovados(p);
  const st = n ? ["nenhum aprovado", "atencao"] : STATUS_PEDIDO[p.status];
  const topo = el("div");
  const linha = el("div", null, "d-flex justify-content-between gap-2");
  linha.append(el("span", tituloPedido(p), "fw-medium text-break"), estadoEl(st, "span"));
  topo.append(linha);
  const quando = new Date(p.criado_em).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  let extra = `${quando}, por ${p.usuario}`;
  if (n) extra += `. ${n} descartado(s) pelos critérios de venda`;
  else if (p.status === "erro" || p.status === "interrompido") extra += `. ${motivoCurto(p)}`;
  else if (p.status === "aguardando") extra += `. ${p.motivo || "IA indisponível"}; tenta de novo às ${hora(p.tentar_em)}`;
  topo.append(el("div", extra, "small text-secondary"));
  return topo;
}

// Rodando e na fila: abertos, no alto. Os que terminaram: fechados, um clique abre.
function desenharPedidos(lista) {
  const ativos = lista.filter(ativoPed);
  const anteriores = lista.filter((p) => !ativoPed(p));
  $("n-andamento").hidden = !ativos.length;
  $("n-andamento").textContent = ativos.length;
  $("sem-pedidos").hidden = lista.length > 0;
  $("bloco-anteriores").hidden = !anteriores.length;

  // <details> abertos pela pessoa continuam abertos depois da atualização automática
  const abertos = new Set([...document.querySelectorAll("#pedidos details[open][data-id]")].map((d) => d.dataset.id));

  const caixa = $("pedidos-ativos");
  caixa.replaceChildren();
  for (const p of ativos) {
    const bloco = el("div", null, "pedido-ativo");
    bloco.append(topoPedido(p));
    conteudoPedido(p, bloco);
    caixa.append(bloco);
  }

  const ul = $("pedidos");
  ul.replaceChildren();
  for (const p of anteriores) {
    const li = el("li");
    const det = el("details");
    det.dataset.id = p.id;
    det.open = abertos.has(p.id);
    const resumo = el("summary");
    resumo.append(topoPedido(p));
    det.append(resumo);
    conteudoPedido(p, det);
    li.append(det);
    ul.append(li);
  }
}

// --- orientação (D34): de onde veio, onde está, o que está acontecendo, para onde ir ---
function desde(iso) {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  if (min < 1) return "há menos de 1 min";
  return min < 60 ? `há ${min} min` : `há ${Math.floor(min / 60)} h ${min % 60} min`;
}
// Em que ponto um pedido rodando está, numa frase.
function etapaAtual(ped) {
  if (ped.status === "fila") return "esperando a vez";
  if (ped.status === "aguardando") return "esperando a IA grátis";
  const { radar, produtos: itens } = lerEtapas(ped);
  if (radar && radar.estado === "rodando") return "Radar procurando produtos";
  for (const it of itens) {
    const e = it.etapas.find((x) => x.estado === "rodando");
    if (e) return it.nome ? `${it.nome}: ${e.nome.toLowerCase()}` : e.nome;
  }
  return radar && radar.estado === "feito" ? "avaliando os produtos encontrados" : "começando";
}
function frasePedido(ped) {
  if (ped.status === "aguardando") {
    return `Esperando a IA grátis: ${tituloPedido(ped)}. ${ped.motivo ? ped.motivo[0].toUpperCase() + ped.motivo.slice(1) + "; " : ""}`
      + `tento de novo sozinho às ${hora(ped.tentar_em)} (nova tentativa ${ped.tentativas} de 6). O que já foi feito está salvo.`;
  }
  if (ped.status === "fila") return `Na fila: ${tituloPedido(ped)}. Começa quando o atual terminar.`;
  return `Rodando: ${tituloPedido(ped)}. Agora: ${etapaAtual(ped)}, começou ${desde(ped.iniciado_em || ped.criado_em)}.`;
}
const ROTULO_ROTA = { produtos: "Produtos", descartados: "Descartados", buscar: "Buscar", kits: "Kits", andamento: "Andamento", guia: "Guia" };
function rotuloRota(rota) {
  const [tela, id] = rota.split("/");
  if (tela === "produto") return produtos.find((x) => x.id === id)?.produto || "o produto";
  if (tela === "kit") return kits.find((x) => x.id === id)?.nome || "o kit";
  return ROTULO_ROTA[tela] || "Produtos";
}
const linkIr = (texto, hash) => { const a = el("a", texto); a.href = hash; return a; };
const curto = (t) => (t.length > 28 ? t.slice(0, 27).trimEnd() + "…" : t);
// Plural simples: "1 produto", "2 produtos".
const n = (k, um, varios) => `${k} ${k === 1 ? um : varios}`;

const FRASE_SITUACAO = {
  "Gerando a ficha…": ["gerando a ficha", "gerando a ficha"],
  "Esperando a IA grátis (volta sozinho)": ["esperando a IA", "esperando a IA"],
  "Gerar a ficha": ["sem ficha", "sem ficha"],
  "Informar peso e tempo": ["esperando peso e tempo", "esperando peso e tempo"],
  "Comprar a licença antes de vender": ["com licença a comprar", "com licença a comprar"],
  "Conferir a licença": ["com licença a conferir", "com licença a conferir"],
  "Pronto para anunciar": ["pronto para anunciar", "prontos para anunciar"],
};

function desenharOnde() {
  const rota = rotaDe(location.hash);
  const p = selecionado && produtos.find((x) => x.id === selecionado);
  const rodando = pedidos.filter(ativoPed);
  const atual = rodando.find((x) => x.status === "rodando") || rodando.find((x) => x.status === "fila") || rodando[0];
  const ir = [];
  let trilha = [];
  let agora = ["", "parado"];

  if (p) {
    // De onde veio: a tela anterior; sem ela (link direto), a lista.
    const lista = listaFiltrada(descartado(p));
    const i = lista.findIndex((x) => x.id === p.id);
    const [nomeLista, hashLista] = descartado(p) ? ["Descartados", "#descartados"] : ["Produtos", "#produtos"];
    trilha = [[nomeLista, hashLista], [p.produto]];
    const ped = rodando.find((x) => x.produto_id === p.id);
    const [rotulo, classe] = situacao(p);
    if (ped) agora = [frasePedido(ped), ped.status === "aguardando" ? "atencao" : "acao"];
    else if (descartado(p)) agora = [fraseDescarte(p), "parado"];
    else if (!p.tem_pdf) agora = ["Ainda sem ficha. Próximo passo: gerar a ficha (5 a 15 min).", classe];
    else if (p.venda === "proibida") agora = ["Ficha pronta, mas a licença não permite vender: compre a licença antes de anunciar.", classe];
    else if (!p.medido) agora = ["Ficha pronta. Próximo passo: informar o peso e o tempo reais de uma unidade.", classe];
    else if (rotulo === "Conferir a licença") agora = ["Pronto, mas confira a licença antes de vender.", classe];
    else agora = ["Pronto para anunciar: baixe a ficha e publique.", classe];
    if (ped) ir.push(linkIr("Andamento deste pedido", "#andamento"));
    for (const k of p.kits || []) ir.push(linkIr(`Kit: ${curto(k.nome)}`, `#kit/${k.id}`));
    if (i > 0) ir.push(linkIr(`Anterior: ${curto(lista[i - 1].produto)}`, `#produto/${lista[i - 1].id}`));
    if (i >= 0 && i < lista.length - 1) ir.push(linkIr(`Próximo: ${curto(lista[i + 1].produto)}`, `#produto/${lista[i + 1].id}`));
    ir.push(linkIr(descartado(p) ? "Lista de descartados" : "Lista de produtos", hashLista));
  } else if (kitAberto) {
    const k = kits.find((x) => x.id === kitAberto);
    trilha = [["Kits", "#kits"], [k ? k.nome : "Kit"]];
    if (k) {
      const ok = k.itens.filter((i) => i.ok);
      const avaliados = k.itens.filter((i) => i.ok || i.status === "descartada").length;
      if (k.situacao === "fechado") {
        const semFicha = ok.filter((i) => !produtos.find((x) => x.id === i.id)?.tem_pdf);
        agora = semFicha.length
          ? [`Kit fechado com ${ok.length} itens. Próximo passo: gerar a ficha de ${semFicha.map((i) => i.produto).join(", ")}.`, "acao"]
          : [`Kit fechado: os ${ok.length} itens têm ficha. Imprima um de cada e anuncie o kit pelo preço de referência.`, "ok"];
      } else if (k.situacao === "montando") {
        agora = [`Montando: ${avaliados} de ${k.itens.length} itens avaliados. O kit fecha com 2 aprovados.`, "acao"];
      } else {
        agora = [`Não fechou: ${n(ok.length, "item passou", "itens passaram")} nos critérios; o kit precisa de 2.`, "parado"];
      }
      if (k.situacao === "montando" && rodando.length) ir.push(linkIr("Andamento", "#andamento"));
      for (const i of k.itens) ir.push(linkIr(curto(i.produto), `#produto/${i.id}`));
    }
    ir.push(linkIr("Lista de kits", "#kits"));
  } else if (aba === "kits") {
    trilha = [["Kits"]];
    const conta = (s) => kits.filter((k) => k.situacao === s).length;
    const [f, m, x] = [conta("fechado"), conta("montando"), conta("nao_fechou")];
    const partes = [f && `${f} ${f === 1 ? "fechado" : "fechados"}`, m && `${m} montando`,
      x && `${x} ${x === 1 ? "não fechou" : "não fecharam"}`].filter(Boolean);
    agora = kits.length
      ? [`${n(kits.length, "kit", "kits")}: ${partes.join(", ")}.`, f ? "ok" : m ? "acao" : "parado"]
      : ["Nenhum kit ainda. Ligue \"Montar kits\" em Buscar.", "parado"];
    ir.push(linkIr("Montar mais kits", "#buscar"));
    ir.push(linkIr(rodando.length ? `Andamento (${rodando.length} rodando)` : "Andamento", "#andamento"));
    ir.push(linkIr("Produtos", "#produtos"));
  } else if (aba === "descartados") {
    trilha = [["Descartados"]];
    const k = produtos.length - abertos().length;
    agora = k
      ? [`${n(k, "produto descartado", "produtos descartados")}: sobras do garimpo, reprovados nos critérios de venda ou descartados por vocês. Abra um para ver o motivo e, se quiser, seguir com a análise.`, "parado"]
      : ["Nenhum descartado.", "parado"];
    ir.push(linkIr(`Produtos (${abertos().length} em aberto)`, "#produtos"));
    ir.push(linkIr("Buscar", "#buscar"));
  } else if (aba === "produtos") {
    trilha = [["Produtos"]];
    const emAberto = abertos();
    if (!produtos.length) {
      agora = ["Nenhum produto ainda. Comece em Buscar.", "parado"];
    } else {
      const grupos = {};
      for (const x of emAberto) { const r = situacao(x)[0]; grupos[r] = (grupos[r] || 0) + 1; }
      const partes = Object.entries(FRASE_SITUACAO).filter(([r]) => grupos[r])
        .map(([r, [um, varios]]) => `${grupos[r]} ${grupos[r] === 1 ? um : varios}`);
      const mostrando = listaFiltrada().length;
      agora = [`${n(emAberto.length, "produto em aberto", "produtos em aberto")}${partes.length ? ": " + partes.join(", ") : ""}.`
        + ($("busca").value ? ` Mostrando ${mostrando}.` : ""),
      grupos["Pronto para anunciar"] ? "ok" : emAberto.length ? "acao" : "parado"];
    }
    ir.push(linkIr(produtos.length ? "Buscar mais produtos" : "Buscar produtos", "#buscar"));
    ir.push(linkIr(rodando.length ? `Andamento (${rodando.length} rodando)` : "Andamento", "#andamento"));
  } else if (aba === "buscar") {
    trilha = [["Buscar"]];
    const ia = estado.ia || {};
    const motivo = estado.bloqueio_geracao || (ia.limite_atingido ? `a IA grátis parou; volta ${dataHora(ia.parado_ate)}` : "");
    if (motivo) agora = [`Garimpar está parado: ${motivo}.`, "atencao"];
    else if (atual) {
      const espera = rodando.some((x) => x.tipo === "garimpo") ? "Outro garimpo só depois que este terminar." : "Um pedido novo entra na fila.";
      agora = [`${frasePedido(atual)} ${espera}`, atual.status === "aguardando" ? "atencao" : "acao"];
    }
    else agora = ["Nada rodando: o garimpo começa assim que você pedir.", "parado"];
    if (rodando.length) ir.push(linkIr(`Andamento (${rodando.length} rodando)`, "#andamento"));
    else ir.push(linkIr("Andamento", "#andamento"));
    ir.push(linkIr(`Produtos (${abertos().length} em aberto)`, "#produtos"));
  } else if (aba === "guia") {
    trilha = [["Guia"]];
    agora = ["Como o Garimpeiro funciona, de onde vêm os produtos e como o agente escolhe.", "parado"];
    ir.push(linkIr("Buscar", "#buscar"));
    ir.push(linkIr("Produtos", "#produtos"));
  } else {
    trilha = [["Andamento"]];
    const fila = rodando.filter((x) => x.status === "fila").length;
    const ultimo = pedidos.find((x) => !ativoPed(x));
    if (atual) {
      agora = [frasePedido(atual) + (fila && atual.status === "rodando" ? ` Mais ${n(fila, "pedido", "pedidos")} na fila.` : ""),
        atual.status === "aguardando" ? "atencao" : "acao"];
    } else if (ultimo) {
      const [txt, classe] = semAprovados(ultimo) ? ["nenhum aprovado", "atencao"] : STATUS_PEDIDO[ultimo.status];
      agora = [`Nada rodando. Último: ${tituloPedido(ultimo)}, ${txt} ${dataHora(ultimo.terminado_em || ultimo.criado_em)}.`, classe];
    } else {
      agora = ["Nenhum pedido ainda.", "parado"];
    }
    // Produtos que o último pedido levou até a ficha: o próximo lugar natural.
    if (ultimo && !atual) {
      for (const it of lerEtapas(ultimo).produtos) {
        const achado = it.nome && it.etapas[4]?.estado === "feito" && produtos.find((x) => x.produto === it.nome);
        if (achado) ir.push(linkIr(`Ver ${achado.produto}`, `#produto/${achado.id}`));
      }
    }
    if (ultimo && !atual && /kit\(s\)/.test(ultimo.descricao)) ir.push(linkIr("Ver kits", "#kits"));
    ir.push(linkIr("Buscar novos", "#buscar"));
    ir.push(linkIr("Produtos", "#produtos"));
  }

  // De onde veio
  const veio = rotaAnterior && rotaAnterior !== rota ? rotaAnterior : p ? "produtos" : "";
  $("onde-voltar").hidden = !veio;
  if (veio) {
    $("onde-voltar").textContent = `Voltar para ${rotuloRota(veio)}`;
    $("onde-voltar").href = `#${veio}`;
  }
  // Onde está
  const t = $("onde-trilha");
  t.replaceChildren(el("span", "Você está em "));
  trilha.forEach(([texto, href], k) => {
    if (k) t.append(" › ");
    t.append(href ? linkIr(texto, href) : el("b", texto));
  });
  // O que está acontecendo e para onde ir
  $("onde-agora").replaceChildren(estadoEl(agora, "span"));
  $("onde-ir").replaceChildren(...ir);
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
    "Salvo. A ficha é refeita em alguns segundos.",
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

// D61: descartar sem gastar IA; dá para desfazer no aviso ou na tela do produto.
async function desfazerDescarte(id) {
  await chamar(`/api/produtos/${id}/desfazer-descarte`, { method: "POST" });
  avisar("De volta em Produtos.", "success");
  await atualizar();
}
$("bt-descartar").onclick = comErro(async () => {
  const p = produtos.find((x) => x.id === selecionado);
  if (!p) return;
  $("bt-descartar").disabled = true;
  try {
    await chamar(`/api/produtos/${p.id}/descartar`, { method: "POST" });
    location.hash = "#produtos";
    await atualizar();
    avisar(`Descartado: ${p.produto}.`, "success", ["Desfazer", () => desfazerDescarte(p.id)]);
  } finally { $("bt-descartar").disabled = false; }
});
$("bt-voltar").onclick = comErro(() => desfazerDescarte(selecionado));
$("bt-parecidos").onclick = () => {
  const p = produtos.find((x) => x.id === selecionado);
  if (!p) return;
  base = { id: p.id, nome: p.produto };
  desenharReferencia();
  location.hash = "#buscar";
};

$("busca").oninput = () => { desenharProdutos(); desenharOnde(); };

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

$("bt-cadastrar").onclick = comErro(async () => {
  const [produto, descricao] = [$("g-ideia").value.trim(), $("g-uso").value.trim()];
  const palavras_chave = separar($("g-palavras").value, ",");
  if (produto.length < 3 || descricao.length < 10 || !palavras_chave.length) {
    throw new Error("Para cadastrar, preencha O que você procura, Para que serve (uma frase) e Como o comprador procura.");
  }
  const novo = await postar("/api/produtos", { produto, descricao, palavras_chave });
  limparBusca();
  avisar("Produto cadastrado.", "success");
  await atualizar();
  abrirProduto(novo.id);
});

$("form-garimpo").onsubmit = comErro(async () => {
  $("bt-garimpar").disabled = true; // evita pedir duas vezes
  try {
    const cats = categoriasDigitadas();
    const sucesso = cats.length > 1
      ? `${cats.length} buscas na fila: ${cats.join(", ")}. Rodam uma de cada vez.`
      : $("g-kits").checked ? "Garimpo de kits na fila." : "Garimpo na fila.";
    await pedir({
      tipo: "garimpo",
      produtos: Number($("g-qtd").value),
      categoria: cats.join(", ") || null,
      kits: $("g-kits").checked,
      referencia: referenciaDigitada(),
    }, sucesso);
    limparBusca();
    location.hash = "#andamento";
  } finally { desenharBloqueio(); }
});

desenharReferencia();
$("sair").onclick = sair;
(async () => {
  if (!LOCAL) api = await lerServidor();
  $("api").value = api;
  const pedirServidor = LOCAL || !api; // começa escondido no HTML: sem piscar na tela
  $("campo-servidor").hidden = !pedirServidor;
  $("api").required = pedirServidor;
  mostrar(Boolean(token && api));
})();
