// Garimpeiro (agente3d): página simples que conversa com a API (Render ou este PC; ver docs/web.md).
// Sem prompt()/confirm(): o navegador embutido do VS Code não mostra essas janelas.
// Todo texto vindo da API entra com textContent, nunca como HTML.
// D32 e D63: menos texto na tela. Cada produto mostra um próximo passo; o resto fica dobrado.
// O preço sugerido saiu da página (continua no PDF).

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
let origem = "produtos"; // a última tela que não era um produto: para onde o "‹" volta (D34)
let estado = null;
let base = null; // D61: { id, nome } do produto usado como referência em "Buscar parecidos"
const marcados = new Set(); // D67: ids marcados na lista para buscar o STL, medir ou descartar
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
  cancelado: ["tirado da fila", "parado"],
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
// D67: só a pessoa descarta. O que o agente descartava antes disso volta para a escolha.
const descartado = (p) => p.status === "descartada" && p.descarte_manual;
const pedidoDe = (p) => pedidos.find((x) => x.produto_id === p.id && ativoPed(x));
const FAZENDO = { produto: "Buscando o STL…", forca: "Medindo a força…", medir: "Atualizando a ficha…" };
function situacao(p) {
  if (p.pedido_ativo) {
    const ped = pedidoDe(p);
    if (ped?.status === "aguardando") return ["Esperando a IA grátis (volta sozinho)", "atencao"];
    if (ped?.status === "fila") return ["Na fila", "parado"];
    return [FAZENDO[ped?.tipo] || FAZENDO.produto, "acao"];
  }
  if (descartado(p)) return ["Descartado", "parado"];
  if (!p.tem_pdf) return p.forca_venda ? ["Escolher", "acao"] : ["Medir a força", "parado"];
  if (p.venda === "proibida") return ["Comprar a licença antes de vender", "atencao"];
  if (!p.medido) return ["Informar peso e tempo", "acao"];
  if (p.venda !== "permitida") return ["Conferir a licença", "atencao"];
  return ["Pronto para anunciar", "ok"];
}
const estadoEl = ([texto, classe], tag = "div") => el(tag, texto, `estado ${classe}`);
// Força de venda (D36): um número só, de 0% a 100%, com a faixa. Sem medição, um traço.
function forcaEl(f) {
  const caixa = el("span", f ? `${f.pct}%` : "–", `forca ${f ? f.faixa.replace("é", "e") : "sem"}`);
  caixa.title = f ? `Força de venda ${f.faixa}: o quanto já vende no Brasil, de 0% a 100%.` : "Força de venda ainda não medida.";
  return caixa;
}

// D56: a lista de Produtos fica só com os em aberto; os descartados têm um filtro (D63).
const abertos = () => produtos.filter((p) => !descartado(p));

// --- telas ------------------------------------------------------------------
function mostrar(logado) {
  $("tela-login").hidden = logado;
  $("tela-app").hidden = !logado;
  $("topo").hidden = !logado;
  clearTimeout(timer);
  if (logado) { irPara(); window.scrollTo(0, 0); ciclo(); }
}

// Lê o endereço (#produtos, #descartados, #kits, #buscar, #andamento, #guia, #produto/<id>, #kit/<id>) e mostra a tela certa.
function irPara() {
  const [tela, id] = (location.hash.slice(1) || "produtos").split("/");
  selecionado = tela === "produto" && id ? id : null;
  kitAberto = tela === "kit" && id ? id : null;
  const p = selecionado && produtos.find((x) => x.id === selecionado);
  aba = kitAberto ? "kits" : p && descartado(p) ? "descartados"
    : ["descartados", "buscar", "kits", "andamento", "guia"].includes(tela) ? tela : "produtos";
  // D63: Produtos, Kits e Descartados são filtros da mesma aba.
  const secao = ["kits", "descartados"].includes(aba) ? "produtos" : aba;
  const marcar = (seletor, qual) => document.querySelectorAll(seletor).forEach((a) => {
    const atual = a.dataset.aba === qual;
    a.classList.toggle("ativa", atual);
    if (atual) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  marcar(".abas a, .quem a", secao);
  marcar(".filtros a", aba);
  $("filtros").hidden = secao !== "produtos" || Boolean(selecionado || kitAberto);
  $("tela-produtos").hidden = !["produtos", "descartados"].includes(aba) || Boolean(selecionado);
  $("tela-kits").hidden = aba !== "kits" || Boolean(kitAberto);
  $("tela-buscar").hidden = aba !== "buscar";
  $("tela-andamento").hidden = aba !== "andamento";
  $("tela-guia").hidden = aba !== "guia";
  if (estado) desenharProdutos(); // Produtos e Descartados usam a mesma lista (D56)
  desenharPainel();
  desenharKit();
  if (estado) desenharAgora();
  nomearAba();
}
// D67: com vários produtos abertos, cada aba do navegador mostra o nome do seu.
function nomearAba() {
  const nome = produtos.find((x) => x.id === selecionado)?.produto || kits.find((x) => x.id === kitAberto)?.nome;
  document.title = nome ? `${nome} | Garimpeiro` : "Garimpeiro";
}
const abrirProduto = (id) => { location.hash = `#produto/${id}`; };
const rotaDe = (hash) => (hash || "").replace(/^#/, "") || "produtos";
window.addEventListener("hashchange", (ev) => {
  const veio = rotaDe(new URL(ev.oldURL).hash);
  if (/^(produtos|descartados|kits|kit\/.+|andamento)$/.test(veio)) origem = veio;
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

// Atualiza a cada 4 s enquanto há pedido na fila ou rodando; senão, a cada 15 s. A aba que não
// está à vista só dá sinal a cada minuto: mantém o servidor grátis acordado sem pesar (D67).
let ocupado = false;
async function ciclo() {
  clearTimeout(timer);
  await atualizar();
  clearTimeout(timer); // voltar para a aba no meio de uma atualização não cria dois ciclos
  if (!$("tela-app").hidden) timer = setTimeout(ciclo, document.hidden ? 60000 : ocupado ? 4000 : 15000);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !$("tela-app").hidden) ciclo();
});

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
    desenharAgora();
    nomearAba();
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
  // D67: dá para pedir outra busca com uma rodando; ela entra na fila.
  const naFrente = pedidos.filter(ativoPed).length;
  const sobreGarimpo = motivo || (naFrente ? `Entra na fila, depois de ${n(naFrente, "pedido", "pedidos")}.` : "");
  $("aviso-gerar").textContent = motivo;
  $("aviso-gerar").hidden = !motivo || $("bt-gerar").hidden;
  $("aviso-garimpo").textContent = sobreGarimpo;
  $("aviso-garimpo").hidden = !sobreGarimpo;
  for (const id of ["bt-gerar", "bt-forca", "bt-garimpar", "bt-lote-stl", "bt-lote-forca", "kt-buscar"]) $(id).disabled = Boolean(motivo);
}

// D63: a lista é agrupada pelo que falta fazer. D67: a escolha vem primeiro, porque é dela que
// saem todos os outros passos; depois, do mais perto de vender para o mais longe.
// [título do grupo, situações (de `situacao`) que entram nele]
const ESCOLHER = "Para escolher";
const SEM_FORCA = "Ainda sem força medida";
const GRUPOS = [
  [ESCOLHER, ["Escolher"]],
  ["Em andamento", [...Object.values(FAZENDO), "Na fila", "Esperando a IA grátis (volta sozinho)"]],
  ["Prontos para anunciar", ["Pronto para anunciar"]],
  ["Falta imprimir uma unidade", ["Informar peso e tempo"]],
  ["Falta resolver a licença", ["Comprar a licença antes de vender", "Conferir a licença"]],
  [SEM_FORCA, ["Medir a força"]],
];
const MARCAVEIS = [ESCOLHER, SEM_FORCA];
const abertosTudo = new Set(); // grupos em que a pessoa pediu "Mostrar todos"
const POR_GRUPO = 8;

// [[título, produtos]], só os grupos com alguém, cada um da maior força de venda para a menor.
function emGrupos(dosDescartados = aba === "descartados") {
  const termo = $("busca").value.trim().toLowerCase();
  const lista = produtos.filter((p) => descartado(p) === dosDescartados
    && (!termo || p.produto.toLowerCase().includes(termo) || p.codigo.startsWith(termo)));
  lista.sort((a, b) => (b.forca_venda?.pct ?? -1) - (a.forca_venda?.pct ?? -1));
  const grupos = dosDescartados
    ? [["Descartados por vocês", lista]]
    : GRUPOS.map(([t, quais]) => [t, lista.filter((p) => quais.includes(situacao(p)[0]))]);
  return grupos.filter(([, itens]) => itens.length);
}

// Abre a tela pelo clique ou pelo Enter.
function linhaQueAbre(hash) {
  const a = el("a", null, "linha-produto");
  a.href = hash;
  return a;
}

function desenharProdutos() {
  $("n-produtos").textContent = abertos().length || "";
  $("n-descartados").textContent = produtos.length - abertos().length || "";
  const grupos = emGrupos();
  const caixa = $("lista-produtos");
  const ativo = document.activeElement?.closest?.("#lista-produtos a, #lista-produtos input");
  const focado = ativo && (ativo.matches("input") ? `input[value="${ativo.value}"]` : `a.${ativo.className}[href="${ativo.getAttribute("href")}"]`);
  caixa.replaceChildren();
  $("busca").hidden = !$("busca").value && grupos.reduce((s, [, x]) => s + x.length, 0) <= 6;
  if (!grupos.length) {
    const vazio = el("p", $("busca").value ? "Nada encontrado." : aba === "descartados" ? "Nenhum descartado."
      : "Nenhum produto em aberto. ", "vazio");
    if (!$("busca").value && aba === "produtos") vazio.append(linkIr("Buscar produtos", "#buscar"));
    caixa.append(vazio);
  }
  grupos.forEach(([titulo, itens], k) => {
    const topo = el("div", null, "grupo");
    topo.append(el("h2", titulo), el("span", String(itens.length), "contador"));
    if (!k) topo.append(el("span", "força de venda", "coluna"));
    const ul = el("ul", null, "lista");
    const todos = abertosTudo.has(titulo) || itens.length <= POR_GRUPO + 2 || $("busca").value;
    for (const p of todos ? itens : itens.slice(0, POR_GRUPO)) ul.append(itemProduto(p, titulo));
    caixa.append(topo, ul);
    if (!todos) {
      const b = el("button", `Mostrar todos (${itens.length})`, "btn btn-link btn-sm");
      b.onclick = () => { abertosTudo.add(titulo); desenharProdutos(); };
      caixa.append(b);
    }
  });
  if (focado) caixa.querySelector(focado)?.focus({ preventScroll: true });
  desenharEscolha();
}

// D67: a barra dos produtos marcados. Um produto que entrou na fila ou saiu da lista se desmarca.
function desenharEscolha() {
  for (const id of marcados) {
    const p = produtos.find((x) => x.id === id);
    if (!p || !["Escolher", "Medir a força"].includes(situacao(p)[0])) marcados.delete(id);
  }
  const semForca = [...marcados].filter((id) => !produtos.find((x) => x.id === id).forca_venda).length;
  $("escolha").hidden = !marcados.size;
  $("escolha-n").textContent = n(marcados.size, "marcado", "marcados");
  $("bt-lote-forca").hidden = !semForca;
  $("bt-lote-forca").textContent = `Medir força (${semForca})`;
}

function itemProduto(p, grupo) {
  const li = el("li", null, "item-produto");
  if (MARCAVEIS.includes(grupo)) {
    const caixa = el("input", null, "form-check-input");
    caixa.type = "checkbox";
    caixa.value = p.id;
    caixa.checked = marcados.has(p.id);
    caixa.setAttribute("aria-label", `Marcar ${p.produto}`);
    caixa.onchange = () => { if (caixa.checked) marcados.add(p.id); else marcados.delete(p.id); desenharEscolha(); };
    li.append(caixa);
  }
  const linha = linhaQueAbre(`#produto/${p.id}`);
  if (p.foto) {
    const mini = el("img", null, "foto-mini");
    mini.alt = "";
    mini.dataset.foto = p.id;
    mostrarFoto(mini, p);
    linha.append(mini);
  }
  const texto = el("div");
  const nome = el("div", p.produto, "nome");
  if (p.kits?.length) {
    const marca = el("span", "kit", "marca-kit");
    marca.title = "Faz parte de: " + p.kits.map((k) => k.nome).join(", ");
    nome.append(" ", marca);
  }
  texto.append(nome);
  // O título do grupo já diz a situação; aqui, só o que muda de um produto para o outro.
  if (["Em andamento", "Falta resolver a licença"].includes(grupo)) texto.append(estadoEl(situacao(p)));
  else if (grupo === ESCOLHER && p.pontos_fracos?.length) {
    texto.append(el("div", `Não passou em: ${p.pontos_fracos.map((c) => c[0].toLowerCase() + c.slice(1)).join(", ")}`, "motivo"));
  }
  linha.append(texto, forcaEl(p.forca_venda));
  const novaAba = el("a", "↗", "nova-aba");
  novaAba.href = `#produto/${p.id}`;
  novaAba.target = "_blank";
  novaAba.title = "Abrir em outra aba";
  novaAba.setAttribute("aria-label", `Abrir ${p.produto} em outra aba`);
  li.append(linha, novaAba);
  return li;
}

function desenharPainel() {
  const p = selecionado && produtos.find((x) => x.id === selecionado);
  $("tela-produto").hidden = !p;
  if (selecionado && estado && !p) { location.hash = "#produtos"; return; } // apagado
  if (!p) return;

  // De onde veio e os vizinhos na lista (D34)
  const [tela, id] = origem.split("/");
  const daLista = ["produtos", "descartados"].includes(origem);
  const volta = daLista ? (descartado(p) ? "descartados" : "produtos") : origem;
  $("pn-volta").textContent = `‹ ${tela === "kit" ? kits.find((k) => k.id === id)?.nome || "Kit" : ROTULO_ROTA[volta]}`;
  $("pn-volta").href = `#${volta}`;
  const vizinhos = emGrupos(descartado(p)).flatMap(([, itens]) => itens);
  const i = vizinhos.findIndex((x) => x.id === p.id);
  for (const [alvo, outro] of [["pn-anterior", vizinhos[i - 1]], ["pn-proximo", i < 0 ? null : vizinhos[i + 1]]]) {
    $(alvo).hidden = !outro;
    if (outro) { $(alvo).href = `#produto/${outro.id}`; $(alvo).title = outro.produto; }
  }

  $("pn-titulo").textContent = p.produto;
  const f = p.forca_venda;
  $("pn-forca").replaceChildren(...(f
    ? [forcaEl(f), el("span", ` de força de venda, ${f.faixa}`, "text-secondary")]
    : [el("span", "Força de venda ainda não medida", "text-secondary")]));
  const noKit = $("pn-kit");
  noKit.replaceChildren();
  if (p.kits?.length) {
    noKit.append(el("span", "Faz parte do ", "text-secondary"));
    p.kits.forEach((k, j) => { if (j) noKit.append(", "); noKit.append(linkIr(k.nome, `#kit/${k.id}`)); });
  }
  noKit.hidden = !p.kits?.length;
  $("pn-foto").dataset.foto = p.id;
  mostrarFoto($("pn-foto"), p);
  $("pn-foto-acao").textContent = p.foto ? "trocar foto" : "adicionar foto";
  $("bt-descartar").hidden = descartado(p) || p.pedido_ativo;
  desenharPasso(p);

  $("pn-descricao").textContent = p.descricao || "";
  preencherDobra("d-variacoes", (p.variacoes || []).map((v) => el("li", v)));
  const dados = $("pn-dados");
  dados.replaceChildren();
  const linha = (rotulo, valor) => {
    if (valor == null || valor === "") return;
    dados.append(el("dt", rotulo, "col-sm-4"), el("dd", valor, "col-sm-8 mb-1"));
  };
  linha("Código", p.codigo);
  linha("Por que vende", p.vantagem_3d);
  linha("Concorrência", p.concorrencia ? ({ media: "média" }[p.concorrencia] || p.concorrencia) : null);
  linha("Preço no mercado", p.preco_mediano ? `${reais(p.preco_mediano)} (mediano)` : null);
  linha("Modelo 3D", p.modelo);
  linha("Licença", VENDA[p.venda]);
  desenharPorque(p);
}

// O bloco de próximo passo (D63): um só, com um botão principal. O que fazer sai da mesma
// `situacao` que agrupa a lista.
function desenharPasso(p) {
  const [rotulo, classe] = situacao(p);
  const fora = descartado(p);
  const parado = p.pedido_ativo || fora;
  const medir = !parado && p.tem_pdf;
  const pronto = rotulo === "Pronto para anunciar";
  const ped = pedidoDe(p);
  const [titulo, texto] = p.pedido_ativo ? [rotulo, ped ? fraseAgora(ped) : ""]
    : fora ? [maiuscula(p.motivo_descarte || "descartado à mão"), "Foi engano? Dá para desfazer."]
    : !p.tem_pdf && !p.forca_venda ? ["Ainda sem força medida", "Meça a força para decidir, ou peça logo o STL e a ficha: leva de 5 a 15 min."]
    : !p.tem_pdf ? ["Quer levar este adiante?", "O agente busca o STL, calcula o custo e escreve o anúncio. Leva de 5 a 15 min."]
    : !p.medido ? ["Próximo passo: imprimir uma unidade", ""]
    : rotulo === "Conferir a licença" ? ["Próximo passo: conferir a licença", ""]
    : p.venda === "proibida" ? ["Próximo passo: comprar a licença", ""]
    : ["Pronto para anunciar", "Baixe a ficha e publique." + (p.foto_do_modelo ? " A foto daqui é do autor do modelo: no anúncio, use a sua." : "")];
  $("pn-passo").className = `proximo ${pronto ? "ok" : fora ? "parado" : classe}`;
  $("pn-passo-titulo").textContent = titulo;
  $("pn-passo-texto").textContent = texto;
  $("pn-passo-texto").hidden = !texto;
  const licenca = !medir ? "" : p.venda === "proibida"
    ? "A licença deste modelo não permite vender. Compre a licença comercial antes de anunciar."
    : p.venda !== "permitida" ? "O agente não confirmou se a licença permite vender. Leia a página do modelo antes de anunciar." : "";
  $("pn-licenca").textContent = licenca;
  $("pn-licenca").hidden = !licenca;

  const url = linkSeguro(p.modelo_url);
  $("pn-modelo").hidden = !url;
  if (url) { $("pn-modelo").href = url; $("pn-modelo").title = p.modelo || "Modelo 3D"; }
  $("bt-baixar").hidden = !p.tem_pdf;
  $("bt-baixar").className = `btn ${pronto ? "btn-primary" : "btn-outline-light"}`;
  $("pn-arquivos").hidden = !url && !p.tem_pdf;

  $("bt-gerar").hidden = parado || p.tem_pdf;
  $("bt-forca").hidden = parado || p.tem_pdf || Boolean(p.forca_venda);
  $("bt-gerar").disabled = $("bt-forca").disabled = Boolean($("aviso-gerar").textContent);
  $("bt-tirar").hidden = !podeTirar(ped);
  $("aviso-gerar").hidden = $("bt-gerar").hidden || !$("aviso-gerar").textContent;
  $("bt-voltar").hidden = !fora || p.pedido_ativo;

  // Já medido: o formulário fica dobrado em "Corrigir peso e tempo".
  const dobra = $("pn-medir-dobra");
  dobra.hidden = !medir || !p.medido;
  $("form-medir").hidden = !medir;
  if (p.medido) { if ($("form-medir").parentElement !== dobra) dobra.append($("form-medir")); }
  else if ($("form-medir").parentElement === dobra) dobra.after($("form-medir"));
}

// Uma seção dobrada: some se vazia; a contagem fica no título.
function preencherDobra(id, itens, texto = "") {
  const d = $(id);
  const ul = d.querySelector("ul");
  const par = d.querySelector("p");
  ul.replaceChildren(...itens);
  if (par) { par.textContent = texto || ""; par.hidden = !texto; }
  d.hidden = !itens.length && !texto;
  const resumo = d.querySelector("summary");
  resumo.querySelector(".contador")?.remove();
  if (itens.length) resumo.append(el("span", String(itens.length), "contador"));
}

// --- kits (D39): 2 ou 3 produtos diferentes vendidos juntos ----------------------
function situacaoKit(k) {
  const ok = k.itens.filter((i) => i.ok).length;
  if (k.situacao === "fechado") return [`Fechado: ${ok} de ${k.itens.length} itens com STL`, "ok"];
  if (k.situacao === "montando") return [`Montando: ${ok} de ${k.itens.length} itens com STL, precisa de 2`, "acao"];
  return ["Não fecha: sobrou menos de 2 itens", "parado"];
}

function desenharListaKits() {
  $("n-kits").textContent = kits.length || "";
  const ul = $("kits-lista");
  ul.replaceChildren();
  if (!kits.length) ul.append(el("li", "Nenhum kit ainda. Para pedir, ligue \"Montar kits\" em Buscar.", "vazio"));
  for (const k of kits) {
    const li = el("li");
    const linha = linhaQueAbre(`#kit/${k.id}`);
    const texto = el("div");
    texto.append(
      el("div", k.nome, "nome"),
      el("div", k.itens.map((i) => i.produto).join(" + "), "motivo"),
      estadoEl(situacaoKit(k)),
    );
    linha.append(texto);
    li.append(linha);
    ul.append(li);
  }
}

const faltaStl = (p) => p && !p.tem_pdf && !p.pedido_ativo && !descartado(p);
const MARKETPLACE = { mercado_livre: "no Mercado Livre", shopee: "na Shopee" };
const decimal = (v) => String(v).replace(".", ",");
function desenharKit() {
  const k = kitAberto && kits.find((x) => x.id === kitAberto);
  $("tela-kit").hidden = !k;
  if (kitAberto && estado && !k) { location.hash = "#kits"; return; } // apagado
  if (!k) return;
  $("kt-titulo").textContent = k.nome;
  const [frase, classe] = situacaoKit(k);
  const aprovados = k.itens.filter((i) => i.ok);
  const semFicha = aprovados.filter((i) => !produtos.find((x) => x.id === i.id)?.tem_pdf);
  const passo = k.situacao !== "fechado" || semFicha.length ? "." : ". Próximo passo: imprimir um de cada.";
  const faltam = k.itens.filter((i) => faltaStl(produtos.find((x) => x.id === i.id)));
  $("kt-buscar").hidden = !faltam.length;
  $("kt-buscar").textContent = `Buscar STL de ${n(faltam.length, "item", "itens")}`;
  $("kt-estado").replaceChildren(estadoEl([frase + passo, classe], "span"));
  $("kt-porque").replaceChildren();
  if (k.por_que_juntos) $("kt-porque").append(k.por_que_juntos);
  $("kt-porque").hidden = !k.por_que_juntos;

  const ul = $("kt-itens");
  ul.replaceChildren();
  for (const i of k.itens) {
    const p = produtos.find((x) => x.id === i.id);
    const est = i.ok ? "ok" : p && descartado(p) ? "falha" : "pendente";
    const forca = p?.forca_venda ? `força de venda ${p.forca_venda.pct}%` : "ainda sem força medida";
    const detalhe = p?.pedido_ativo ? situacao(p)[0]
      : i.ok ? (p?.tem_pdf ? "com STL e ficha" : "com STL; falta a ficha")
        : est === "falha" ? `fora do kit: ${i.motivo_descarte || "descartado à mão"}` : `${forca}; falta buscar o STL`;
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
let porqueDe = { id: null, versao: null }; // o que está na tela: só redesenha quando muda
function desenharPorque(p) {
  const cache = detalhes[p.id];
  const novo = p.id !== porqueDe.id;
  if (novo) document.querySelectorAll("#pn-dobras details, #pn-medir-dobra").forEach((d) => { d.open = false; });
  if (cache && cache.versao === p.atualizada_em) {
    if (novo || porqueDe.versao !== cache.versao) preencherPorque(cache.dados);
    porqueDe = { id: p.id, versao: cache.versao };
    return;
  }
  if (novo) preencherPorque(null); // enquanto carrega, nada do produto anterior
  porqueDe = { id: p.id, versao: null };
  json(`/api/produtos/${p.id}`).then((d) => {
    detalhes[p.id] = { versao: p.atualizada_em, dados: d.justificativa };
    if (selecionado !== p.id) return;
    preencherPorque(d.justificativa);
    porqueDe = { id: p.id, versao: p.atualizada_em };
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

// "1 anúncio(s)" -> "1 anúncio"; "3 pedido(s)" -> "3 pedidos"
const maiuscula = (t) => t[0].toUpperCase() + plural(t.slice(1));
const plural = (t) => String(t || "").replace(/(\d+) ([\p{L}]+)\(s\)/gu, (_, k, nome) => `${k} ${nome}${k === "1" ? "" : "s"}`);

function preencherPorque(j) {
  // Critérios: uma linha cada (D33, D63). A regra só aparece no que falhou; as outras estão no
  // Guia. Os que ainda não têm dado, pelo mesmo motivo, dividem a linha.
  const lista = $("pn-criterios-lista");
  lista.replaceChildren();
  const linhas = [];
  for (const c of j?.criterios || []) {
    const junto = c.estado === "pendente" && linhas.find((x) => x.estado === "pendente" && x.resultado === c.resultado);
    if (junto) junto.nomes.push(c.criterio.toLowerCase());
    else linhas.push({ ...c, nomes: [c.criterio] });
  }
  for (const c of linhas) {
    const li = el("li", null, c.estado);
    const texto = el("span");
    texto.append(el("b", c.nomes.join(" e ") + ": "), plural(c.resultado));
    if (c.estado === "falha") texto.append(el("span", `regra: ${c.regra}`, "regra"));
    const sinal = el("span", SINAL[c.estado], "sinal");
    sinal.setAttribute("role", "img");
    sinal.setAttribute("aria-label", { ok: "passou", falha: "não passou", pendente: "ainda sem dado" }[c.estado]);
    li.append(sinal, texto);
    lista.append(li);
  }
  if (j && !linhas.length) lista.append(el("li", "Cadastrado à mão, ainda sem pesquisa.", "text-secondary"));
  $("pn-criterios").hidden = !lista.children.length;

  preencherDobra("d-impressos", (j?.impressos || []).map((r) => {
    const li = el("li");
    const tirar = el("button", "Desmarcar", "btn btn-link btn-sm p-0");
    tirar.setAttribute("aria-label", `Desmarcar: ${r.titulo}`);
    tirar.onclick = comErro(() => marcarImpresso(r, false));
    const acoes = el("span", null, "acoes-ref");
    acoes.append(tirar);
    li.append(link(r.titulo, r.url), acoes);
    return li;
  }));
  preencherDobra("d-anuncios", (j?.anuncios || []).map((a) => {
    const li = el("li");
    li.append(link(a.titulo, a.url), el("span", reais(a.preco) + (a.vendidos ? `, ${a.vendidos}` : ""), "motivo"), acoesReferencia(a));
    return li;
  }), j?.resumo_procura);
  preencherDobra("d-modelos", (j?.modelos || []).map((m) => {
    const li = el("li");
    li.append(link(m.titulo, m.url), el("span", `${m.plataforma}, ${VENDA[m.venda] || m.venda}`, "motivo"), acoesReferencia(m));
    return li;
  }), j?.justificativa_modelo);
  preencherDobra("d-alta", (j?.evidencias || []).map((e) => {
    const li = el("li");
    li.append(link(e.evidencia, e.url), el("span", e.fonte, "motivo"));
    return li;
  }), j?.motivo_em_alta);
  preencherDobra("d-cuidados", (j?.alertas || []).map((a) => el("li", a)));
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
  ol.closest("details").hidden = !lista.length;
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
  if (!estado) return; // o máximo vem da API
  const cats = categoriasDigitadas();
  const qtd = Number($("g-qtd").value) || 1;
  const kits = $("g-kits").checked;
  // D54: até 10 produtos ou até 3 kits por garimpo (a API confere de novo)
  const max = (kits ? estado.max_kits_garimpo : estado.max_produtos_garimpo) || 3;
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
// Trocar a categoria ou ligar kits muda o máximo: a quantidade acompanha. Digitada acima dele,
// a prévia avisa.
function ajustarQtd() {
  desenharPrevia();
  if (Number($("g-qtd").max) && Number($("g-qtd").value) > Number($("g-qtd").max)) { $("g-qtd").value = $("g-qtd").max; desenharPrevia(); }
}
$("g-categoria").oninput = ajustarQtd;
$("g-qtd").oninput = desenharPrevia;

function desenharAjudaKits() {
  const ligado = $("g-kits").checked;
  ajustarQtd();
  $("g-qtd-rotulo").textContent = ligado ? "Quantos kits" : "Quantos produtos diferentes";
  $("g-qtd-ajuda").textContent = ligado ? "Cada kit junta 2 ou 3 produtos diferentes." : "Todos vão para a lista, com a força de venda.";
}
$("g-kits").onchange = desenharAjudaKits;
// D63: "Detalhar a ideia" diz quantos campos de dentro estão preenchidos.
function desenharMais() {
  const cheios = ["g-uso", "g-palavras"].filter((id) => $(id).value.trim()).length;
  $("g-mais").querySelector("summary").textContent = "Detalhar a ideia" + (cheios ? `, ${n(cheios, "campo preenchido", "campos preenchidos")}` : "");
}
$("g-uso").oninput = desenharMais;
$("g-palavras").oninput = desenharMais;
desenharAjudaKits();

// --- referência da busca (D61) ------------------------------------------------
const AJUDA_STL = "O agente lê só as medidas: diga também o que é a peça.";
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
  desenharMais();
  $("g-mais").open = false;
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
const ETAPAS_FORCA = [["Força de venda", "mede a procura e os preços no Mercado Livre e na Shopee"]]; // D67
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

  // D67: o garimpo só mede a força. Os de antes, sem a linha "Candidatos:", iam até a ficha.
  const soForca = pedido.tipo === "forca" || (pedido.tipo === "garimpo" && /^Candidatos: /m.test(pedido.log || ""));
  const ETAPAS = soForca ? ETAPAS_FORCA : ETAPAS_PRODUTO;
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
      radar.detalhe = `${n(Number(m[1]), "novo", "novos")}, ${n(Number(m[2]), "já conhecido", "já conhecidos")}`;
    } else if ((m = l.match(/^\[(\d+)\] (.+?)(?: \(força \S*\))?$/))) {
      atual = produtos.find((x) => x.nome === m[2]);
      if (atual) atual.etapas = ETAPAS.map(novaEtapa); // nova tentativa: recomeça
      else { atual = { nome: m[2], etapas: ETAPAS.map(novaEtapa) }; produtos.push(atual); }
    } else if (!atual) continue;
    else if ((m = l.match(/^erro na pesquisa, pulando: (.+)/))) {
      const i = atual.etapas.findIndex((e) => e.estado === "rodando");
      if (i >= 0) marcar(i, "erro", m[1]);
      atual.etapas.forEach((e) => { if (e.estado === "aguardando") e.estado = "pulado"; });
    }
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
  if (!produtos.length && !radar) produtos.push({ nome: null, etapas: ETAPAS.map(novaEtapa) });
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

// D63: o produto que está rodando mostra as etapas; os outros, uma linha com o resultado.
function resumoEtapas(etapas) {
  const ruim = etapas.find((e) => e.estado === "descartado" || e.estado === "erro");
  if (ruim?.estado === "erro") return [`Parou em ${ruim.nome}. Continua na lista, para pedir de novo.`, "atencao"];
  if (ruim) return [plural(`Descartado: ${ruim.detalhe}`), "parado"];
  if (etapas.every((e) => e.estado === "feito")) return [etapas.length > 1 ? "Ficha pronta" : maiuscula(etapas[0].detalhe || "força medida"), "ok"];
  return ["Esperando a vez", "parado"];
}

// Etapas de um pedido; o nome de cada produto abre a tela dele.
function conteudoPedido(p, alvo) {
  if (p.status === "recusado" && p.motivo) alvo.append(el("div", p.motivo, "small text-danger"));
  if (p.status !== "recusado" && (p.log || p.status === "rodando")) { // na fila: nada a mostrar ainda
    const { radar, produtos: itens } = lerEtapas(p);
    if (radar && (ativoPed(p) || radar.estado !== "feito")) alvo.append(listaEtapas([radar]));
    for (const item of itens) {
      const achado = item.nome && produtos.find((x) => x.produto === item.nome);
      if (achado) {
        const a = el("a", item.nome, "fw-medium d-inline-block mt-2");
        a.href = `#produto/${achado.id}`;
        alvo.append(a);
      } else if (item.nome) alvo.append(el("div", item.nome, "fw-medium mt-2"));
      const comEtapas = !item.nome || item.etapas.some((e) => e.estado === "rodando");
      alvo.append(comEtapas ? listaEtapas(item.etapas) : estadoEl(resumoEtapas(item.etapas)));
    }
    if (radar && radar.estado === "feito" && !itens.length && p.status !== "rodando") {
      alvo.append(el("div", "A busca não trouxe nenhum produto. Tente outra ideia ou categoria.", "small text-secondary"));
    }
    if (radar && itens.length && !ativoPed(p) && itens[0].etapas.length === 1) {
      const escolher = el("div", null, "mt-2");
      escolher.append(linkIr("Escolher o que levar adiante", "#produtos"));
      alvo.append(escolher);
    }
  }
  if (!ativoPed(p) && /kit\(s\)/.test(p.descricao)) {
    const verKits = el("div", null, "mt-2");
    verKits.append(linkIr("Ver kits", "#kits"));
    alvo.append(verKits);
  }
  if (p.log) {
    const det = el("details", null, "small mt-1 mais");
    det.append(el("summary", "Registro técnico"), el("pre", p.log));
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
const tituloPedido = (p) => plural(p.descricao).replace(/^Garimpo completo \(Radar\) com meta de/, "Garimpo de")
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
  if (n) extra += plural(`. ${n} descartado(s) pelos critérios de venda`);
  else if (p.status === "erro" || p.status === "interrompido") extra += `. ${maiuscula(motivoCurto(p))}`;
  topo.append(el("div", extra, "small text-secondary"));
  return topo;
}

// D67: o que roda primeiro, depois a fila na ordem em que vai rodar.
const emOrdem = (ativos) => [...ativos].sort((a, b) => (b.status === "rodando") - (a.status === "rodando")
  || new Date(a.criado_em) - new Date(b.criado_em));
const podeTirar = (ped) => ["fila", "aguardando"].includes(ped?.status);
async function tirarDaFila(ped) {
  await chamar(`/api/pedidos/${ped.id}/cancelar`, { method: "POST" });
  avisar(`Tirado da fila: ${tituloPedido(ped)}.`, "success");
  await atualizar();
}

// Rodando e na fila: abertos, no alto. Os que terminaram: fechados, um clique abre.
function desenharPedidos(lista) {
  const ativos = emOrdem(lista.filter(ativoPed));
  const anteriores = lista.filter((p) => !ativoPed(p));
  $("n-andamento").hidden = !ativos.length;
  $("n-andamento").textContent = ativos.length;
  $("sem-pedidos").hidden = lista.length > 0;
  $("bloco-anteriores").hidden = !anteriores.length;

  // O que a pessoa abriu ou fechou continua assim depois da atualização automática; o
  // último pedido começa aberto, porque é o resultado que ela veio ver.
  const antes = new Map([...document.querySelectorAll("#pedidos details[data-id]")].map((d) => [d.dataset.id, d.open]));

  const caixa = $("pedidos-ativos");
  caixa.replaceChildren();
  for (const p of ativos) {
    const bloco = el("div", null, "pedido-ativo");
    bloco.append(topoPedido(p), el("p", fraseAgora(p), "mb-1"));
    conteudoPedido(p, bloco);
    if (podeTirar(p)) {
      const b = el("button", "Tirar da fila", "btn btn-link btn-sm p-0");
      b.setAttribute("aria-label", `Tirar da fila: ${tituloPedido(p)}`);
      b.onclick = comErro(() => tirarDaFila(p));
      bloco.append(b);
    }
    caixa.append(bloco);
  }

  const ul = $("pedidos");
  ul.replaceChildren();
  for (const p of anteriores) {
    const li = el("li");
    const det = el("details");
    det.dataset.id = p.id;
    det.open = antes.get(p.id) ?? p === anteriores[0];
    const resumo = el("summary");
    resumo.append(topoPedido(p));
    det.append(resumo);
    conteudoPedido(p, det);
    li.append(det);
    ul.append(li);
  }
}

// --- o que está acontecendo agora (D34, enxuto em D63) ---------------------------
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
    if (e) return it.nome ? `${e.nome} de ${it.nome}` : e.nome;
  }
  return radar && radar.estado === "feito" ? "avaliando os produtos encontrados" : "começando";
}
function fraseAgora(ped) {
  if (ped.status === "aguardando") {
    return `${maiuscula(ped.motivo || "a IA grátis parou")}. `
      + `Tenta de novo sozinho às ${hora(ped.tentar_em)} (tentativa ${ped.tentativas} de 6). O que já foi feito está salvo.`;
  }
  if (ped.status === "fila") {
    const lugar = emOrdem(pedidos.filter((x) => x.status === "fila")).findIndex((x) => x.id === ped.id) + 1;
    return `${lugar}º da fila. Começa sozinho.`;
  }
  return `Agora: ${etapaAtual(ped)}. Começou ${desde(ped.iniciado_em || ped.criado_em)}.`;
}
const ROTULO_ROTA = { produtos: "Produtos", descartados: "Descartados", kits: "Kits", andamento: "Andamento" };
const linkIr = (texto, hash) => { const a = el("a", texto); a.href = hash; return a; };
// Plural simples: "1 produto", "2 produtos".
const n = (k, um, varios) => `${k} ${k === 1 ? um : varios}`;

// Uma linha no alto, só com pedido ativo. Some em Andamento e no produto dele, que já dizem.
function desenharAgora() {
  const ativos = emOrdem(pedidos.filter(ativoPed));
  const atual = ativos.find((x) => x.status === "rodando") || ativos.find((x) => x.status === "aguardando") || ativos[0];
  const jaDito = aba === "andamento" || (selecionado && atual?.produto_id === selecionado);
  $("agora").hidden = !atual || jaDito;
  if (!atual) return;
  const [texto, classe] = STATUS_PEDIDO[atual.status];
  $("agora-texto").textContent = `${tituloPedido(atual)}, ${texto}${atual.status === "rodando" ? ` ${desde(atual.iniciado_em || atual.criado_em)}` : ""}.`;
  if (ativos.length > 1) $("agora-texto").textContent += ` Mais ${ativos.length - 1} na fila.`;
  $("agora-texto").className = `estado ${classe}`;
}

async function pedir(corpo, sucesso, acao = null) {
  await postar("/api/pedidos", corpo);
  avisar(sucesso, "success", acao);
  await atualizar();
}
const VER_FILA = ["Ver a fila", async () => { location.hash = "#andamento"; }];

// D67: a mesma ação em vários produtos, um de cada vez. Um que falhe não impede os outros.
async function emLote(ids, fazer, frase, acao) {
  const feitos = [];
  let falha = null;
  for (const id of ids) {
    try { await fazer(id); feitos.push(id); marcados.delete(id); } catch (e) { falha = e; }
  }
  await atualizar();
  if (falha) mostrarErro(new Error(`${feitos.length} de ${ids.length} feitos. ${falha.message}`));
  else avisar(frase(feitos.length), "success", acao(feitos));
}
const pedirEmLote = (tipo, ids) => emLote(ids, (id) => postar("/api/pedidos", { tipo, produto_id: id }),
  (k) => `${n(k, "pedido", "pedidos")} na fila.`, () => VER_FILA);
// Evita o segundo clique enquanto o lote é pedido.
const lote = (botao, fn) => {
  $(botao).onclick = comErro(async () => {
    $(botao).disabled = true;
    try { await fn(); } finally { $(botao).disabled = false; desenharBloqueio(); }
  });
};
lote("bt-lote-stl", () => pedirEmLote("produto", [...marcados]));
lote("bt-lote-forca", () => pedirEmLote("forca", [...marcados].filter((id) => !produtos.find((p) => p.id === id)?.forca_venda)));
lote("bt-lote-descartar", () => emLote([...marcados], (id) => chamar(`/api/produtos/${id}/descartar`, { method: "POST" }),
  (k) => `${n(k, "descartado", "descartados")}.`, (ids) => ["Desfazer", () => desfazerDescarte(...ids)]));
$("bt-lote-limpar").onclick = () => { marcados.clear(); desenharProdutos(); };
lote("kt-buscar", () => pedirEmLote("produto", (kits.find((k) => k.id === kitAberto)?.itens || [])
  .filter((i) => faltaStl(produtos.find((p) => p.id === i.id))).map((i) => i.id)));

// --- ações ------------------------------------------------------------------
lote("bt-gerar", () => pedir({ tipo: "produto", produto_id: selecionado }, "Pedido na fila.", VER_FILA));
lote("bt-forca", () => pedir({ tipo: "forca", produto_id: selecionado }, "Pedido na fila.", VER_FILA));
$("bt-tirar").onclick = comErro(async () => {
  const ped = pedidos.find((x) => x.produto_id === selecionado && podeTirar(x));
  if (ped) await tirarDaFila(ped);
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
  const minutos = Number($("m-horas").value || 0) * 60 + Number($("m-minutos").value || 0);
  if (!minutos) throw new Error("Informe quanto tempo a impressão levou.");
  await pedir(
    { tipo: "medir", produto_id: p.id, gramas: $("m-gramas").value, horas: (minutos / 60).toFixed(2) },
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
async function desfazerDescarte(...ids) {
  for (const id of ids) await chamar(`/api/produtos/${id}/desfazer-descarte`, { method: "POST" });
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

$("busca").oninput = desenharProdutos;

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
      ? `${cats.length} buscas na fila: ${cats.join(", ")}. Já dá para pedir outra.`
      : "Busca na fila. Já dá para pedir outra.";
    await pedir({
      tipo: "garimpo",
      produtos: Number($("g-qtd").value),
      categoria: cats.join(", ") || null,
      kits: $("g-kits").checked,
      referencia: referenciaDigitada(),
    }, sucesso, VER_FILA);
    limparBusca(); // D67: fica aqui, pronto para a próxima busca
    window.scrollTo(0, 0);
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
