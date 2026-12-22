// Banco SQLite. O módulo node:sqlite já vem no Node, sem biblioteca para compilar.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface Link {
  codigo: string;
  url: string;
  cliques: number;
  criado_em: string;
  visitante: boolean;
  expira_em: string | null;
}

// Para onde o link leva e, se for de visitante, quando expira.
export interface Destino {
  url: string;
  visitante: boolean;
  expiraEm: string | null;
}

interface Linha {
  codigo: string;
  url: string;
  cliques: number;
  criado_em: string;
  dono: string | null;
  expira_em: string | null;
}

const paraLink = (linha: Linha): Link => ({
  codigo: linha.codigo,
  url: linha.url,
  cliques: linha.cliques,
  criado_em: linha.criado_em,
  visitante: linha.dono !== null,
  expira_em: linha.expira_em,
});

export function abrirBanco(caminho: string) {
  if (caminho !== ":memory:") mkdirSync(dirname(caminho), { recursive: true });
  const db = new DatabaseSync(caminho);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS links (
      codigo    TEXT PRIMARY KEY,
      url       TEXT NOT NULL,
      cliques   INTEGER NOT NULL DEFAULT 0,
      criado_em TEXT NOT NULL
    );
  `);

  // Bancos criados antes do modo visitante não têm estas colunas: elas são
  // adicionadas aqui, e os links antigos continuam sendo do administrador.
  const colunas = new Set(
    (db.prepare("PRAGMA table_info(links)").all() as { name: string }[]).map((c) => c.name),
  );
  if (!colunas.has("dono")) db.exec("ALTER TABLE links ADD COLUMN dono TEXT");
  if (!colunas.has("expira_em")) db.exec("ALTER TABLE links ADD COLUMN expira_em TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS links_dono ON links (dono)");

  // Consultas preparadas uma única vez e reaproveitadas.
  // Datas em ISO 8601 (UTC) podem ser comparadas como texto.
  const inserir = db.prepare(
    "INSERT INTO links (codigo, url, criado_em, dono, expira_em) VALUES (?, ?, ?, ?, ?)",
  );
  const buscar = db.prepare("SELECT url, dono, expira_em FROM links WHERE codigo = ?");
  const listar = db.prepare(
    "SELECT * FROM links WHERE expira_em IS NULL OR expira_em > ? ORDER BY criado_em DESC",
  );
  const listarDoDono = db.prepare(
    "SELECT * FROM links WHERE dono = ? AND expira_em > ? ORDER BY criado_em DESC",
  );
  const apagar = db.prepare("DELETE FROM links WHERE codigo = ?");
  const apagarDoDono = db.prepare("DELETE FROM links WHERE codigo = ? AND dono = ?");
  const apagarExpirados = db.prepare("DELETE FROM links WHERE expira_em <= ? RETURNING codigo");
  const contar = db.prepare("SELECT COUNT(*) AS total FROM links");
  const contarDoDono = db.prepare(
    "SELECT COUNT(*) AS total FROM links WHERE dono = ? AND expira_em > ?",
  );
  const contarDeVisitantes = db.prepare(
    "SELECT COUNT(*) AS total FROM links WHERE dono IS NOT NULL AND expira_em > ?",
  );
  const somar = db.prepare("UPDATE links SET cliques = cliques + ? WHERE codigo = ?");

  return {
    // dono e expiraEm só existem nos links de visitante.
    inserir: (codigo: string, url: string, dono: string | null = null, expiraEm: string | null = null) => {
      inserir.run(codigo, url, new Date().toISOString(), dono, expiraEm);
    },
    buscar: (codigo: string): Destino | undefined => {
      const linha = buscar.get(codigo) as Pick<Linha, "url" | "dono" | "expira_em"> | undefined;
      return linha && { url: linha.url, visitante: linha.dono !== null, expiraEm: linha.expira_em };
    },
    listar: (agora: string) => (listar.all(agora) as unknown as Linha[]).map(paraLink),
    listarDoDono: (dono: string, agora: string) =>
      (listarDoDono.all(dono, agora) as unknown as Linha[]).map(paraLink),
    apagar: (codigo: string) => Number(apagar.run(codigo).changes) > 0,
    apagarDoDono: (codigo: string, dono: string) => Number(apagarDoDono.run(codigo, dono).changes) > 0,
    // Devolve os códigos apagados, para tirá-los também do cache.
    apagarExpirados: (agora: string) =>
      (apagarExpirados.all(agora) as { codigo: string }[]).map((l) => l.codigo),
    contar: () => (contar.get() as { total: number }).total,
    contarDoDono: (dono: string, agora: string) =>
      (contarDoDono.get(dono, agora) as { total: number }).total,
    contarDeVisitantes: (agora: string) =>
      (contarDeVisitantes.get(agora) as { total: number }).total,
    // Grava vários cliques em uma só transação.
    somarCliques: (pendentes: Map<string, number>) => {
      db.exec("BEGIN");
      try {
        for (const [codigo, quantidade] of pendentes) somar.run(quantidade, codigo);
        db.exec("COMMIT");
      } catch (erro) {
        db.exec("ROLLBACK");
        throw erro;
      }
    },
    fechar: () => db.close(),
  };
}

export type Banco = ReturnType<typeof abrirBanco>;
