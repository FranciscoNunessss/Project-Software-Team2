# AdaptAI · Estado real da extensão para IDE (VS Code)

Atualizado a 30 nov 2026 · @José Moura, com o Claude (agente de IA). Revisão humana por fazer. O nome do ficheiro mantém a data de 20 nov porque o plano o cita assim. Versão em inglês: [ide-real-state-30-nov-2026.md](ide-real-state-30-nov-2026.md).

Só o WS2 (extensão VS Code), contra as tarefas do plano "What Remains (from 28 Nov 2026)". Cada número diz de onde vem. O que não foi verificado está escrito.

## Resumo

1. As tarefas do José Moura no plano estão **feitas no código e testadas de forma automática**: E0, E5, o registo de alterações de IA, L18, UX1 a UX5 e a documentação. E3 e E6 (Plus) não foram começadas. A pedido do José Moura, a extensão passou também a ter as **equipas** (Team Scope) da app web, só para leitura.
2. **Quatro dependem de outras pessoas para cumprirem o critério por inteiro:** E0 precisa do endpoint do E0b (WS4); E5 precisa de ser avaliada no modelo de produção; o registo de IA precisa que o Architecture Owner seja informado; o filtro "IDE tasks" do L18 precisa que o backend o suporte.
3. Extensão: **368 testes, 356 passam, 0 falham, 12 saltam** sem backend; esses 12 de integração passam **12 de 12** com um backend em modo demonstração. Os 5 testes de página em Chromium passam.
4. Backend: **1058 testes** (corrida depois das correções): 1054 passam e 4 falham neste PC Windows por um ficheiro SQLite bloqueado (`WinError 32`), em código que este trabalho não altera. Lint e formatação passam. A cobertura total de 96% é da corrida anterior às correções.
5. **Nada das alterações de 28 a 30 nov foi clicado numa janela real de VS Code.** Foram testadas com o VS Code simulado, em Chromium e contra o backend.
6. O ramo `feature/ide-final` foi enviado, por cima da `develop` (`62a0026`), e o [pull request 103](https://github.com/FranciscoNunessss/Project-Software-Team2/pull/103) para a `develop` está aberto, **por rever e por juntar**.

## 1. Tarefas do plano e critério "Done when"

| Tarefa | Estado | O que existe | O que falta |
| --- | --- | --- | --- |
| E0 · Coach aceite ou recusado | Feito do lado do IDE | Apply e Dismiss no diff do Coach chamam `PUT /api/prompt-coach/{analysis_id}/accepted` com `true` ou `false`, sem texto. 404 e 405 são ignorados. Com testes | O endpoint (E0b, WS4) não está na `develop`: hoje a resposta é 404. O botão **Use this text** da bolha do Coach na página não comunica nada (o critério fala do diff) |
| E5 · Coach para pedidos de código | Feito, não avaliado | Num pedido de código o Coach verifica comportamento esperado, restrições e um teste de aceitação. Regras fixas decidem se é código; os outros pedidos seguem exatamente como antes. Entrada no registo de IA | Avaliação no modelo de produção (precisa de chave); aprovação do plano (G1) |
| Registo de alterações de IA | Feito | `docs/ai-change-log.md` com as entradas do PR #85 (inclui a linha de contexto do projeto) e do E5 | A coluna do Architecture Owner está "Pending": falta avisá-lo no cartão. Congelar a linha de contexto é uma declaração do Product Owner |
| L18 · My progress no IDE | Feito, com dois limites do backend | Três números, radar e tabela das 7 dimensões, objetivo da semana, último padrão, filtro, link para a web, resposta às tarefas sem feedback, disputas no painel de análise | O backend ignora `?surface=ide`, por isso o filtro diz que ainda não pode filtrar. Dimensões, níveis e disputas só aparecem com a rubrica 2.2, e a ativa é a 2.0. O objetivo vê-se mas muda-se na web. Os padrões não têm data: mostra o primeiro a melhorar |
| UX1 · Um só painel | Feito | Analyse, Chat e Progress; Profile, LLM config e Shortcuts em segundo plano. Os fluxos principais sem a paleta de comandos. Os comandos mantêm-se; **Open My progress** abre agora o separador, e o relatório em documento abre por **Open as a document** | Ver numa janela real |
| UX2 · Cores do tema | Feito | Todas as cores vêm do tema do VS Code; contorno e foco visíveis em alto contraste. Visto em Chromium com claro, escuro e os dois de alto contraste | Ver numa janela real |
| UX3 · Walkthrough | Feito | Quatro passos: entrar, primeira análise, Coach, My progress; cada botão corre o comando e completa o passo | Ver numa janela real |
| UX4 · Dica do Coach no editor | Feito | Com texto selecionado num prompt, a barra de estado diz o que parece faltar, por regras locais. Nada é enviado | As regras são simples (inglês e português) e podem errar |
| UX5 · Barra de estado | Feito | Nível e número de tarefas sem feedback; um clique abre Progress | Ver numa janela real |
| Documentação (Essencial) | Feita | Este relatório e a versão inglesa, `docs/vscode-extension.md`, o README da extensão, o manual do utilizador no Drive (EXT-12) e capturas do painel | O manual não tem as capturas dentro, o título no Drive ainda diz 20 Nov, e EXT-09 a EXT-11 não foram revistos nesta ronda |
| Equipas no IDE (pedido de 30 nov, fora do plano; TEAM-01 a TEAM-08) | Feito, só leitura | Separador **Team**: organizações e grupos, dashboard de 4, 8 ou 12 semanas, como o grupo aprende, objetivo da equipa, comparação de grupos, a minha partilha com a vista espelho, e os objetivos das equipas em Progress | Criar grupos, convidar, gerir membros, ligar a partilha, escolher o objetivo e ver quem partilha fazem-se na web: o backend não deixa o token da extensão alterar equipas. Ver numa janela real. Os ecrãs e os textos são do WS3: avisar quem os mantém |
| E3, E6 (Plus) | Não começadas | A base (E1 e E4) existe | Tempo |

## 2. O que foi corrido (30 nov, neste PC)

| Verificação | Resultado |
| --- | --- |
| Testes unitários da extensão (`pnpm test`, VS Code simulado) | 368: 356 passam, 0 falham, 12 saltam |
| Integração contra backend em modo demonstração, PostgreSQL local | 12 de 12 (a das equipas com `ADAPTAI_TEAM_MEMBER_VIEW=true`) |
| Testes de página em Chromium (`pnpm test:page`: `page`, `page-layout`, `navigation`, `progress`, `team`) | Passam, sem erros na página |
| Testes do backend, depois das correções | 1058: 1054 passam e 4 falham (`test_postgres.py`, importação de SQLite, `WinError 32`), com `ADAPTAI_TEST_DATABASE_URL` definida |
| Testes do backend com cobertura, antes das correções | 1032: 4 falham (`test_postgres.py`, importação de SQLite, `WinError 32`); o de segurança por linha precisa da variável `ADAPTAI_TEST_DATABASE_URL`, que o CI define, e passa com ela. Total 96%; os 4 módulos centrais 99% |
| `ruff check` e `ruff format --check` | Passam |
| Ensaio de remoção dos módulos opcionais (Coach e chat) | Sem os módulos: 848 passam, 5 falham e 13 ficam de fora. As 5 falhas são as mesmas da corrida completa (Windows e variável por definir), nenhuma devida à remoção |
| Vistas da extensão contra respostas reais do backend (rubrica 2.2 forçada, dados sintéticos) | Os números, o radar, o objetivo, o padrão e as tarefas pendentes são lidos bem; disputa real respondida e a segunda recusada; `accepted` responde 404 |
| Separador Team com a organização de demonstração (`scripts/seed_demo.py`) | Lista, dashboard, aprendizagem e comparação lidos pelo código da extensão; o grupo com 4 pessoas não mostra números. Com o token, criar, convidar, partilhar e mudar o objetivo respondem 401 |

### 2.1 Problemas encontrados nesta verificação e corrigidos

| Problema | Causa | Correção |
| --- | --- | --- |
| Depois de uma análise, o separador **Analyse** mostrava "Could not display this page" com o Prompt Coach instalado | O cartão do Coach pedia a lista de modelos do chat, que esse separador não tem. Os testes usavam um resultado sem Coach | Corrigido, com teste de página (commit `4800262`) |
| O rótulo "Audience and format" do radar aparecia cortado | Área de desenho estreita | Corrigido, com teste (commit `4800262`) |
| O relatório de progresso em documento deixou de ter como abrir | O comando passou a abrir o separador | Botão **Open as a document**, com teste (commit `19560ac`) |
| O diagnóstico de latência escrevia `other` para o separador e as rotas novas | Lista fixa por atualizar | Corrigido, com teste (commit `19560ac`) |
| 1 dos 11 testes de integração falhava | A `develop` já permite mudar o feedback (L6); o teste esperava recusa | Teste atualizado |

A revisão LLM do PR 103 (30 nov) encontrou mais quatro problemas, corrigidos depois dela:

| Problema | Causa | Correção |
| --- | --- | --- |
| O Coach tratava como código pedidos que não são de código (um guião de filme, um texto com a palavra "terror") | Regras largas, e a distinção de maiúsculas perdida no tipo de erro | Regras estreitadas, com testes (commit `486dea4`). Continuam a ser regras: um pedido de código pode escapar |
| A resposta ao Coach seguia como aceite sem o texto ser substituído, e o Apply a partir de uma análise não seguia | O pedido não dependia do resultado do Apply | Só uma substituição real é reportada, nos dois caminhos (commit `fbf8edb`) |
| Um pedido falhado aparecia como "nenhuma tarefa à espera" | Falha tratada como lista vazia | A página diz que não conseguiu carregar, sem contagem (commit `b2c6f18`) |
| Contestar uma passagem de várias linhas falhava em ficheiros do Windows | Fins de linha diferentes | A passagem é procurada com qualquer fim de linha (commit `e913ecd`) |

## 3. Capturas do painel

São a página da extensão desenhada em **Chromium** com as cores do tema escuro por omissão do VS Code, **não são capturas de uma janela do VS Code**. Analyse e Progress usam respostas de um backend em modo demonstração com dados sintéticos e a rubrica 2.2 forçada; as mensagens do Chat foram escritas para a captura. A de Team é o dashboard da organização de demonstração (`scripts/seed_demo.py`), lido do backend.

| Analyse | Chat | Progress | Team |
| --- | --- | --- | --- |
| ![Separador Analyse](images/ide/panel-analyse.png) | ![Separador Chat](images/ide/panel-chat.png) | ![Separador Progress](images/ide/panel-progress.png) | ![Separador Team, dashboard de um grupo de demonstração](images/ide/panel-team.png) |

## 4. O que não está provado

* Janela real de VS Code: o painel, o walkthrough, a barra de estado, a dica no editor e os temas não foram vistos nem clicados depois destas alterações. O teste longo (`src/selftest.ts`) não foi repetido.
* E5: nenhum modelo real recebeu ainda o prompt novo do Coach.
* Com o aceite da Privacy Policy exigido (o normal em produção), a extensão não aceita nada: diz para aceitar na web. Os testes de integração correram com essa exigência desligada.
* Supabase Auth continua testado só com simulação.
* A revisão de um colega (G3) e o G2 no preview publicado não foram feitos.

## 5. Pedidos a outras pessoas

| Quem | O quê |
| --- | --- |
| Ricardo (WS4) | E0b: o endpoint `accepted`. E `?surface=ide` nas vistas de progresso, devolvendo `range.surface` |
| Architecture Owner | Ser informado das quatro entradas do registo de IA |
| Responsável pela chave de avaliação | Correr a avaliação do Coach (E5) no modelo de produção |
| Um colega | Revisão G3 do pull request 103 |

## 6. Ramo

* `feature/ide-final`, enviado, [pull request 103](https://github.com/FranciscoNunessss/Project-Software-Team2/pull/103), por cima de `origin/develop` `62a0026`, sem commits em falta em relação a ela quando foi aberto. O PR #85 já tinha entrado na `develop`.
* No backend só mudam `prompt_coach.py` e os seus testes. Não há migrações.
* O ramo antigo `feature/ide-ws2` ficou como estava.

## 7. Método

* Ambiente: Windows 11, Node 24, Python 3.12, PostgreSQL em Docker, backend lançado com `.env.example`; contas e dados de teste sintéticos.
* Não foi lido nenhum ficheiro `.env` nem chave. Não foi usado Copilot.
* Guia técnico: [vscode-extension.md](vscode-extension.md).
