# Encurtador de links

Trabalho de Arquitetura de Computadores II (PUC Goiás, AED N2, grupo G5).

Links longos são difíceis de ditar, projetar e digitar, e não dizem quantas pessoas acessaram. Este site cria links curtos, conta os cliques e mostra em tempo real quanto o servidor está trabalhando.

**Aplicação na nuvem:** https://encurtador-e8lj.onrender.com

No plano gratuito o serviço dorme após 15 minutos sem acesso, e o primeiro pedido pode levar cerca de 1 minuto. Sem senha, o site abre no **modo visitante**: cada pessoa cria até 5 links, que ficam guardados só no próprio navegador e expiram em 24 horas. Quem abre um link de visitante vê o endereço de destino antes de continuar. Com a senha de administrador, é possível ver e apagar todos os links e criar links que não expiram.

**Mapa de Arquitetura:** [MAPA_ARQUITETURA.md](MAPA_ARQUITETURA.md)

![Tela de links](docs/links.png)
![Painel](docs/painel.png)

## Rodar no computador (Linux ou Windows)

Pré-requisitos: [Git](https://git-scm.com/downloads) e Docker. No Windows, instale o [Docker Desktop](https://www.docker.com/products/docker-desktop/) e deixe-o aberto. No Linux, instale o Docker Engine (se der erro de permissão, use `sudo` antes de `docker`).

Os comandos são iguais no terminal do Linux e no PowerShell:

```
git clone https://github.com/Joao-PmB/Aplica-o-Docker-na-Nuvem.git
cd Aplica-o-Docker-na-Nuvem
docker build -t encurtador .
docker run -d --name encurtador -p 3000:3000 -v encurtador-dados:/data -e ADMIN_TOKEN=teste123 encurtador
```

Abra http://localhost:3000 para usar o modo visitante, ou clique em **Entrar como administrador** e use a senha `teste123`. Para parar e remover:

```
docker rm -f encurtador
```

| Variável | Para que serve | Padrão |
|---|---|---|
| `ADMIN_TOKEN` | Senha de administrador (obrigatória) | nenhum |
| `PORT` | Porta da aplicação | `3000` |
| `DB_PATH` | Arquivo do banco SQLite | `/data/encurtador.db` |

## Testes automáticos e teste de carga

Pré-requisito: [Node.js](https://nodejs.org) 22.13 ou mais novo.

```
npm ci
npm test
node scripts/teste-carga.mjs http://localhost:3000 teste123
```

O teste de carga compara o site com e sem cache e salva o resultado na pasta `resultados`. Use-o apenas contra a sua própria instalação.

## Rodar na nuvem (Render)

A cada envio para a `main`, o GitHub Actions testa o código no Linux e no Windows e publica a imagem em `ghcr.io/joao-pmb/encurtador:latest`. O Render executa essa imagem pronta.

Pré-requisito: conta no [Render](https://render.com) (plano Free).

1. Clique em **New > Web Service > Existing Image**.
2. Em *Image URL*, cole `ghcr.io/joao-pmb/encurtador:latest`.
3. Escolha o plano **Free**.
4. Em **Advanced**, crie a variável `ADMIN_TOKEN` com uma senha forte e use `/health` em *Health Check Path*.
5. Clique em **Deploy** e espere a mensagem `Your service is live`.

Confira pelo terminal, trocando o endereço pelo do seu serviço:

```
curl https://encurtador-e8lj.onrender.com/health
```

A resposta esperada é `{"status":"ok"}`.

A imagem do grupo é pública, então qualquer pessoa pode usá-la nesses passos. Depois de um novo envio, use **Manual Deploy** no Render para baixar a versão mais recente.

### Prints das etapas

Primeira publicação concluída (o Render define a porta pela variável `PORT`, por isso o log mostra 10000):

![Deploy no Render](docs/render-deploy.png)

Serviço sendo acordado e o site abrindo:

![Serviço no Render](docs/render-acordando.gif)

## Organização do código

| Pasta | Conteúdo |
|---|---|
| `server` | API e redirecionamento (Node, Express, TypeScript) |
| `client` | Interface (React) |
| `tests` | Testes automáticos |
| `scripts` | Teste de carga |
| `docs` | Prints da aplicação e da publicação no Render |
