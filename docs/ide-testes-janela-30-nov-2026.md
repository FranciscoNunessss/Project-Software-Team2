# AdaptAI · Testes da extensão numa janela real do VS Code

30 nov 2026 · @José Moura, com Claude (agente de IA). Revisão humana pendente. **Não substitui o G2** (teste manual do autor) nem a revisão G3.

## Resumo

1. Autoteste longo no VS Code real: **35/40** na primeira corrida e **40/40** nas duas corridas completas seguintes. As 5 falhas da primeira voltaram a aparecer numa repetição no código final (secção 4) e **a causa não é conhecida**.
2. Nos cliques feitos nos painéis, Analyse (Coach), Progress, Team, a dica no editor e a barra de estado funcionaram.
3. Encontraram-se **2 problemas menores** que já vinham da `develop`, **corrigidos depois destes testes** (secção 4), e 2 reparos (R1 corrigido depois, secção 6).
4. Ficou por testar tudo o que exige escrever na janela, o walkthrough e os temas claros.
5. Uma procura de bugs no código encontrou e corrigiu mais defeitos; no código final o autoteste passou **40/40** (secção 6).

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
| R1 | Reparo, corrigido depois (secção 6) | Sem backend, o Progress mostra dois avisos seguidos sobre o mesmo, cada um com **Try again** | separador Progress | não verificado |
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

### Repetição no código final (`a4c4635`)

Perfil novo, modelo local, backend local.

| Corrida | Condições | Resultado |
| --- | --- | --- |
| A | completa, extensão do repositório | **35/40**: C01 a C05 falham só em `oneUndo` |
| B | completa, cópia da extensão com mais registo no autoteste | **38/40**: L08 e L11 falham; C01 a C05 passam |
| C | só L08, L10, L11 e C01 a C05, com a cópia | as 8 passam |

* **C01 a C05.** É o mesmo sintoma da primeira corrida da secção 1, feita antes de qualquer correção, e o ramo não altera o código que sugere e aceita alterações. É portanto uma falha **intermitente, com causa desconhecida**. Nas corridas B e C o registo extra mostra o texto reposto logo após o undo, também com a janela sem foco; a falha não se repetiu com esse registo, por isso não há dados do caso que falha.
* **L08.** O backend respondeu **502** a um `/api/analyze` com o modelo local, como na corrida anterior.
* **L11.** O pedido ao Coach chegou ao backend e teve resposta 200, por isso nenhuma confirmação o bloqueou, mas não apareceu proposta em 150 s. A explicação provável é o modelo não ter devolvido uma reescrita; a resposta não ficou guardada, por isso não está confirmado.
* Nenhuma corrida completa no código final passou as 40. Cada verificação que falhou passou pelo menos uma vez noutra corrida.
* Na corrida A, o registo do VS Code não tem o erro `already has implementation`.

## 5. Não testado

* Walkthrough (UX3).
* Tudo o que exige escrever na janela: login com password, mensagem no Chat, texto na Analyse, contestar uma avaliação.
* **From selection**, **From file**, **From clipboard** e **Open the web app**.
* Tema claro: a captura de ecrã satura os tons claros (também os do próprio VS Code), por isso não dá para avaliar. Precisa de uma pessoa a olhar. Alto contraste claro e um painel mais estreito também ficaram por ver.
* Vista **Sharing** como membro e escolha de modelo externo.
* Avaliação do E5 no modelo de produção: dois exemplos num modelo local não são uma avaliação (o achado B1 da revisão continua aberto).

## 6. Procura de bugs e correções (depois das secções acima)

Revisão do código da extensão pelo agente. Cada defeito abaixo foi reproduzido por um teste que falhou antes da correção e passa depois. Requisitos em [vscode-extension.md](vscode-extension.md) (FIX-01 a FIX-06 e UI-05).

| Requisito | O que estava mal |
| --- | --- |
| FIX-01 | Depois de um `@adaptai /analyse` falhado, **Retry** voltava a enviar um texto mais antigo. Depois de um **Improve the prompt** falhado, a pergunta do Retry anunciava um pedido ao Coach que não era feito |
| FIX-02 | Uma falha do Coach numa análise reutilizada não aparecia em lado nenhum |
| FIX-03 | Um segundo **Improve** que falhava, ou **Tips** pedidas pela análise, apagavam a proposta ainda à espera; o **Apply** não fazia nada |
| FIX-04 | Depois de um pedido ao Coach falhado ou cancelado, era oferecido o texto do pedido anterior |
| FIX-05 | Abrir o relatório a partir do histórico substituía a análise da janela, que perdia o texto, o Coach e as contestações |
| FIX-06 | Terminar a sessão logo após uma verificação não parava o relay |
| UI-05 (era R1) | Sem backend, dois avisos sobre a mesma falha, cada um com **Try again** |

| Verificação, depois das correções | Resultado |
| --- | --- |
| Testes da extensão (`pnpm test`) | 389: 377 passam, 0 falham, 12 saltam sem backend |
| Testes de página em Chromium | passam |
| Integração contra um backend em modo de demonstração | 12/12 |
| Autoteste longo no VS Code real, perfil novo, modelo local, avaliação automática desligada | **40/40** em duas corridas; a segunda no código final |
| Backend (`pytest`, sem alterações no backend) | 1054 passam; 4 falham em `test_postgres.py` com o erro do Windows `WinError 32` |

* **L08 e L11** passaram com a avaliação automática do backend desligada. A explicação provável das falhas anteriores é o modelo local estar ocupado com essa avaliação; não está provado.
* **C01 a C05** passaram nas duas corridas. A falha intermitente continua **sem causa conhecida**.
* **Por decidir:** a pré-visualização da análise fica com o foco. Numa experiência à parte, quando isso acontece o **Ctrl+Z** não chega ao editor. Não está provado que seja a causa de C01 a C05.

### Achados da revisão do PR 105 (1 dez)

Cada um foi reproduzido por um teste que falhou antes da correção e passa depois.

| Achado | O que estava mal | Requisito |
| --- | --- | --- |
| M1 | No painel, um pedido ao Coach que falhava não mostrava nada (já vinha da `develop`) | FIX-02 |
| M2 | O **Apply** podia escrever um texto que nenhum diff tinha mostrado, e aparecia em diffs de outras análises | FIX-03 |
| m1 | O **Retry** podia juntar a sessão do chat à análise de outra sessão, que o backend recusa (introduzido neste ramo) | FIX-01 |

| Verificação, depois destas correções | Resultado |
| --- | --- |
| Testes da extensão (`pnpm test`) | 393: 381 passam, 0 falham, 12 saltam sem backend |
| Testes de página em Chromium | passam |
| Integração contra um backend em modo de demonstração | 12/12 |
| Autoteste longo no VS Code real, perfil novo, modelo local | **40/40** |

Ficaram por ver numa janela real os botões **Apply** e **Dismiss** no título do diff e o fecho do diff anterior. Os achados m2 a m4 e n1 a n3 da revisão continuam abertos.

### Conta, sessão e conversa (1 dez)

Problemas encontrados depois da revisão, na extensão do IDE. Cada um tem um teste que falhou antes da correção e passa depois.

| Requisito | O que estava mal |
| --- | --- |
| FIX-07 | A sessão usada para gerir os tokens passa a valer só para o backend e o início de sessão em que a password foi confirmada |
| FIX-08 | Depois de parar de continuar uma sessão, as análises seguintes eram recusadas pelo backend; uma mensagem podia levar uma análise de outra sessão e falhar |
| FIX-09 | Depois de trocar de conta ou de backend, ou de apagar no histórico a conversa em uso, o chat continuava numa conversa que já não existia para o utilizador |
| FIX-10 | O Coach sobre uma análise anterior a outra não aparecia no painel |

| Verificação | Resultado |
| --- | --- |
| Testes da extensão (`pnpm test`) | 410: 398 passam, 0 falham, 12 saltam sem backend |
| Testes de página em Chromium | passam |
| Integração contra um backend em modo de demonstração | 12/12 |
| FIX-08 a FIX-10 contra um backend em modo de demonstração | falhavam antes e passam depois (scripts temporários, não ficam no repositório) |
| Autoteste longo no VS Code real, perfil novo, modelo local | 40 passos: 35 passaram na primeira corrida; os 5 de aceitar e desfazer (C01 a C05) falharam no desfazer e passaram ao repetir só esses (causa não confirmada; esta alteração não toca no código do diff) |

Não verificado numa janela real: a gestão de tokens, a troca de conta e os apagamentos no histórico. Uma conversa apagada na aplicação web enquanto a janela está aberta continua a dar erro até **New chat**.

### Relay e Accept (1 dez)

Cada defeito tem um teste que falhou antes da correção e passa depois. Requisitos em [vscode-extension.md](vscode-extension.md).

| Requisito | O que estava mal |
| --- | --- |
| FIX-11 | A resposta do relay do LM Studio passa a ficar com o backend e o início de sessão que a pediram |
| FIX-12 | O **Accept** podia escrever a alteração proposta noutra cópia do código selecionado |
| FIX-13 | Com propostas à espera em dois ficheiros, o **Accept** e o **Reject** podiam atuar na que não estava à frente |

| Verificação | Resultado |
| --- | --- |
| Testes da extensão (`pnpm test`) | 424: 412 passam, 0 falham, 12 saltam sem backend |
| Testes de página em Chromium | passam |
| Integração contra um backend em modo de demonstração | 12/12 |
| FIX-12 e FIX-13 no VS Code real (dois passos temporários do autoteste, não ficam no repositório) | falhavam antes e passam depois |
| Autoteste longo no VS Code real, perfil novo, modelo local | **40/40** |

O FIX-11 foi testado contra backends simulados, não numa janela real. Com o código selecionado repetido no ficheiro, uma alteração acima faz o **Accept** não escrever nada, mesmo que o sítio não tenha mudado.

### Segunda revisão dos PRs #104 a #107 (1 dez)

Nova leitura dos quatro PRs pelo agente que escreveu o código (não é uma revisão independente). Cada defeito foi reproduzido por um teste e é corrigido no ramo `fix/ide-review-findings`. Requisitos em [vscode-extension.md](vscode-extension.md).

| Requisito | O que estava mal |
| --- | --- |
| FIX-01 | O **Retry** de uma análise feita por um comando ia para a sessão escolhida depois da falha |
| FIX-03 | O **Apply** do aviso de uma proposta substituída não fazia nada nem o dizia |
| FIX-04 | Depois de um pedido ao Coach falhado, o painel ainda mostrava a proposta anterior |
| FIX-06 | Uma verificação do relay em curso passa a não decidir nada depois de mudar o início de sessão |
| FIX-08 | Uma continuação parada voltava quando uma análise em curso terminava |
| FIX-09 | Apagar um chat na lista de chats não limpava o **Retry**, a continuação nem as análises dele |
| FIX-12, APP-03 | Com a linha selecionada editada, o **Accept** podia escrever no mesmo texto noutro sítio |
| APP-02 | Depois de aceitar a proposta mais recente, o **Accept** pela paleta não chegava a outra ainda à espera |
| FIX-14 (novo) | Um pedido feito antes de mudar de conta ou de backend passa a ser descartado |
| FIX-15 (novo) | O Coach ficava preso numa análise já apagada |

| Verificação | Resultado |
| --- | --- |
| Testes novos | 27: 25 falharam antes do código respetivo; os outros 2 guardam o que tinha de continuar a funcionar |
| Testes da extensão (`pnpm test`) | 451: 439 passam, 0 falham, 12 saltam sem backend |
| Testes de página em Chromium | passam |
| Integração contra um backend em modo de demonstração | 12/12 |
| Autoteste longo no VS Code real, perfil novo, modelo local, com 6 passos temporários (não ficam no repositório) | primeira corrida: 39/46; segunda: **46/46** |

Os 6 passos temporários cobrem o **Accept** com eventos de edição reais, duas propostas à espera e uma análise respondida depois de mudar o endereço do backend.

Na primeira corrida falharam os 5 passos de aceitar e desfazer (C01 a C05) e o passo temporário que usa o desfazer, porque o texto não voltou atrás com o **Ctrl+Z** do autoteste: é a falha intermitente já registada, **sem causa confirmada**. O sétimo falhou por uma condição errada no próprio passo temporário, corrigida antes da segunda corrida.

Não verificado numa janela real: apagar chats e o histórico, o Coach depois disso, a troca de conta e o relay. Uma edição que atravesse o limite das linhas selecionadas (por exemplo, um formatador) faz o **Accept** não escrever nada.

### Correções da revisão do PR #108 (1 dez)

Correções de dois pontos da revisão do #108 (m1 e n1), no mesmo ramo. Requisitos em [vscode-extension.md](vscode-extension.md).

| Requisito | O que estava mal |
| --- | --- |
| FIX-14 | Uma mensagem do chat ou um **Retry** confirmados depois de mudar a conta ou o backend ainda seguiam, e uma resposta a chegar continuava |
| FIX-14, FIX-09 | Uma proposta do Coach anterior a essa mudança, ou de uma análise apagada, ainda podia ser aplicada ou copiada |
| (n1) | O que se limpa depois de apagar estava dividido entre o painel e o `Analyser`; passa a estar num só sítio (`forgetSession`) |

| Verificação | Resultado |
| --- | --- |
| Testes novos | 17: 16 falharam antes do código respetivo; o outro guarda a aplicação de uma proposta depois de apagar outro chat |
| Testes da extensão (`pnpm test`) | 468: 456 passam, 0 falham, 12 saltam sem backend |
| Testes de página em Chromium | passam |
| Integração contra um backend em modo de demonstração | 12/12 |
| Autoteste longo no VS Code real, perfil novo, modelo local, com 5 passos temporários (não ficam no repositório) | 43/45; os 2 que falharam (L04 e C03) passaram ao serem repetidos sozinhos |

Os 5 passos temporários passaram: resposta do chat parada ao mudar o endereço do backend; **Suggest a change** sem diff depois da mesma mudança; **Apply** do Coach sem escrever depois dela; **Apply** sem escrever depois de apagar a sessão (apagada pelo teste através da API, não pelo painel); **Apply** a escrever quando nada mudou.

Na primeira corrida, o L04 falhou por não haver texto selecionado no editor e o C03 por o pedido ao modelo ter falhado ao fim de 65 s. **Causas não confirmadas.**

Não verificado numa janela real: a troca de conta, apagar pelo painel, e os botões do aviso do Coach. Um diff do Coach já aberto continua no ecrã depois de uma mudança; só o **Apply** é recusado. Uma proposta do **Suggest a change** já mostrada não é abrangida por esta verificação.

### Aviso da política de privacidade e Apply/Dismiss na `develop` (6 dez)

Com a `develop` de 6 dez (inclui o #110, E0b, e a aceitação obrigatória da política). Requisitos em [vscode-extension.md](vscode-extension.md).

| Requisito | O que estava mal |
| --- | --- |
| FIX-16 | Entrar ou registar na extensão sem a política aceita não dá token; a mensagem dizia só "Signed in" ou "Account created" e o erro 403 vinha depois. Passa a dizer logo para aceitar a política no browser e entrar de novo |
| ACC-04 | O Apply e o Dismiss do Coach só estavam provados com um substituto do backend; o endpoint já existe (#110) e passa a estar provado contra um backend real |

| Verificação | Resultado |
| --- | --- |
| Testes novos | 3: 2 falharam antes do código (FIX-16); o ACC-04 é de integração e não depende de código novo |
| Testes da extensão (`pnpm test`, com backend) | 471, todos passam, 0 saltados |
| Testes de página em Chromium | 56 passam |
| Integração contra o backend da `develop` | 13/13 |

Não verificado numa janela real do VS Code: a mensagem aparece como aviso do painel. A análise feita com a sessão por cookie (sem token) conta como web no backend; isso não muda aqui.

### Endereço do backend por omissão (6 dez)

Requisito CFG-03 em [vscode-extension.md](vscode-extension.md). A extensão passa a apontar por omissão para o backend publicado (`https://adaptai-team2-api.onrender.com`); a definição `adaptai.backendUrl` continua a mandar, por exemplo `http://127.0.0.1:8000` para um backend local.

| Verificação | Resultado |
| --- | --- |
| Teste novo `cfg_03` | 1: falhou antes do código (valor por omissão `http://127.0.0.1:8000`); confirma o valor no `package.json`, o do código, o do README, um endereço local por definição e `http` para outra máquina continuar recusado |
| Testes da extensão (`pnpm test`, sem backend) | 469: 457 passam, 0 falham, 12 saltam sem backend |
| Testes de página em Chromium | 56 passam |
| Backend publicado, só leituras | `/api/features` 200; `/api/tokens` e `/api/auth/me` respondem 401 (o módulo de tokens existe); `/api/health` demorou 48 s (arranque a frio) |

Não verificado: uma janela real do VS Code a entrar no backend publicado. O primeiro pedido depois de uma pausa pode demorar cerca de um minuto no alojamento gratuito; vários pedidos da extensão têm limites de 10 s e podem falhar nesse caso (ver #111 e I4).

