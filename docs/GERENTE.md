# Gerente do InkShell

**Desde 27/12: uma conta só. Como o trabalho roda agora: `docs/WORKFLOW.md` (adaptação do pstack).** Curto de propósito (simplificado pelo dono em 14/12). Versão antiga, com o Log de cada merge até #630: `docs/history/GERENTE-until-2026-12-14.md`.

## Começar uma sessão nova (copiar e colar)
```
Você é o GERENTE do InkDOSHub: o terminal InkShell (InkDOSHub/InkShell) e o Hub (InkDOSHub/inkdoshub.github.io).
1. Leia CLAUDE.md, docs/GERENTE.md (com a seção "Passagem") e ROADMAP.md do InkShell, e o ROADMAP.md do Hub
   (não leia código ainda; nunca leia inteiro vendor/, *.tar*, *.wasm).
2. git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:
   PARAR = não faça nada e me avise. seguir = troque a linha para "seguir (gerente: <sessão>, <data>)" num PR pequeno.
3. Veja PRs abertos nos dois repositórios: gh api 'repos/InkDOSHub/<repo>/pulls?state=open'.
   Feche o que estiver na seção "Passagem"; depois pergunte o próximo item.
   Leia o canal com o subgerente: issue #694 (docs/MANAGERS.md).
4. Fale comigo em português simples, curto, com tabela, dizendo se maior ou menor é melhor.
   Medir antes de mudar; nada de chute. Poupar o disco do aparelho (regra do CLAUDE.md).
```

## Passagem (15/12/2026, sessão 013qXTaN → próximo gerente, 17h)
Feito nesta semana (detalhes: `git log` do main de cada repositório e o ROADMAP do Hub):
| Item | Onde | Resultado |
|---|---|---|
| TAB-LIMIT / DANGER-RAM | InkShell #632 #633 | RAM padrão 320 MB; Danger zone até o limite medido do aparelho (iPhone 1024, iPad 2048) |
| Limite por aba (testes/limite) | Hub #139 | iPhone 17 Pro Max 1984 MB (Safari e Tela de Início iguais); iPad A16 3008 MB. Teto fixo de software |
| PDF-TERMINAL | Hub #138 | ferramentas de PDF no qpdf (InkTools); BentoPDF só para OCR |
| BENTO-OCR-ONLY / OCR-TESSERACT | Hub #144 #145 | BentoPDF removido; OCR do InkTools roda Tesseract (tesseract.js) uma página por vez, PDF pesquisável + .txt (1,5 s por página no Chromium) |
| NO-COPIES | Hub #142 | arquivo escolhido > 50 MB toca/lê no lugar, sem cópia; transcrição nunca lê arquivo grande inteiro; modelo baixa enquanto escolhe |
| NO-RECENTS | Hub #143 | apps de documento sem lista Recentes (copiava todo arquivo); rascunho só quando muda; PDF guarda só as marcações (2 kB num PDF de 69 MB) |
| TAB-DROP | InkShell #636 | terminal avisa quando o Safari fechou a aba; README avisa ao lado do link |
| Regra do disco | InkShell #634 | CLAUDE.md: poupar o disco do aparelho |

Pendente:
| Item | O que fazer |
|---|---|
| OLD-PAGES-CACHE | checked 16/12: NOT a 1 h cache. Every file deleted from the Hub since 10/12 is still served by Cloudflare as a static asset (200, `cache-control: public, max-age=0, must-revalidate`, also with a random `?q=`): BentoPDF pages, ArtCraft (`apps/deckcraft/`, `apps/gridcraft/`), Edit PDF; GitHub Pages gives 404 and new files are live (deploy of 15/12 OK). The Workers Builds deploy keeps old assets: owner clears the build cache / redeploys in the Cloudflare dashboard (Workers -> hub), then recheck `/visualizadores/bentopdf/split-pdf` = 404 |
| Teste do dono | transcrever o vídeo de 1,33 GB escolhendo pelo Arquivos (não pelo Fotos); abrir/editar PDF e recuperar marcações no iPhone |
| MEM-WEBKIT video (WebKit) | o editor não habilita Exportar no WebKit Linux do CI (H.264); Chromium OK. Ajustar o teste (vídeo VP9/WebM no WebKit) ou aceitar |
| MEM-WEBKIT check (Chromium) | o caso "Hub check page" estourou 25 min no Chromium uma vez; WebKit OK |
| SWAP-DEFAULT | proposta ao dono, sem resposta: swap no disco padrão 8 → 2 GB (teto de gravação no pior caso) |
| OCR-TESSERACT | testar no iPhone/iPad (só Chromium testado) e com PDF escaneado longo; idiomas só por+eng (outros: adicionar .traineddata.gz em apps/inktools/ocr/lang-data) |
| ARTCRAFT-HANDOFF | done by Hub ARTCRAFT-OUT (editors removed, 7-day copies deleted once on the device); old ArtCraft pages still online only because of OLD-PAGES-CACHE |
| Testes no aparelho | não pedir mais testes de swap (já gastaram 8–12 GB cada); só RAM ou dado que falta |

## Ciclo de um item
1. Medir primeiro (CI do item ou 1 comando para o dono no iPhone/iPad) e achar a causa com dado.
2. Branch `claude/<item>`, PR cedo com "State to continue" no corpo.
3. CI do item verde (motor/disco/rede) → pedir o merge ao dono; squash só depois da autorização dele para aquele PR (dono 27/12). UI/docs → também espera o dono.
4. Atualizar a linha do item no `ROADMAP.md` (no mesmo PR quando der).

## Ferramentas (proxy da sessão na nuvem)
- GitHub só por `gh api` REST (GraphQL bloqueado): criar PR `gh api repos/InkDOSHub/InkShell/pulls -f title=... -f head=... -f base=main -F body=@arquivo`; merge (só depois da autorização do dono para aquele PR) `gh api -X PUT .../pulls/N/merge -f merge_method=squash -f sha=<head>`.
- Apagar branch remoto e ver caches do Actions: bloqueado pelo proxy → o dono faz no site (github.com/InkDOSHub/InkShell/branches).
- CI: `gh api repos/InkDOSHub/InkShell/commits/<sha>/check-runs`; repetir job que caiu por rede: `.../actions/runs/<id>/rerun-failed-jobs`.

## Catálogo WebAssembly (programa novo)
- `overlay/etc/inksoc/wasm-catalog` (TAB): nome, url, sha256, tamanho, licença, arquivos, descrição[, instalados junto].
- Build: `tools/wasm-tools/build.sh` (`b_<nome>`) + `.github/workflows/wasm-tools.yml` → release `wasm-tools-N` só com os arquivos do item.
- Licença em `THIRD_PARTY_LICENSES.md`. GPL só como programa separado, com fonte publicado.
- Arquivos até 8 MB vêm do próprio site (`catalog/`), o resto pelo relay.

## Medir no aparelho do dono
- `inkcheck` (confiabilidade, 10 passos), `realbench` (10 passos reais; usar rodadas 2–3 de uma aba nova), `memtest 2G` (swap), `bench`.
- Comparação com o a-Shell e o PC: só em `docs/COMPARE.md`. Pedidos de usuários: `docs/FEEDBACK.md`.
