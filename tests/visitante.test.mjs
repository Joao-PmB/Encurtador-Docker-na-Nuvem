import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { criarApp } from "../dist/server/app.js";

const SENHA = "senha-de-teste";
const pasta = mkdtempSync(join(tmpdir(), "encurtador-visitante-"));
after(() => rmSync(pasta, { recursive: true, force: true }));

let contador = 0;
// Sobe um servidor com banco próprio; devolve funções de apoio e o desligar.
async function servidor(opcoes = {}) {
  const caminhoBanco = opcoes.caminhoBanco ?? join(pasta, `banco-${++contador}.db`);
  const instancia = criarApp({ adminToken: SENHA, caminhoBanco, limitePorMinuto: 1000, ...opcoes, caminhoBanco });
  let srv;
  await new Promise((ok) => (srv = instancia.app.listen(0, "127.0.0.1", ok)));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const admin = { "Content-Type": "application/json", "x-admin-token": SENHA };
  const visitante = (id = randomUUID()) => ({ "Content-Type": "application/json", "x-visitante": id });
  const criar = (cab, url = "https://example.com/pagina") =>
    fetch(`${base}/api/links`, { method: "POST", headers: cab, body: JSON.stringify({ url }) });
  const listar = async (cab) => (await fetch(`${base}/api/links`, { headers: cab })).json();
  const apagar = (cab, codigo) => fetch(`${base}/api/links/${codigo}`, { method: "DELETE", headers: cab });
  const abrir = (codigo, init = {}) => fetch(`${base}/${codigo}`, { redirect: "manual", ...init });
  const desligar = async () => {
    srv.closeAllConnections();
    await new Promise((ok) => srv.close(ok));
    instancia.encerrar();
  };
  return { base, admin, visitante, criar, listar, apagar, abrir, desligar, instancia, caminhoBanco };
}
const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

test("visitante cria link que expira e vê só os próprios", async () => {
  const s = await servidor();
  const a = s.visitante();
  const b = s.visitante();
  const resposta = await s.criar(a);
  assert.equal(resposta.status, 201);
  const { codigo, expira_em } = await resposta.json();
  const horas = (Date.parse(expira_em) - Date.now()) / 3_600_000;
  assert.ok(horas > 23.9 && horas <= 24, `expira em ${horas} h`);

  const deA = await s.listar(a);
  assert.deepEqual(deA.map((l) => l.codigo), [codigo]);
  assert.equal(deA[0].visitante, true);
  assert.equal(deA[0].dono, undefined, "a identificação do visitante não é devolvida");
  assert.deepEqual(await s.listar(b), []);
  await s.desligar();
});

test("visitante não vê links do administrador; administrador vê todos", async () => {
  const s = await servidor();
  const doAdmin = (await (await s.criar(s.admin, "https://example.com/admin")).json()).codigo;
  const a = s.visitante();
  const deA = (await (await s.criar(a)).json()).codigo;
  assert.ok(!(await s.listar(a)).some((l) => l.codigo === doAdmin));
  const todos = await s.listar(s.admin);
  const porCodigo = Object.fromEntries(todos.map((l) => [l.codigo, l]));
  assert.equal(porCodigo[doAdmin].visitante, false);
  assert.equal(porCodigo[doAdmin].expira_em, null);
  assert.equal(porCodigo[deA].visitante, true);
  await s.desligar();
});

test("visitante não apaga link de outro nem do administrador", async () => {
  const s = await servidor();
  const a = s.visitante();
  const b = s.visitante();
  const deA = (await (await s.criar(a)).json()).codigo;
  const doAdmin = (await (await s.criar(s.admin)).json()).codigo;
  assert.equal((await s.apagar(b, deA)).status, 404);
  assert.equal((await s.apagar(b, doAdmin)).status, 404);
  assert.equal((await s.apagar(a, doAdmin)).status, 404);
  // Os dois continuam funcionando.
  assert.equal((await s.abrir(deA)).status, 200);
  assert.equal((await s.abrir(doAdmin)).status, 302);
  // O dono apaga o próprio; o administrador apaga o de qualquer um.
  assert.equal((await s.apagar(a, deA)).status, 204);
  assert.equal((await s.abrir(deA)).status, 404);
  const deB = (await (await s.criar(b)).json()).codigo;
  assert.equal((await s.apagar(s.admin, deB)).status, 204);
  assert.deepEqual(await s.listar(b), []);
  await s.desligar();
});

test("link apagado pelo visitante sai do cache", async () => {
  const s = await servidor();
  const a = s.visitante();
  const codigo = (await (await s.criar(a)).json()).codigo;
  await s.abrir(codigo);
  await s.abrir(codigo);
  assert.equal((await s.apagar(a, codigo)).status, 204);
  assert.equal((await s.abrir(codigo)).status, 404);
  await s.desligar();
});

test("cada visitante tem limite de links", async () => {
  const s = await servidor({ visitante: { linksPorVisitante: 2 } });
  const a = s.visitante();
  assert.equal((await s.criar(a)).status, 201);
  const segundo = (await (await s.criar(a)).json()).codigo;
  const terceiro = await s.criar(a);
  assert.equal(terceiro.status, 409);
  assert.match((await terceiro.json()).erro, /até 2 links/);
  // Outro visitante e o administrador não são afetados.
  assert.equal((await s.criar(s.visitante())).status, 201);
  assert.equal((await s.criar(s.admin)).status, 201);
  // Apagando um, volta a poder criar.
  await s.apagar(a, segundo);
  assert.equal((await s.criar(a)).status, 201);
  await s.desligar();
});

test("limite de links somando todos os visitantes", async () => {
  const s = await servidor({ visitante: { linksDeVisitantes: 3 } });
  for (let i = 0; i < 3; i++) assert.equal((await s.criar(s.visitante())).status, 201);
  assert.equal((await s.criar(s.visitante())).status, 409);
  assert.equal((await s.criar(s.admin)).status, 201, "o administrador continua criando");
  await s.desligar();
});

test("limite de criações por minuto dos visitantes", async () => {
  const s = await servidor({ visitante: { criacoesPorMinuto: 2 } });
  assert.equal((await s.criar(s.visitante())).status, 201);
  assert.equal((await s.criar(s.visitante())).status, 201);
  assert.equal((await s.criar(s.visitante())).status, 429);
  assert.equal((await s.criar(s.admin)).status, 201, "o administrador continua criando");
  await s.desligar();
});

test("endereço inválido de visitante não conta no limite por minuto", async () => {
  const s = await servidor({ visitante: { criacoesPorMinuto: 1 } });
  const a = s.visitante();
  assert.equal((await s.criar(a, "javascript:alert(1)")).status, 400);
  assert.equal((await s.criar(a)).status, 201);
  await s.desligar();
});

test("link de visitante expira: some da lista e para de abrir, mesmo no cache", async () => {
  const s = await servidor({ visitante: { validadeMs: 300 } });
  const a = s.visitante();
  const codigo = (await (await s.criar(a)).json()).codigo;
  assert.equal((await s.abrir(codigo)).status, 200); // entra no cache
  await esperar(400);
  assert.equal((await s.abrir(codigo)).status, 404);
  assert.deepEqual(await s.listar(a), []);
  assert.ok(!(await s.listar(s.admin)).some((l) => l.codigo === codigo));
  // Vencido não ocupa vaga.
  await s.desligar();
});

test("links vencidos não contam nos limites e a limpeza os apaga do banco", async () => {
  const s = await servidor({ visitante: { validadeMs: 200, linksPorVisitante: 1 } });
  const a = s.visitante();
  assert.equal((await s.criar(a)).status, 201);
  assert.equal((await s.criar(a)).status, 409);
  await esperar(300);
  assert.equal((await s.criar(a)).status, 201, "vaga liberada pelo vencimento");
  await esperar(300);
  s.instancia.limparExpirados();
  const db = new DatabaseSync(s.caminhoBanco);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM links").get().n, 0);
  db.close();
  await s.desligar();
});

test("link de visitante mostra o destino antes de sair", async () => {
  const s = await servidor();
  const url = "https://example.com/caminho?a=1&b=2";
  const codigo = (await (await s.criar(s.visitante(), url)).json()).codigo;
  const resposta = await s.abrir(codigo);
  assert.equal(resposta.status, 200);
  assert.match(resposta.headers.get("content-type"), /text\/html/);
  assert.equal(resposta.headers.get("cache-control"), "no-store");
  assert.match(resposta.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(resposta.headers.get("referrer-policy"), "no-referrer");
  assert.equal(resposta.headers.get("location"), null, "não redireciona sozinho");
  const html = await resposta.text();
  assert.ok(html.includes("https://example.com/caminho?a=1&#38;b=2"), "endereço escapado");
  assert.ok(!html.includes("<script"));
  await s.desligar();
});

test("página de aviso escapa caracteres especiais do endereço", async () => {
  const s = await servidor();
  const url = "https://example.com/x?q=a&r=<b>\"c'";
  const codigo = (await (await s.criar(s.visitante(), url)).json()).codigo;
  const html = await (await s.abrir(codigo)).text();
  const destino = html.match(/<p class="destino">(.*)<\/p>/)[1];
  assert.ok(!/[<>"']/.test(destino), destino);
  await s.desligar();
});

test("cliques de visitante são contados (HEAD não conta)", async () => {
  const s = await servidor();
  const a = s.visitante();
  const codigo = (await (await s.criar(a)).json()).codigo;
  await s.abrir(codigo);
  await s.abrir(codigo);
  await s.abrir(codigo, { method: "HEAD" });
  assert.equal((await s.listar(a))[0].cliques, 2);
  await s.desligar();
});

test("link do administrador continua redirecionando direto", async () => {
  const s = await servidor();
  const codigo = (await (await s.criar(s.admin)).json()).codigo;
  const resposta = await s.abrir(codigo);
  assert.equal(resposta.status, 302);
  assert.equal(resposta.headers.get("location"), "https://example.com/pagina");
  await s.desligar();
});

test("identificação de visitante inválida é recusada", async () => {
  const s = await servidor();
  for (const id of ["", "curto", "a".repeat(65), "com espaço 1234567890", "<script>12345678901"]) {
    assert.equal((await fetch(`${s.base}/api/links`, { headers: { "x-visitante": id } })).status, 401, id);
  }
  await s.desligar();
});

test("senha errada é recusada mesmo com identificação de visitante", async () => {
  const s = await servidor();
  const cab = { ...s.visitante(), "x-admin-token": "errada" };
  assert.equal((await fetch(`${s.base}/api/links`, { headers: cab })).status, 401);
  assert.equal((await s.criar(cab)).status, 401);
  await s.desligar();
});

test("limite de chamadas é separado por visitante", async () => {
  const s = await servidor({ limitePorMinuto: 3 });
  const a = s.visitante();
  const b = s.visitante();
  const deA = [];
  for (let i = 0; i < 4; i++) deA.push((await fetch(`${s.base}/api/links`, { headers: a })).status);
  assert.deepEqual(deA, [200, 200, 200, 429]);
  assert.equal((await fetch(`${s.base}/api/links`, { headers: b })).status, 200);
  assert.equal((await fetch(`${s.base}/api/links`, { headers: s.admin })).status, 200);
  await s.desligar();
});

test("links de visitante continuam após reiniciar", async () => {
  const s = await servidor();
  const a = s.visitante();
  const codigo = (await (await s.criar(a)).json()).codigo;
  await s.abrir(codigo);
  await s.desligar();
  const s2 = await servidor({ caminhoBanco: s.caminhoBanco });
  const lista = await s2.listar(a);
  assert.equal(lista[0].codigo, codigo);
  assert.equal(lista[0].cliques, 1);
  assert.equal((await s2.abrir(codigo)).status, 200);
  await s2.desligar();
});

test("banco da versão anterior é atualizado sem perder links", async () => {
  const caminhoBanco = join(pasta, "banco-antigo.db");
  const antigo = new DatabaseSync(caminhoBanco);
  antigo.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE links (
      codigo TEXT PRIMARY KEY, url TEXT NOT NULL,
      cliques INTEGER NOT NULL DEFAULT 0, criado_em TEXT NOT NULL
    );
    INSERT INTO links VALUES ('Abc234', 'https://example.com/antigo', 7, '2026-12-01T00:00:00.000Z');
  `);
  antigo.close();

  const s = await servidor({ caminhoBanco });
  const resposta = await s.abrir("Abc234");
  assert.equal(resposta.status, 302);
  assert.equal(resposta.headers.get("location"), "https://example.com/antigo");
  const [link] = await s.listar(s.admin);
  assert.equal(link.cliques >= 7, true);
  assert.equal(link.visitante, false);
  assert.equal(link.expira_em, null);
  assert.equal((await s.criar(s.visitante())).status, 201);
  await s.desligar();

  // Abrir de novo (colunas já existem) também funciona.
  const s2 = await servidor({ caminhoBanco });
  assert.equal((await s2.listar(s2.admin)).length, 2);
  await s2.desligar();
});
