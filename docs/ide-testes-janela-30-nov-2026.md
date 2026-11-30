# AdaptAI · Testes da extensão numa janela real do VS Code

30 nov 2026 · @José Moura, com Claude (agente de IA). Revisão humana pendente. **Não substitui o G2** (teste manual do autor) nem a revisão G3.

## Resumo

1. Autoteste longo no VS Code real: **35/40** na primeira corrida e **40/40** nas duas corridas completas seguintes. As 5 falhas da primeira não voltaram a aparecer e **a causa não é conhecida**.
2. Nos cliques feitos nos painéis, Analyse (Coach), Progress, Team, a dica no editor e a barra de estado funcionaram.
3. Encontraram-se **2 problemas menores** que já vinham da `develop`, **corrigidos depois destes testes** (secção 4), e 2 reparos por corrigir.
4. Ficou por testar tudo o que exige escrever na janela, o walkthrough e os temas claros.

## Ambiente

| Item | Valor |
| --- | --- |
| Sistema | Windows 11 |
| VS Code | 1.148.0, perfil e pasta de extensões descartáveis |
| Extensão | 0.3.0, com o mesmo código que a `develop` em `e0e855e` (PR 103) |
| Backend | local, `.env.example`, PostgreSQL em Docker |
| Modelo | `gemma4-12b-qat-uncensored-hauhaucs-balanced` no LM Studio (local) |
| Dados | conta sintética e organização de demonstração (`scripts/seed_demo.py`) |

Nenhum modelo externo foi usado e nenhum `.env` foi lido.

## 1. Autoteste longo (`src/selftest.ts`)

| Corrida | Condições | Resultado |
| --- | --- | --- |
| 1 | perfil novo, extensão do repositório | 35/40 |
| 2 | mesmo perfil, cópia da extensão com mais registo no autoteste | 40/40 |
| 3 | perfil novo, a mesma cópia | 40/40 |

Corridas parciais com a cópia: C01 a C05 (5/5), L10, L11 e C01 a C05 (7/7) e C01 e C02 com a janela sem foco (2/2).

**As falhas da corrida 1 (C01 a C05, "suggest, Accept, um undo").** Nas cinco, o diff abriu, o ficheiro ficou intacto antes do Accept e a alteração foi aplicada; só `oneUndo` deu falso.

* A janela sem foco foi testada como causa e não provoca a falha.
* Nessa corrida, uma confirmação foi respondida na janela com **Send and do not ask again** (não pelo agente). Houve por isso interação humana durante o teste. Não está provado que tenha causado as falhas.
* O autoteste não guardava o texto depois do undo, por isso não há como saber o que ficou no ficheiro.

**Limite do autoteste.** Num perfil novo, pára numa confirmação (L11) até alguém clicar.

## 2. Cliques na janela (extensão do repositório)

| Cenário | Observado | Resultado |
| --- | --- | --- |
| Abrir o painel AdaptAI | Sessão já iniciada com o token do autoteste; separadores visíveis | OK |
| Dica no editor (UX4) | Com o pedido selecionado num `.md`, a barra de estado diz o que falta | OK |
| Coach, pedido de código (E5) | "Write a Python function…": o diff acrescenta **Constraints** e **Acceptance Test** | OK (1 exemplo) |
| Apply na notificação (E0) | Texto substituído, botões do diff desaparecem, pedido `accepted` enviado; o 404 não gera aviso | OK |
| Coach, guião de filme com "terror" (M1) | Pede duração, razão, tom e elemento visual; sem critérios de código | OK (1 exemplo) |
| Dismiss no título do diff | Texto intacto, pedido `accepted` enviado | OK |
| Progress | Números, radar sem rótulos cortados, tabela, objetivo, padrão; **IDE tasks** diz que o servidor ainda não filtra | OK |
| Team, lista e painel | 3 grupos; o de 4 não mostra números; o de 6 mostra | OK |
| Team, 12 semanas e comparação | Semanas sem gente suficiente dizem-no; a tabela de comparação desliza na horizontal | OK |
| Barra de estado (UX5) | O clique abre Progress | OK |
| Alto contraste escuro | Progress, Analyse e Chat com texto legível, bordas e foco visíveis | OK |
| Backend desligado | **Offline** no painel, aviso na barra de estado, mensagem clara | OK, com o reparo R1 |

Em "Tasks without feedback" apareceu 0, por isso responder a feedback não foi testado.

## 3. Problemas encontrados

| # | Gravidade | Problema | Onde | Origem |
| --- | --- | --- | --- | --- |
| P1 | Menor | O participante de chat é registado duas vezes; o VS Code regista `Agent already has implementation: "adaptai.chat"` em cada arranque e o primeiro registo nunca é libertado | `vscode-extension/src/extension.ts:69` | já na `develop` |
| P2 | Menor | A confirmação do Coach diz que o LM Studio local fica "outside your machine"; o backend marca-o como não externo | `vscode-extension/src/analyse.ts:692-693` (todo o fornecedor que não é `demo` conta como externo) | já na `develop` |
| R1 | Reparo | Sem backend, o Progress mostra dois avisos seguidos sobre o mesmo, cada um com **Try again** | separador Progress | não verificado |
| R2 | Reparo | O autoteste num perfil novo precisa de um clique humano | `vscode-extension/src/selftest.ts` | não verificado |

## 4. Correção de P1 e P2

Feita a 30 nov sobre o mesmo código, no ramo `fix/ide-chat-participant-local-models`. Requisitos novos em [vscode-extension.md](vscode-extension.md) (RES-02 e PAR-01); os casos novos de P1 e dos modelos locais falharam antes da correção e passam depois.

| # | O que mudou |
| --- | --- |
| P1 | O participante é registado uma só vez |
| P2 | No Coach, `demo`, Ollama e LM Studio deixam de contar como externos: não há pergunta para uma seleção nem é enviado consentimento. Um fornecedor desconhecido continua a perguntar |
| Ligado a P2 | Um ficheiro inteiro continua a perguntar quando a análise é reutilizada pelo Coach, também com um modelo local. Com um modelo externo e "do not ask again", antes não perguntava |

| Verificação, depois da correção | Resultado |
| --- | --- |
| Testes da extensão (`pnpm test`) | 372: 360 passam, 0 falham, 12 saltam sem backend |
| Integração contra um backend em modo de demonstração | 12/12 |
| Autoteste longo no VS Code real, perfil novo, sem cliques | 39/40; L10 e L11 passam sem parar em nenhuma confirmação; C01 a C05 passam |
| L08, o que falhou | A análise dessa verificação teve um **502** do backend com o modelo local. Repetida sozinha, passou |
| Registo do VS Code | Sem o erro `already has implementation` |

O reparo R2 deixa de se verificar no autoteste com o modelo local. No ramo do fix, os testes da extensão e os testes de página em Chromium foram corridos outra vez e passaram. Os testes do backend e os cliques da secção 2 não foram repetidos (o backend e a página não mudaram).

## 5. Não testado

* Walkthrough (UX3).
* Tudo o que exige escrever na janela: login com password, mensagem no Chat, texto na Analyse, contestar uma avaliação.
* **From selection**, **From file**, **From clipboard** e **Open the web app**.
* Tema claro: a captura de ecrã satura os tons claros (também os do próprio VS Code), por isso não dá para avaliar. Precisa de uma pessoa a olhar. Alto contraste claro e um painel mais estreito também ficaram por ver.
* Vista **Sharing** como membro e escolha de modelo externo.
* Avaliação do E5 no modelo de produção: dois exemplos num modelo local não são uma avaliação (o achado B1 da revisão continua aberto).
