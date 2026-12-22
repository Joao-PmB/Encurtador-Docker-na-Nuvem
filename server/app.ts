import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import { abrirBanco, type Destino } from "./banco.js";
import { Cache } from "./cache.js";
import { Metricas } from "./metricas.js";

export interface Config {
  adminToken: string;
  caminhoBanco: string;
  pastaCliente?: string;
  limitePorMinuto?: number;
  visitante?: Partial<LimitesVisitante>;
}

// Modo visitante: quem não tem a senha cria links próprios, poucos e temporários.
export interface LimitesVisitante {
  linksPorVisitante: number; // links ativos de cada visitante
  linksDeVisitantes: number; // links ativos de todos os visitantes somados
  criacoesPorMinuto: number; // links criados por todos os visitantes, por minuto
  validadeMs: number; // tempo até o link expirar
}
const LIMITES_VISITANTE: LimitesVisitante = {
  linksPorVisitante: 5,
  linksDeVisitantes: 200,
  criacoesPorMinuto: 30,
  validadeMs: 24 * 60 * 60 * 1000,
};
// Identificação gerada no navegador do visitante (ex.: crypto.randomUUID()).
const FORMATO_VISITANTE = /^[A-Za-z0-9-]{16,64}$/;

const MAX_LINKS = 1000;
const MAX_CACHE = 500;
const MAX_PAINEIS = 50;
// Sem vogais nem caracteres parecidos (0/O, 1/l), para não formar palavras.
const ALFABETO = "bcdfghjkmnpqrstvwxyzBCDFGHJKLMNPQRSTVWXYZ23456789";
const FORMATO_CODIGO = /^[A-Za-z0-9]{6}$/;

function gerarCodigo() {
  let codigo = "";
  for (let i = 0; i < 6; i++) codigo += ALFABETO[randomInt(ALFABETO.length)];
  return codigo;
}

// Aceita apenas http/https e recusa links para o próprio encurtador (laço infinito).
function validarUrl(texto: unknown, hostDoSite: string | undefined): string | null {
  if (typeof texto !== "string" || texto.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(texto.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.host === hostDoSite) return null;
  return url.href;
}

const escapar = (texto: string) =>
  texto.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Links de visitante não redirecionam direto: mostram antes o endereço de destino,
// para ninguém ser levado a um site sem saber (ex.: golpe usando o nosso endereço).
function paginaDeAviso(url: string) {
  const destino = escapar(url);
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Você está saindo do encurtador</title>
<style>
body { margin: 0; color: #222; font: 16px/1.5 Arial, Helvetica, sans-serif; }
main { max-width: 640px; margin: 0 auto; padding: 32px 16px; }
h1 { font-size: 22px; }
.destino { padding: 12px; background: #f2f2f2; border: 1px solid #ccc; border-radius: 3px; overflow-wrap: anywhere; }
a.botao { display: inline-block; margin-top: 16px; padding: 8px 16px; color: #fff; background: #1f5fa8; border-radius: 3px; text-decoration: none; }
</style>
</head>
<body>
<main>
<h1>Você está saindo do encurtador</h1>
<p>Este link foi criado por um visitante. Confira o endereço antes de continuar:</p>
<p class="destino">${destino}</p>
<a class="botao" href="${destino}" rel="noreferrer nofollow">Continuar para o site</a>
</main>
</body>
</html>
`;
}

export function criarApp(config: Config) {
  const banco = abrirBanco(config.caminhoBanco);
  const cache = new Cache<Destino>(MAX_CACHE);
  const limites = { ...LIMITES_VISITANTE, ...config.visitante };
  const metricas = new Metricas();
  const pendentes = new Map<string, number>(); // cliques ainda não gravados
  const paineis = new Set<Response>(); // navegadores com o painel aberto

  const resumoSenha = createHash("sha256").update(config.adminToken).digest();
  const senhaCorreta = (valor: string | undefined) =>
    valor !== undefined &&
    timingSafeEqual(createHash("sha256").update(valor).digest(), resumoSenha);

  const app = express();
  app.disable("x-powered-by");

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Redirecionamento: é a rota que mais trabalha.
  app.get("/:codigo", (req, res, next) => {
    const inicio = performance.now();
    const codigo = req.params.codigo;
    if (!FORMATO_CODIGO.test(codigo)) return next();

    // "x-cache: off" só vale com a senha. No teste, a senha vai nos dois modos,
    // para os dois terem o mesmo custo de verificação.
    const pedido = req.get("x-cache");
    const desligar = pedido !== undefined && senhaCorreta(req.get("x-admin-token")) && pedido === "off";

    let destino: Destino | undefined;
    if (desligar) {
      destino = banco.buscar(codigo);
    } else {
      destino = cache.buscar(codigo);
      if (destino !== undefined) {
        metricas.acertos++;
      } else {
        destino = banco.buscar(codigo);
        if (destino !== undefined) {
          metricas.falhas++;
          cache.guardar(codigo, destino);
        }
      }
    }

    // Link de visitante vencido: some na hora, mesmo antes da limpeza periódica.
    if (destino?.expiraEm && destino.expiraEm <= new Date().toISOString()) {
      cache.remover(codigo);
      pendentes.delete(codigo);
      banco.apagar(codigo);
      destino = undefined;
    }

    if (destino === undefined) {
      res.status(404).type("text/plain").send("Link não encontrado.");
      return;
    }
    if (desligar) metricas.semCache++;
    if (req.method === "GET") pendentes.set(codigo, (pendentes.get(codigo) ?? 0) + 1);

    // no-store: o navegador sempre volta aqui, então todo clique é contado.
    res.set("Cache-Control", "no-store");
    if (destino.visitante) {
      res.set({
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex",
      });
      res.type("html").send(paginaDeAviso(destino.url));
    } else {
      res.redirect(302, destino.url);
    }
    metricas.registrar(performance.now() - inicio);
  });

  // Limite de chamadas por minuto. Vem antes da senha para dificultar adivinhação.
  // Quem manda a senha conta pelo endereço; o visitante, pela própria identificação,
  // para visitantes atrás do mesmo proxy não dividirem o limite.
  const limite = config.limitePorMinuto ?? 120;
  const chamadas = new Map<string, number>();
  let criacoesDeVisitantes = 0;
  const zerarLimite = setInterval(() => {
    chamadas.clear();
    criacoesDeVisitantes = 0;
  }, 60_000);
  const limitar = (req: Request, res: Response, next: NextFunction) => {
    const visitante = req.get("x-visitante");
    const chave = req.get("x-admin-token") === undefined && visitante !== undefined
      ? `visitante:${visitante}`
      : `ip:${req.ip ?? "desconhecido"}`;
    const total = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, total);
    if (total > limite) {
      res.status(429).json({ erro: "Muitas tentativas. Aguarde um minuto." });
      return;
    }
    next();
  };

  // Com a senha: administrador (dono = null). Sem a senha: visitante identificado.
  const identificar = (req: Request, res: Response, next: NextFunction) => {
    const senha = req.get("x-admin-token");
    if (senha !== undefined) {
      if (!senhaCorreta(senha)) {
        res.status(401).json({ erro: "Senha incorreta." });
        return;
      }
      res.locals.dono = null;
      return next();
    }
    const visitante = req.get("x-visitante");
    if (visitante === undefined || !FORMATO_VISITANTE.test(visitante)) {
      res.status(401).json({ erro: "Entre com a senha ou use o modo visitante." });
      return;
    }
    res.locals.dono = visitante;
    next();
  };

  app.use("/api/links", limitar, identificar, express.json({ limit: "10kb" }));

  app.get("/api/links", (_req, res) => {
    const dono: string | null = res.locals.dono;
    const agora = new Date().toISOString();
    const links = (dono === null ? banco.listar(agora) : banco.listarDoDono(dono, agora)).map((link) => ({
      ...link,
      cliques: link.cliques + (pendentes.get(link.codigo) ?? 0),
    }));
    res.json(links);
  });

  app.post("/api/links", (req, res) => {
    const dono: string | null = res.locals.dono;
    const url = validarUrl(req.body?.url, req.get("host"));
    if (!url) {
      res.status(400).json({ erro: "Endereço inválido. Use um link que comece com http:// ou https://." });
      return;
    }
    if (banco.contar() >= MAX_LINKS) {
      res.status(409).json({ erro: "Limite de links atingido. Apague algum." });
      return;
    }
    let expiraEm: string | null = null;
    if (dono !== null) {
      const agora = new Date();
      const iso = agora.toISOString();
      if (banco.contarDoDono(dono, iso) >= limites.linksPorVisitante) {
        res.status(409).json({ erro: `Cada visitante pode ter até ${limites.linksPorVisitante} links. Apague algum.` });
        return;
      }
      if (banco.contarDeVisitantes(iso) >= limites.linksDeVisitantes) {
        res.status(409).json({ erro: "O modo visitante está cheio agora. Tente mais tarde." });
        return;
      }
      if (criacoesDeVisitantes >= limites.criacoesPorMinuto) {
        res.status(429).json({ erro: "Muitos links criados agora. Aguarde um minuto." });
        return;
      }
      criacoesDeVisitantes++;
      expiraEm = new Date(agora.getTime() + limites.validadeMs).toISOString();
    }
    let codigo = gerarCodigo();
    while (banco.buscar(codigo) !== undefined) codigo = gerarCodigo();
    banco.inserir(codigo, url, dono, expiraEm);
    res.status(201).json({ codigo, url, expira_em: expiraEm });
  });

  app.delete("/api/links/:codigo", (req, res) => {
    const dono: string | null = res.locals.dono;
    const { codigo } = req.params;
    // O visitante só apaga os próprios links; os dos outros parecem não existir.
    const apagou = dono === null ? banco.apagar(codigo) : banco.apagarDoDono(codigo, dono);
    if (apagou) {
      cache.remover(codigo);
      pendentes.delete(codigo);
      res.status(204).end();
    } else {
      res.status(404).json({ erro: "Link não encontrado." });
    }
  });

  // Painel em tempo real (SSE): a conexão fica aberta e o servidor envia os números.
  app.get("/api/metricas", (_req, res) => {
    if (paineis.size >= MAX_PAINEIS) {
      res.status(503).json({ erro: "Muitos painéis abertos." });
      return;
    }
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.flushHeaders();
    res.write(`data: ${JSON.stringify(metricas.resumo(cache.tamanho))}\n\n`);
    paineis.add(res);
    res.on("close", () => paineis.delete(res));
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ erro: "Rota não encontrada." });
  });

  if (config.pastaCliente && existsSync(config.pastaCliente)) {
    app.use(express.static(config.pastaCliente));
  }

  app.use((_req, res) => {
    res.status(404).type("text/plain").send("Página não encontrada.");
  });

  app.use((erro: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = erro.status ?? 500;
    if (status >= 500) console.error(erro);
    res.status(status).json({ erro: status < 500 ? "Pedido inválido." : "Erro interno." });
  });

  const gravarCliques = () => {
    if (pendentes.size === 0) return;
    banco.somarCliques(pendentes);
    pendentes.clear();
  };
  const gravacao = setInterval(() => {
    try {
      gravarCliques();
    } catch (erro) {
      console.error("Falha ao gravar cliques, tentarei de novo:", erro);
    }
  }, 2000);

  // Apaga os links de visitante vencidos (do banco e do cache).
  const limparExpirados = () => {
    for (const codigo of banco.apagarExpirados(new Date().toISOString())) {
      cache.remover(codigo);
      pendentes.delete(codigo);
    }
  };
  const limpeza = setInterval(() => {
    try {
      limparExpirados();
    } catch (erro) {
      console.error("Falha ao apagar links vencidos:", erro);
    }
  }, 60_000);

  const medicao = setInterval(() => {
    metricas.fecharSegundo();
    if (paineis.size === 0) return;
    const mensagem = `data: ${JSON.stringify(metricas.resumo(cache.tamanho))}\n\n`;
    for (const painel of paineis) painel.write(mensagem);
  }, 1000);

  const encerrar = () => {
    for (const temporizador of [zerarLimite, gravacao, limpeza, medicao]) clearInterval(temporizador);
    for (const painel of paineis) painel.end();
    metricas.parar();
    gravarCliques();
    banco.fechar();
  };

  return { app, encerrar, limparExpirados };
}
