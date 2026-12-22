import { useCallback, useEffect, useState, type FormEvent } from "react";

interface Link {
  codigo: string;
  url: string;
  cliques: number;
  visitante: boolean;
  expira_em: string | null;
}

const CHAVE = "senha";
const CHAVE_VISITANTE = "visitante";

// Identificação do visitante: fica guardada só neste navegador.
function identificacaoDoVisitante() {
  let id = localStorage.getItem(CHAVE_VISITANTE);
  if (!id) {
    // randomUUID só existe em HTTPS ou localhost; fora disso, 16 bytes aleatórios.
    id = crypto.randomUUID?.() ??
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(CHAVE_VISITANTE, id);
  }
  return id;
}

function expira(link: Link) {
  if (!link.expira_em) return "Não expira";
  const minutos = Math.max(0, Math.round((Date.parse(link.expira_em) - Date.now()) / 60_000));
  return minutos >= 60 ? `em ${Math.round(minutos / 60)} h` : `em ${minutos} min`;
}

export function Links() {
  const [senha, setSenha] = useState(sessionStorage.getItem(CHAVE) ?? "");
  const [visitante] = useState(identificacaoDoVisitante);
  const [campoSenha, setCampoSenha] = useState("");
  const [url, setUrl] = useState("");
  const [links, setLinks] = useState<Link[]>([]);
  const [aviso, setAviso] = useState("");
  const [copiado, setCopiado] = useState("");
  const admin = senha !== "";

  const sair = useCallback(() => {
    sessionStorage.removeItem(CHAVE);
    setSenha("");
    setLinks([]);
  }, []);

  // Faz a chamada à API e devolve null se algo deu errado.
  const chamar = useCallback(
    async (caminho: string, opcoes: RequestInit = {}) => {
      try {
        const resposta = await fetch(caminho, {
          ...opcoes,
          headers: {
            "Content-Type": "application/json",
            ...(admin ? { "x-admin-token": senha } : { "x-visitante": visitante }),
          },
        });
        if (!resposta.ok) {
          const corpo = await resposta.json().catch(() => ({}));
          setAviso(corpo.erro ?? "Algo deu errado.");
          if (resposta.status === 401 && admin) sair();
          return null;
        }
        return resposta;
      } catch {
        setAviso("Sem conexão com o servidor.");
        return null;
      }
    },
    [admin, senha, visitante, sair],
  );

  const carregar = useCallback(async () => {
    const resposta = await chamar("/api/links");
    if (resposta) setLinks(await resposta.json());
  }, [chamar]);

  useEffect(() => {
    carregar();
    // Atualiza a contagem de cliques sozinho.
    const intervalo = setInterval(carregar, 5000);
    return () => clearInterval(intervalo);
  }, [carregar]);

  function entrar(evento: FormEvent) {
    evento.preventDefault();
    setAviso("");
    setLinks([]);
    sessionStorage.setItem(CHAVE, campoSenha);
    setSenha(campoSenha);
    setCampoSenha("");
  }

  async function encurtar(evento: FormEvent) {
    evento.preventDefault();
    setAviso("");
    const resposta = await chamar("/api/links", { method: "POST", body: JSON.stringify({ url }) });
    if (!resposta) return;
    setUrl("");
    carregar();
  }

  async function apagar(link: Link) {
    if (!confirm(`Apagar o link /${link.codigo}?`)) return;
    setAviso("");
    if (await chamar(`/api/links/${link.codigo}`, { method: "DELETE" })) carregar();
  }

  async function copiar(codigo: string) {
    const texto = `${location.origin}/${codigo}`;
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(codigo);
      setTimeout(() => setCopiado(""), 2000);
    } catch {
      // Sem HTTPS o navegador bloqueia a cópia automática.
      prompt("Copie o link:", texto);
    }
  }

  return (
    <section>
      {admin ? (
        <p className="modo">Você entrou como <strong>administrador</strong> e vê os links de todos.</p>
      ) : (
        <p className="modo">
          <strong>Modo visitante:</strong> crie até 5 links para testar. Eles ficam guardados só neste
          navegador e expiram em 24 horas. Quem abrir um link seu verá o endereço de destino antes de continuar.
        </p>
      )}

      <form onSubmit={encurtar}>
        <label htmlFor="url">Cole o link que você quer encurtar</label>
        <div className="linha">
          <input id="url" type="url" required placeholder="https://..." value={url}
            onChange={(e) => setUrl(e.target.value)} />
          <button type="submit">Encurtar</button>
        </div>
      </form>
      <p role="alert" className="aviso">{aviso}</p>

      <h2>{admin ? "Todos os links" : "Seus links"}</h2>
      {links.length === 0 ? (
        <p>Nenhum link ainda.</p>
      ) : (
        <div className="rolagem">
          <table>
            <thead>
              <tr>
                <th>Link curto</th><th>Destino</th><th className="numero">Cliques</th>
                <th>Expira</th><th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {links.map((link) => (
                <tr key={link.codigo}>
                  <td><a href={`/${link.codigo}`} target="_blank" rel="noreferrer">/{link.codigo}</a></td>
                  <td className="destino" title={link.url}>{link.url}</td>
                  <td className="numero">{link.cliques.toLocaleString("pt-BR")}</td>
                  <td className="expira">
                    {expira(link)}
                    {admin && link.visitante && <span className="etiqueta">visitante</span>}
                  </td>
                  <td className="acoes">
                    <button onClick={() => copiar(link.codigo)}>
                      {copiado === link.codigo ? "Copiado" : "Copiar"}
                    </button>
                    <button onClick={() => apagar(link)}>Apagar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {admin ? (
        <p><button onClick={sair}>Sair do modo administrador</button></p>
      ) : (
        <details className="entrar">
          <summary>Entrar como administrador</summary>
          <form onSubmit={entrar}>
            <label htmlFor="senha">Senha de administrador</label>
            <div className="linha">
              <input id="senha" type="password" required value={campoSenha}
                onChange={(e) => setCampoSenha(e.target.value)} />
              <button type="submit">Entrar</button>
            </div>
          </form>
        </details>
      )}
    </section>
  );
}
