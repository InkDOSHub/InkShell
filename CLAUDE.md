# InkShell — regras p/ agente

Terminal Alpine Linux no navegador (iPhone Safari, iPad Safari/XeOS). Motor = unkernel (kernel Linux em WebAssembly, `vendor/unkernel/`, Alpine aarch64) + programas WebAssembly do catálogo (`inkwasi*.js`, `wasi*.js`).
Mapa: `docs/ARCHITECTURE.md` e `docs/graph/SUMMARY.md` (ler antes de abrir código; nunca ler inteiro `vendor/`, `*.tar*`, `*.wasm`).
Estado e fila: `docs/STATE.md`, `ROADMAP.md`. Como o gerente trabalha: `AGENTS.md` (antigo: `docs/history/GERENTE.md`). Regras, filas e logs antigos: `docs/history/`.

## Proteção (sempre)
- `main` só por PR (squash). Sem force-push; branch já juntado = nome novo.
- Sem GPL no código próprio servido (página, ponte, worker). Programa GPL só no catálogo, separado, com fonte e licença em THIRD_PARTY_LICENSES. O kernel (GPL-2.0) é o motor autorizado.
- Sem segredos e sem nome/e-mail do dono no repositório.
- Todo merge (dono 30/12 e 31/12): melhora comprovada, testes verdes no commit exato (job vermelho sem relação pode ser ignorado, dizendo qual) e a citação do dono no PR antes de juntar. Detalhes em `AGENTS.md`.
- Lançamento 1.0 (dono 18/12; a beta 1 congelada ficou para trás): consertos e ganho de função, seguindo os princípios do `ROADMAP.md` (mesmo comportamento em todo navegador, curva curta vs Linux/macOS, ganho de função, perto do macOS). Toda hipótese é conferida nos registros do gerente (`docs/history/`, `git log`, ROADMAP, LIMITS, COMPARE) e em número real antes de mudar; decisão antiga do dono só muda com dado novo.
- Poupar o disco do aparelho (dono 15/12; 17/12: pesar, não absoluto): evitar gravação inútil (não regravar o que não mudou, sem gravação periódica sem mudança, ler no lugar quando basta). Cópia que poupa o usuário de trabalho (ex.: cópia da origem para Continuar sem escolher de novo, salvar o Linux ao sair da tela) vale; apagar ao terminar. Teste no aparelho só quando dado real faz falta, apagando o que gravou.

## Jeito de trabalhar
- Dono: português curto e simples, tabela quando ajudar, dizer se maior ou menor é melhor. Commit, PR e docs em inglês.
- Medir antes de mudar: número real, sem chute. Teste rápido no aparelho = 1 comando de copiar e colar p/ o dono; sem resposta em 10 min, rodar o CI do item.
- Rodar só o workflow do item, não a bateria inteira.
- Arquivo servido mudou: subir o `?v=` dele (`app.js`, `unkernel.js`, `uk-*.js`, `overlay.tar`, `inkwasi.js`, `wasi-worker.js`, `sw.js`, `monitor.js`).
- Teste novo termina com `=== SUMMARY ===` (OK/FAIL + números).
- Trabalho 24h (dono 25/12): de madrugada segue normal, com os mesmos portões do dia (CI, merge). Só o que é aprovação pessoal do dono espera por ele.
- Chave: `git show origin/main:ROADMAP.md | grep ^CONTROLE:` — `PARAR` = parar já. Uma sessão gerente por vez, com no máximo 2 agentes, um item cada (`AGENTS.md`; canal = issue #694).
- O histórico de merges é o `git log` do main (título do squash diz item + resultado); não há mais Log manual.
