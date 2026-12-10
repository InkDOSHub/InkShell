# InkShell — regras p/ agente

Terminal Alpine Linux no navegador (iPad XeOS principal, iPhone Safari). Motor = unkernel (kernel Linux em WebAssembly, `vendor/unkernel/`, Alpine aarch64) + programas WASM do catálogo (`inkwasi*.js`, `wasi*.js`). Estrutura: `docs/ARCHITECTURE.md`.

Regras simplificadas pelo dono em 10/12 ("autorizo quebrar a regra das regras: simplificar o CLAUDE.md como proposto"). As regras antigas (pontos, teto de rodadas, autorizações) estão só como histórico em `docs/history/CLAUDE-rules-until-2026-12-10.md`.

## Proteção (sempre)
- Mudança no `main` só por PR (squash). Sem force-push; branch já juntado = nome novo.
- GPL nunca no código próprio servido (página, ponte, worker). Programa GPL só no catálogo WASM, separado, com fonte e licença em THIRD_PARTY_LICENSES. Kernel do unkernel (GPL-2.0) é o motor autorizado.
- Sem segredos (tokens, senhas) no repositório.
- Itens de motor, disco ou rede: CI verde antes de juntar (job vermelho sem relação com o item pode ser ignorado, dizendo qual).
- Itens só de UI (tela, botões, textos): pode juntar sem esperar o CI; o dono testa no iPhone; quebrou = desfazer.

## Jeito de trabalhar
- Resposta ao dono: português curto e simples, tabela quando ajudar, dizer se maior ou menor é melhor. Commit, PR e docs em inglês.
- Entre 00h e 07h (SP) o dono dorme: não esperar resposta, seguir com o próximo passo seguro.
- Antes de pedir rodada longa de CI, preferir 1 comando de copiar e colar p/ o dono medir no iPhone.
- Pedi teste no aparelho e o dono não respondeu em 10 min: rodar sozinho o teste grande (CI do item) sem esperar mais.
- Rodar só os testes do item (workflow do item), não a bateria inteira, quando der.
- Ao mudar arquivo servido: subir o `?v=` dele (`app.js`, `unkernel.js`, `overlay.tar`, `inkwasi.js`, `wasi-worker.js`, `sw.js`, `monitor.js`).
- Teste novo termina com bloco `=== SUMMARY ===` curto (OK/FAIL + números); ler só o resumo.
- Contexto: `docs/graph/SUMMARY.md` antes de abrir código; nunca ler inteiro `vendor/`, `*.tar*`, `*.wasm`.

## Continuidade (qualquer agente pode assumir)
- Commit + push no branch do item a cada passo que funcionou; PR aberto cedo com "Estado p/ continuar".
- Todo merge: 1 linha no Log de `docs/GERENTE.md` (data | PR | item | resultado | próximo).
- Chave: `git show origin/main:ROADMAP.md | grep ^CONTROLE:` — `PARAR` = parar já. Uma sessão gerente por vez.
