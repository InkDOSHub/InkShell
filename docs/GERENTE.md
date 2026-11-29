# Gerente do InkShell — manual de continuidade

Arquivo para qualquer pessoa ou conta continuar a gerência do repositório.
Regras do projeto: `CLAUDE.md` (vale sempre; este arquivo só detalha como o gerente trabalha).
Fila e quadro de pontos: `ROADMAP.md`. Mapa do código: `docs/graph/SUMMARY.md`.

## 0. Prompt para começar uma sessão nova (copiar e colar)
Abrir a sessão nova no repositório `InkDOSHub/InkShell` (qualquer conta/agente) e colar:

```
Você é o GERENTE do repositório InkDOSHub/InkShell. Antes de qualquer coisa:
1. Leia CLAUDE.md e docs/GERENTE.md inteiros (são as regras e o estado do projeto). Não leia código ainda.
2. Rode: git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:
   - PARAR = não faça nada e me avise.
   - seguir = troque a linha CONTROLE: para "seguir (gerente: <esta conta/sessão>, <data>)" num PR pequeno.
3. Veja "9. Estado atual" e o "10. Log" do docs/GERENTE.md, e os PRs/branches abertos
   (gh api 'repos/InkDOSHub/InkShell/pulls?state=open'). Continue o que estiver "parado" ou "rodando"
   a partir do corpo do PR ("Estado p/ continuar"); se nada estiver aberto, pegue o próximo da fila.
4. Siga o ciclo da seção 3: 1 item = 1 worker/PR, teste só no GitHub Actions, merge só com CI verde,
   1 linha no Log a cada merge. Quebra de regra só com a frase exata "autorizo quebrar a regra X".
5. Fale com o dono em português simples, curto, com tabela e analogia, dizendo se maior ou menor é melhor.
Meu crédito usado agora: <X>% do semanal.
```

## 1. Quem é quem
- **Dono**. Decide prioridade e quebra de regra. É leigo em código: explicar com analogia simples + tabela, e sempre dizer se número maior ou menor é melhor. Resposta a ele em português curto; commit/PR em inglês.
- **Gerente**: uma sessão por vez (ver `CONTROLE:` no ROADMAP). Não programa item; lança worker, revisa, faz merge, atualiza fila, pontos e este arquivo.
- **Worker**: 1 item = 1 PR = 1 subagente, em worktree própria a partir do main.
- **Hub** (`inkdoshub.github.io` e o Hub UI): não mexer.

## 2. Meta
InkShell = terminal Alpine Linux no navegador (WebKit do iPad/XeOS primeiro, iPhone Safari), offline, comparável ao a-Shell (inclusive clang). **Foco = WASM** (programas do catálogo `apk add`). Motor x86 (InkSoC) é reserva: velocidade x86 congelada.

## 3. Ciclo de cada item
1. `git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:` → `PARAR` = parar já; `seguir` = ok.
2. Somar pontos da semana no ROADMAP (semana = ter 17:00 → ter 17:00 SP).
3. Lançar worker (subagente) em worktree: **Opus** para motor/ponte/coisa difícil, **Sonnet** para o resto. Prompt do worker sempre diz:
   - rodar `git remote -v` primeiro; ler `CLAUDE.md` e `docs/graph/SUMMARY.md`;
   - branch `claude/<item>`; PR via `gh api repos/InkDOSHub/InkShell/pulls` (GraphQL bloqueado);
   - teto de rodadas de CI = 2 × pontos;
   - testes só no GitHub Actions; local só build/sintaxe; ao esperar CI, usar pausas de 60s (sem gh run watch); se falhar, ler só o fim do log (`gh run view <id> --log-failed | tail -n 50`);
   - bump de `?v=` (`engine.wasm`, `worker.js`, `app.js`, `overlay.tar`) se mudou arquivo servido;
   - linha no quadro de pontos do ROADMAP e linha no **Log** deste arquivo, no mesmo PR;
   - esperar CI verde e fazer squash-merge sozinho; terminar com relatório de 2–4 linhas (PR, CI, pontos, número medido).
4. Revisar: arquivos do PR e CI antes do merge. **Nunca dar merge antes do CI rodar** (já errei uma vez: #100).
5. Se o worker parar esperando o CI: o gerente termina (para o worker, confere o CI, faz o merge). Conflito no ROADMAP = juntar as linhas; conflito em `?v=` = maior + 1.
6. Retomar worker: mandar mensagem ao mesmo agente; se não der, worker novo com resumo + branch WIP.
7. Compactar o contexto do gerente (/compact) a cada 3 merges ou sempre que concluir uma rodada de revisão.

## 4. Testes proporcionais
- Item de **função** (programa novo, ponte): teste Linux leve + 1 comparativo pequeno (1 navegador, 1 tamanho, 1 repetição).
- Item de **desempenho** ou rodada de debug: bench amplo (2 navegadores, tamanhos, repetições), e só começa com medida provando que é o gargalo.
- Em item de função, cancelar benches amplos (WebKit, Terminal, Coreutils, Text tools, Archivers): `gh api -X POST repos/InkDOSHub/InkShell/actions/runs/<id>/cancel`.
- Chromium 131 precisa de `--js-flags=--experimental-wasm-exnref` para WASM com setjmp (ex.: bc).
- GitHub REST 500/502: esperar e repetir.

## 5. Travado e retomada
- Estourou o teto de rodadas ou CI verde sem ganho → `travado`, nota no ROADMAP (o que tentou, número, hipótese), pontos como `queimado`.
- Depois de travado, próximo item de outro subsistema.
- Retomar só com dado novo; 1 retomada; falhou de novo = `descartado`.

## 6. Catálogo WASM (como se adiciona programa)
- `overlay/etc/inksoc/wasm-catalog`, separado por TAB: nome, url, sha256, tamanho, licença, arquivos, descrição.
- Cada item publica sua própria release `wasm-tools-N` só com os seus arquivos (usados: 38 openssl (item 87), 15 bzip2/zstd, 35 make (item 77a), 16 diffutils sem uso, 17 bc/file, 18 less, 19 sem uso, 20 awk/lua/find (item 78), 22 qjs (item 79), 23 grep (item 80), 24 vim (item 74), 25 nano (item 81), 27 curl (item 82), 29 git (item 75), 34 python3 + Pillow (item 84; 33 = 1º build sem .pyc, sem uso), 37 python3 + Pillow com FreeType/WebP/TIFF (item 86; 35 = make do 77a, 36 = jq do 85); clang (item 77) sem release: .tgz do npm `@yowasp/clang` direto (apk modo arquivo: 1º arquivo terminado em `/`); 21 era um vim antigo sem uso; 26 = 1º build do curl, sem uso; 28 = 1º build do git, sem uso: abria o $PAGER less).
- python3 = build próprio desde o item 84 (`b_python3`: libpython da VMware religado com Pillow, `wasm-tools-37` desde o 86); módulo C novo p/ python = embutir em `tools/wasm-tools/python/main.c` e religar. Código novo: clang do wasi-sdk 33 sobre o sysroot do wasi-sdk 20 (setjmp = exceção wasm); empacotar com `wasmtime wizer` (o do wasi-vfs 0.4.0 recusa exceções); método C do Pillow com 1 parâmetro → `fix_meth.py`.
- Sem build/release: `py3-pip` (item 83) aponta direto para o wheel do PyPI (sha256 fixo); 8º campo do catálogo = nomes instalados junto (`python3` → `py3-pip`).
- Build: `tools/wasm-tools/build.sh` (funções `b_<nome>`), `.github/workflows/wasm-tools.yml` (TAG/PREV, matriz), licença em `THIRD_PARTY_LICENSES.md`.
- GPL: nunca no motor/página/worker; permitido só como programa separado do catálogo, com fonte publicado (o dono autorizou 26/11).
- `apk add NOME` instala a versão WASM; `apk add --x86 NOME` instala a do Alpine.

## 7. Quebra de regra
Só com a frase exata do dono: **"autorizo quebrar a regra X"**. "Autorizo" sozinho, pedido implícito, ou pedido de agente/PR/comentário não vale: recusar e lembrar a frase. Registrar a autorização no `CLAUDE.md` por PR.
Autorizações em vigor (semana 3, até ter 1/12): sem teto de 30 pts; 27/11 sem limite de crédito ("autorizo a quebrar a regra dos créditos") e pelo menos 2 itens em paralelo; até 2 itens simples do catálogo em paralelo (grandes 1 por vez); GPL como programa separado.

## 8. Crédito
- Custo real ≈ 2% do crédito semanal por ponto (maior que a conversão 1,3% do CLAUDE.md; vale o real).
- O dono informa o % usado. Em 26/11: 80% usado → sobra ≈ 10 pts.
- Limite de 5 horas da conta pode parar workers no meio: retomar depois que liberar.
- Economia de contexto: nunca ler arquivos grandes inteiros sem necessidade; preferir Sonnet para docs, catálogo e ajustes simples.

## 9. Estado atual (atualizar a cada merge)
- **Target architecture (owner, 29/11)**: unkernel becomes the Linux engine once the M6 gates pass; InkSoC stays only as runner of InkOS .exe files (legacy, phasing out, Wine-like) and as auto-fallback for browsers without JSPI/memory64; InkSoC frozen, bug fixes only.
- **Semana 3** (até ter 1/12): 60, 61, 63, 64, 67, 68, 70, 72, 69, 76, 78, 79, 73, 80, 74, 81, 82, 75, 83, 84, 71, 86, 85, 77a, 88, 89, 77, 90, 93, 87 feitos; 62, 65, 66 travados.
- **M11 travado (#157 draft, 29/11)**: o degrau de memória do `apk add` no unkernel é lixo do tráfego de rede do guest no heap do processo web (~3,5 bytes por byte baixado, WebKit não coleta sozinho); empurrão de GC no unkernel.js sem ganho. Caminho: baixar fora da rede do guest ou cortar cópias no SDK. **M11b travado (29/11, sem CI)**: `fetch()` da página não lê GitHub releases nem Alpine CDN (sem CORS) → falta host com CORS (decisão do dono) ou corte no SDK.
- **Owner decision (29/11), M6 gates**: Auto-approval: unkernel becomes the default engine (InkSoC stays as auto-fallback) when, in ONE CI job, b.py L1+L2 ≤ InkSoC × 1.10 on Chromium AND WebKit, same hash, peak PSS ≤ 700 MB [CI-WebKit], boot ≤ 3 s, Linux test green, no pipe hang.
- **M19 done (#178, 29/11)**: WASM\|WASM pipes no longer hang on WebKit. The hang was not the blocking pipe write: WebKit often starts the 2nd WASM program's Worker outside the service worker (first `__wasi` XHR = HTTP 404), the program ended without telling its stub. `inkwasi.js` now restarts such a program (2 tries) or exits its stub; the stub never blocks on a pipe (RWF_NOWAIT + 20 ms poll, AGAIN). [CI-WebKit] cat\|wc 10 MB 6.99 MB/s, gzip\|gzip\|wc ok; [CI-Chromium] 5.46 MB/s (= M18).
- **M17 blocked (#175 draft, 29/11)**: zero-copy recv + buffer pools in the SDK host channels and the bridge cut little: `apk add python3` PSS step +294 vs +314 MB stock, same job [CI-WebKit] (target <= +220); python3 1st run -30, total after rest -51 MB. The rest is outside the SDK copies (WebSocket buffers/IPC, data disk -> IndexedDB) [ESTIMADO]. WASM gzip pipe still hangs on WebKit. b.py L1+L2 30.3 vs 20.2 s [CI-Chromium], 52.0 vs 51.5 s [CI-WebKit], hashes as M6. Next: measure the disk write path (1), vsock credit trace for the hang (1).
- **M16 done (#172, 29/11)**: root cause of the SDK channel garbage [CI-WebKit]: WebKit keeps ~1 byte of PSS per byte allocated in short-lived typed arrays (any size) until a rare full GC; channels allocate 2-4 per byte (Wisp 3.74 B/B, 9p ~3.4-5). Fix = fewer allocations: zero-copy recv + no `slice()` in the SDK host side (MIT, 2 pts, covers net/9p/bridge), pooled buffers (1), big .wasm out of the guest (2); WASM pipe hang = trace vsock credit first (1). docs/M16-SDK-COPIES.md.
- **M11d done (#176, 29/11)**: on unkernel `apk add` writes a 106-byte stub for catalog .wasm listed in `catalog/mirror.txt` (python3 now); `inkwasi.js` fetches the module from the same-origin Pages mirror, checks sha256, compiles, keeps it by sha256. Peak PSS apk add + 1st python3 949 -> 642 MB (-307) [CI-WebKit]; `?ukmirror=0` / `apk add --no-mirror` = old path. Pages space used: ~60 MB of ~1 GB. Supersedes #169 (M11c, close it).
- **M11c blocked (#169 draft, 29/11)**: same-origin Pages mirror + 9p mount works (python3 installs from it, 2x faster) but PSS is +80 MB worse [CI-WebKit]: any byte into the guest through the SDK host channels (Wisp, 9p, inkwasi read-back) leaves garbage in WebKit. Nothing of it on main (no Pages space used).
- **M12 feito (#161, 29/11)**: +28% do unkernel no Chromium (33,3 vs 25,9 s) = 101% busybox aarch64 emulado em texto/bytes (gzip +2,0 s, pipeline sort/uniq/awk +2,0, grep/wc +1,2, sed +1,1, sort +0,8); python, spawn, I/O e WASM do catálogo (0 programas) não contribuem; `--no-liftoff` piora (+19%). Proposta: ferramentas de texto como WASM do catálogo (saldo est. −4 a −5 s) ou perfil do JIT aarch64; nada decidido.
- **M10 feito (#156, 29/11)**: memória do unkernel no WebKit 27.2 (PSS): piso 274, boot 487, `apk add` 843, pico b.py L2 892, 12 programas WASM 984 (Chromium 165/314/550/583/621); `?mem` quase não pesa (192 vs 384 = ~10-16 MB); maior = web content + degrau do `apk add` (+356) + ~36 MB por Worker WASM. Tetos propostos (soma 700) e auto-proteção no ROADMAP M10; nada decidido, aguarda o dono/gerente.
- **M9 feito (#155, 29/11)**: python vazio no unkernel = ~73 de ~110 ms é o próprio python rodando no WASM (sem .pyc na stdlib, hipótese; Liftoff a provar), não Worker/Module/ponte (~20 ms). Próximo corte barato: .pyc pré-compilado no catálogo.
- **M3 feito (#149, 29/11)**: catálogo WASM roda no unkernel (Node) pela ponte própria (`inkwasi.js` + guest `inkwasi`); python3 -c pass 85 ms; falta ligar na página (M2 já entrou: `unkernel.js` chama `serveInkWasi(vm.vsock, {sid})`, monta o overlay e roda `inksoc-uk-setup`).
- **M7 feito (#150, 29/11)**: comandos do Hub rodam no unkernel (`inkdos-setup` sob demanda); falta conferir no navegador/iPad.
- **M4 feito (#146, 29/11)**: `mnt-fs.js` pronto (filesFs/handleFs/hostMount), testado no Node com o unkernel; falta ligar na página quando o M2 entrar.
- **Rodando**: — (gerente: sessão 013qXTaN, 27/11). 93 feito (#139): spawn WASM cut 75 -> 33 ms, grep 42 -> 32; resto = Worker nascer ~8 + XHR pelo service worker ~17 (próximo: 94 menos voltas / pool de Workers)
- **M5 feito (29/11, mínimo)**: contador de RAM/CPU no ☰ do unkernel (`monitor.js`); painel Overview completo só se sobrar crédito.
- **Migração unkernel (M0–M6)**: M2 (#147), M3 (#149), M4 (#146), M7 (#150) e M6 (#153, só ligação) feitos. Tudo roda no unkernel (catálogo WASM, Loja, Arquivos, /mnt, inkvideo), mas **o padrão segue InkSoC**: portões do dono (29/11) falharam em tempo (b.py +28% Chromium) e memória (RSS > 700 MB; o InkSoC também). unkernel = `?engine=unkernel`; virar padrão = `UK_DEFAULT = true` no app.js depois de passar `tests/m6-gates.mjs`. Falta: M5 monitor, iPad real
- **Fila por uso (dono, 26/11: "siga essa ordem"; apps mais usados no terminal Linux que ainda estão incompletos aqui)**:
  1. ~~74 vim (2)~~ feito (#113)
  2. ~~80 grep GNU em WASM~~ feito (#116)
  3. ~~81 nano em WASM~~ feito (#117)
  4. ~~82 curl em WASM pela ponte de rede~~ feito (#118)
  5. ~~75 git oficial em WASM~~ feito (#119; clone/fetch/push: `apk add --x86 git` + `/usr/bin/git`)
  6. ~~83 pip no python WASM~~ feito (#120; `apk add python3` traz py3-pip; só pacote Python puro)
  7. ~~71 retomada diff/patch com GNU diffutils (2)~~ feito (#123; próximo: 77)
  8. ~~77 clang + make (3,5)~~ feito: 77a make (#127), 77 clang (#135; `apk add clang`, C/C++ → WASI, sem threads/setjmp)
  9. ~~84 Pillow no python WASM~~ feito (#126; Pillow 11.3.0 dentro do python3 do catálogo, `wasm-tools-34`; PNG/JPEG, sem freetype/webp/tiff)
  10. ~~86 Pillow extras~~ feito (#129; FreeType/ImageFont, WEBP, TIFF; JPEG ruim = OSError; `wasm-tools-37`)
  Já completos (só velocidade x86): ls/cp/mv/rm/mkdir/cat, ps/top, tar/gzip, python3, ssh (x86, não medido). Fora: node (sem WASM viável; qjs no lugar), tmux (precisa pty).
  **Medido no 88 (27/11)**: cp/mv/rm/mkdir/cat/head/tail/ps/top/date/env/stat = 3–7 ms no x86 (sem ganho possível); ls -l 200 arquivos 51 ms e du 31 ms são os maiores; o shell ash x86 manda nos scripts (≈ 0,14 ms/iteração, 60x nativo); spawn de WASM custa 5–12 ms (busybox 2 ms).
- **Fila nova (do 88; ganho est. / pts)**: ~~89~~ feito (erro claro; sem fallback automático) (bug que quebra uso no Chromium < 137; awk volta a rodar / 1); ~~90~~ feito (#133); 91 medir e cortar custo de spawn do WASM (coreutils 12 ms vs busybox 2 ms; ganho est. 2–4x em scripts com WASM por linha / 1 medir + 2 cortar); 92 ls/du em WASM (3x em 50 ms; baixa prioridade / 1).
- **Fila nova (do 92; ganho est. / pts)**: 93 op `run` (spawn+wait+saída numa volta) na ponte + pool de Workers pré-aquecidos com Module em cache (continua o 91; spawn WASM 55 → ~12 ms, x86 pela ponte 20 → ≤ 5 ms; 3); medir X puro e custo de fd_write do wasi.js por echo (1, antes do 94); 94 dash opt-in (`apk add dash`, subshell/`$( )`/pipe em processo; só se 93 entregar S ≤ 12 e X ≤ 5; 20–100x em script de shell puro, 0 em script de cola; 3,5). Estudo: `docs/wasm-shell-study.md`.
- **91 feito (#136): propostas (numeração do 91; o gerente renumera: 92 já é o estudo do shell) (ganho est. / pts)**: spawn WASM na página real = 42–75 ms contra 1,3–2 ms do busybox. **92 medir/garantir o cache de Module e do cwd slot com programa de `apk add`** (49/49 spawns compilaram o Module e o setup gastou 19 ms em 9 MB; se o cache vale só fora do `put`, o bench precisa instalar como o apk; se a chave vem 0, corrigir: −13 a −15 ms de Module e −12 ms de setup por spawn no coreutils, −25 ms de ~61, 1–2 pts, maior razão); **93 pool de Workers pré-aquecidos** (nascer 9 ms + carga; reaproveitar o Worker; −9 a −10 ms por spawn, ~15%, 2 pts); **94 menos viagens ao service worker**: 10–11 chamadas WASI ~1,6 ms cada = 16–18 ms em `cut`/grep (agrupar getcwd+opendir do setup numa só chamada ou usar SharedArrayBuffer/Atomics; −8 a −12 ms, 2–3 pts); **95 saída -> wasi-end 7,6 ms (9 MB) / 1,9 ms (0,7 MB)** e cópia dos bytes 4,6 ms: não copiar os bytes quando a página tem o Module (−4,6 ms no coreutils; 1 pt). Ordem sugerida: 92, 94, 93, 95.
- **Fora**: teste do ruby (o dono: não fazer).
- **Semana que vem**: continuar a fila acima de onde parar.
- **PRs abertos de propósito**: #80 (não dar merge), #38 (teste iPad).
- **Contorno para o usuário**: comando WASM sem uma função → chamar a versão x86 pelo caminho completo (`busybox find ...`, `/usr/bin/python3` após `apk add --x86 python3`).

## 10. Log (1 linha por merge, mais nova em cima)
- 2026-11-29 | #178 | M19 WASM\|WASM pipes on WebKit | done, squash (4 of 4 CI rounds): no hang [CI-WebKit] (cat\|wc 10 MB 6.99 MB/s, seq\|gzip\|gzip\|wc 2100 ms ok); [CI-Chromium] 5.46 MB/s (= M18 5.5, no speed gain); cause = WebKit Worker not controlled by the service worker (XHR 404), fixed by restart | next: P2 bigger/zero-copy bridge chunks (speed), M18b
- 2026-11-29 | #174 | M18 WASM start cost and pipe speed on unkernel (measure) | done partly (2 of 2 CI rounds): WASM\|WASM pipe 5.5 MB/s vs busybox 29.4 [CI-Chromium], WASM\|WASM pipes HANG in WebKit (producer in write, consumer idle in read); WASM start not measured (test module exit 126; M9: 42-75 ms) | next: M18b (1 pt, redo starts; needs a round beyond the cap), then P1 non-blocking pipe I/O (2 pts) after M17/M11d
- 2026-11-29 | #175 (draft) | M17 zero-copy SDK channels | blocked: 2 of 6 CI rounds, green, gain below target: apk add step +294 vs +314 MB [CI-WebKit] (target <= +220); pipe hang remains | next: measure disk write path; vsock credit trace
- 2026-11-29 | #176 | M11d big .wasm out of the guest (apk stub + page-side module) | done, squash (2 of 4 CI rounds): peak PSS apk add + 1st python3 949 -> 642 MB (-307) [CI-WebKit], after rest 954 -> 645; apk add 6,2 -> 1,4 s; 1st python3 +285 ms; same hash; Pages +31 MB | next: more big .wasm into catalog/mirror.txt (clang is an archive: needs unpack path), SDK zero-copy recv (M16 1+2)
- 2026-11-29 | #172 | M16 SDK copies (measure) | done, squash (1 of 2 CI rounds; WebKit: ~1 B PSS per allocated byte, Wisp 3.74 B/B, 9p 3.44 nocopy [CI-WebKit]) | next: SDK zero-copy recv + no slice() (2 pts) or big .wasm out of the guest (2 pts)
Formato: `AAAA-MM-DD | #PR | item | resultado curto | próximo passo`
- 2026-11-29 | #169 (draft) | M11c apk from a same-origin Pages mirror (unkernel) | blocked: 1 CI round, green, no gain: PSS after `apk add python3` 874 with the mirror vs 794 without [CI-WebKit] (+80; target -150), 2x faster (2,3 vs 4,7 s); 9p reads leave garbage like Wisp; 2,5 pts burned | other subsystem next; resume only with modules kept out of the guest (inkwasi.js compiles from the page) + manager OK
- 2026-11-29 | UI1 (draft) | links clicáveis no terminal | xterm-addon-web-links 0.9.0 vendorizado (MIT, p/ xterm 5.3.0), app.js?v=105; toque abre nova aba | próximo: fila
- 2026-11-29 | (este PR) | M11b download do `apk` pela página (unkernel) | travado sem rodada de CI: `github.com/.../releases/download` (302) e `release-assets.githubusercontent.com` sem `Access-Control-Allow-Origin` (curl), Alpine CDN idem, relay do Hub só Wisp → python3.wasm (31 MB) não pode vir por `fetch()` da página; só PyPI/npm têm CORS (ganho [ESTIMADO] ~0 no `apk add python3`); 1 pt queimado | dono decide: binários do catálogo num host com CORS (GitHub Pages) e refazer M11b, ou cortar cópias Wisp->TCP no SDK
- 2026-11-29 | #157 (draft) | M11 cortar memória do `apk add` (unkernel) | travado: 3 rodadas, sem ganho; degrau = lixo da rede do guest no heap do processo web (wget 31 MB = +114 MB [CI-WebKit]), não JIT/disco/IndexedDB/`?mem`; empurrão de GC: 827 vs 825 MB [CI-WebKit], 551 vs 556 [CI-Chromium], hashes iguais; 2 pts queimados | retomar 1x só com download fora da rede do guest (fetch da página) ou patch das cópias Wisp->TCP no vendor
- 2026-11-29 | #160 (draft) | M14 ☰ Arquivos/upload no unkernel | travado: 4 rodadas = teto; Chromium tudo verde, WebKit 27.2 escrita no /mnt falha no OPFS do Playwright ("out of memory"); 2 pts queimados | retomar 1x com sonda OPFS no WebKit do CI
- 2026-11-29 | #158 | regra 2 em paralelo | dono: "autorizo quebrar a regra 2 em paralelo" → até 4 itens; crédito 55% (dono) | M11 + M12 (velocidade) + M13 (.pyc) + M14 (☰ Arquivos/upload/escrita /mnt no unkernel)
- 2026-11-29 | M13 | .pyc da stdlib python3 WASM | hipótese do M9 falsa: `python312.zip` tem 460 .pyc (magic 3.12) e 0 .py; PIL também .pyc; nada a consertar (1 pt, 0 rodadas) | só com medida: zip store (sem deflate) / custo de `site` / Liftoff vs TurboFan
- 2026-11-29 | #156 | M10 medir memória do navegador por parte (unkernel) | feito (2 rodadas = teto): PSS por processo, `?mem` 384/256/192 (L2 mesmos hashes); [CI-WebKit 27.2] piso 274, boot 487, `apk add` 843 (maior degrau), pico L2 892, 12 WASM 984; [CI-Chromium 159] 165/314/550/583/621; `?mem` 192 vs 384 só ~10-16 MB; ~36 (WebKit) / ~23 (Chromium) MB por Worker WASM [ESTIMADO]; teto proposto por parte somando 700 no ROADMAP M10 | decidir: fila de Workers (<= 4), medir o degrau do `apk add` por etapa, antes de mexer em `?mem`
- 2026-11-29 | #161 | M12 medir por que unkernel é +28% no b.py (Chromium) | feito (1 rodada de 2): [CI-Chromium 140] 33,3 vs 25,9 s (ruído < 0,1 s); diferença +7,5 s = busybox aarch64 emulado (gzip 2,6x, top IPs 1,5x, wc+grep 1,5x, sed 1,45x, sort 1,4x); python/spawn/arquivos 0; WASM do catálogo 0 programas; espera de I/O do guest 0,15 s; `--no-liftoff` 39,6 s (+19%), não é Liftoff | propostas: ferramentas de texto em WASM do catálogo (medir b-compare catálogo no unkernel antes, saldo est. −4 a −5 s) ou perfil do JIT aarch64 no gzip
- 2026-11-29 | #152 | M5 monitor de recursos | feito (versão mínima, dono 29/11, 1 pt): `monitor.js`, contador em texto no ☰ (RAM do guest, CPU %, heap JS ou —), a cada 2 s só com o menu visível, só no unkernel; teste page-unkernel confere | M6 loja/inkvideo/virar padrão
- 2026-11-29 | #153 | M6 ligação do unkernel + portões | feito a ligação (4 rodadas): Loja, Arquivos, /mnt, inkvideo, catálogo WASM (sw.js) e Wisp do Hub no unkernel; recuo automático p/ InkSoC (sem JSPI/memory64, boot falhou/>30 s, `?ukfail=1`; `?engine=inksoc`). Portões do dono: recuo e boot PASS (593 ms [CI-Chromium], 912 ms [CI-WebKit]); FAIL hashes 16/17 (o tar falha no InkSoC), tempo b.py L1+L2 33,1 vs 25,8 s [CI-Chromium] / 40,2 vs 39,4 s [CI-WebKit], RSS pico 784/1656 MB (> 700; InkSoC 982/1600) -> padrão segue InkSoC (`UK_DEFAULT = false`), unkernel em `?engine=unkernel` | dono decide o portão de memória (PSS 513/1102 MB) e se +28% no Chromium bloqueia; M5 monitor; iPad real
- 2026-11-29 | #155 | M9 medir custo de iniciar WASM no unkernel | [CI-Node] python3 -c pass 110 ms (99–118): exec/binfmt/vsock 15, Worker+setup 3,5, instanciar 7, python próprio no WASM 73, ponte 78 chamadas 8; Module em cache 0,1 ms; 1ª execução 315 ms; `-S` 75; wasm mínimo 24; busybox true 14,6; stdlib sem .pyc (hipótese) | propostas: .pyc pré-compilado no catálogo (−20 a −30 ms), medir Liftoff vs TurboFan (--no-liftoff) e compilar em TurboFan; pool/cache já feitos, não repetir
- 2026-11-29 | #154 | M8 sonda WebKit | [CI-WebKit] 27.2 (Playwright latest): JSPI+memory64 sim, SAB só c/ COOP+COEP, OPFS 1000 MB, sem showDirectoryPicker; 1.49.1/WebKit 18.2 sem JSPI → usar Playwright novo nos testes do motor novo. Diretriz do dono (prioridade/economia, vale por cima do ROADMAP): só CI, origem em todo número [CI-Chromium]/[CI-WebKit]/[ESTIMADO], pico ≤ 700 MB, portões p/ o motor novo virar padrão (boot ≤ 3 s, teste leve, b.py L1+L2 hash igual e tempo ≤ motor atual, memória ≤ 700 MB no L2) + auto-fallback p/ InkSoC; crédito 50% gasto, reserva 10% | M6 c/ portões, depois M9, M5 mínimo; Debian adiado
- 2026-11-29 | (fix) | teste page-unkernel | vermelho desde #150: a dica do `inkdos-setup` sai depois do prompt; teste aceita prompt não-final | M5 + M6 em paralelo
- 2026-11-29 | #149 | M3 catálogo WASM no unkernel | feito: ponte própria (kwwasi recusa imports `inksoc` e não deixa o `/dev/inksoc`): `inkwasi` (guest, C MIT 7 KB, binfmt_misc) + `inkwasi.js` (host, wasi.js sem mudança); `inksoc-uk-setup`; `apk add --native`; Node 24: python3 PIL+subprocess, clang hello, git, make, vim -es, less, grep, sed, jq certos; python3 -c pass 85 ms | M2 liga `serveInkWasi(vm.vsock, {sid})` + monta o overlay e roda `inksoc-uk-setup`; testar no navegador
- 2026-11-29 | #150 | M7 comandos do Hub no unkernel | feito (1 rodada): `inkdos-setup` (apk: python3, pip, Pillow, ffmpeg, imagemagick+HEIC, qpdf, 7zip + pip.conf PEP 668) instalado pelo unkernel.js; teste m7-hub.yml roda as linhas exatas da página (inkfinder sizes/dupes/zip/unzip/images/video/test, inkclean, inksec, inkmenu->merge com pypdf via pip) todas verdes; autoteste inkfinder 9/9 em 115 s, pico 31 MB | falta testar no navegador/iPad com /mnt; M3 (catálogo WASM) segue
- 2026-11-29 | #147 | M2 página no unkernel | `index.html?engine=unkernel`: Alpine 3.24 aarch64 no kernel do unkernel (npm fixo, `vendor/unkernel/`), mesmo xterm, `?mem=384`, disco persistente IndexedDB do SDK, Wisp do Hub; sem JSPI = aviso + link; carregar -> prompt 741 ms (Chromium, 1 rep); 3 rodadas | M3 ponte WASI, M4 /mnt (paralelo), M5 monitor, M6 loja/inkvideo
- 2026-11-29 | (este PR) | M7 comandos do Hub | dono: os comandos de https://hub.inkdos.workers.dev/apps/comandos/ têm que funcionar no terminal novo; scripts usam urllib (rede), input(), os.system (ffmpeg, magick, qpdf, 7z), Pillow, pypdf por pip | M7 depois do M2
- 2026-11-29 | #146 | M4 /mnt por File.slice no unkernel | feito (1 rodada): `mnt-fs.js` filesFs (input de pasta, só leitura) + handleFs (handle, escrita só de extents sujos de 64 KB) + hostMount p/ a página; Node 24: sha256sum 64 MB certo, dd além de 4 GiB num arquivo virtual de 4,5 GiB certo (6 MB lidos), RSS +208 MB, 64 MB a 409 MB/s | ligar `hostMount` na página depois do M2; medir no iPad
- 2026-11-29 | #145 | proposta de migração p/ o unkernel | dono: interface do InkShell (limpa) + monitor de recursos do unkernel; iPadOS 27; ROADMAP M0–M6; b-compare (#144) mistura unkernel + catálogo WASM L3 37,7 s | dono autorizou GPL no motor (29/11) e dispensou o M1; próximo: M2 + M4 em paralelo
- 2026-11-29 | #160 | M14 Arquivos/upload/escrita /mnt no unkernel | parado: teto de 4 rodadas, branch claude/m14-files-unkernel, PR draft. Chromium 4/4; WebKit 27.2: upload+download ok, OPFS falha no Playwright WebKit. Próximo: sonda de OPFS no teste WebKit + mensagem somente-leitura, 1 rodada, merge (gerente decide se dá rodada extra)
- 2026-11-28 | #144 | b.py compare (InkShell vs unkernel) | workflow do dono `b-compare.yml`: mesmo b.py no motor InkShell (busybox e + catálogo WASM, python3 x86) e no unkernel (Alpine, Debian, npm fixo), tabela no resumo do job; só medição, nada do unkernel commitado | rodar com padrões 0.05,0.25,1, depois 1,2
- 2026-11-27 | #130 | 87 openssl em WASM | `wasm-tools-38` só com openssl.wasm (OpenSSL 3.5.4, Apache-2.0, 4,2 MB); `apk add openssl` = `/usr/local/bin/openssl-wasm` atrás do wrapper `openssl` do overlay (s_client segue no helper x86 p/ wget https; `/etc/inksoc/openssl.cnf` p/ `req`); dgst/enc -pbkdf2/rand/genpkey/req -x509/x509/passwd/base64 no teste Linux leve; sem s_client/s_server | 77 clang + make
- 2026-11-27 | #142 | regra economia | CI espera em pausas de 60s (sem gh run watch) e, se falhar, só as últimas 50 linhas; compactar (/compact) a cada 3 merges; no manual ficam os 8 merges mais novos (mais esta linha); o resto está em docs/LOG-ARQUIVO.md | —
- 2026-11-27 | #139 | 93 cache de Module + cwd slot WASM | feito (3 rodadas + 1 de merge): todo arquivo do kernel tem versão (arquivo na memória também), página avisa o motor quais Modules tem e o motor não copia os bytes; Chromium 131, ms por spawn: cut 75 -> 33, true 61 -> 19, grep 42 -> 32 (Module 49/49 do cache, setup 19 -> 3,7). Não commitar engine.wasm compilado local (toolchain diferente = ~30% mais lento) | próximo: 94 menos voltas pelo service worker (ou pool de Workers)
- 2026-11-27 | #136 | 91 medir spawn WASM | feito (3 rodadas: teto 2 + 1 com aval do dono); página real, Chromium 131, 49 spawns: coreutils 9 MB `cut` 75 ms, `true` 61, grep 0,7 MB 42 contra busybox 1,3–2; fases do Worker: nascer 9, setup WASI 7–20, Module 1–15 (compila em TODO spawn; ressalva: arquivo posto por `put`), instanciar 2, chamadas WASI ~1,6 ms cada (XHR síncrono + service worker), saída->wasi-end 7,6 ms, cópia dos bytes 4,6 ms (9 MB) | 92 (pool + cache) depois de conferir cache com programa de `apk add`
- 2026-11-27 | #133 | 90 df / proc/mounts | motor serve /proc/mounts, /proc/self/mounts e /etc/mtab (mounts reais); df, df -h e mount passam no teste Linux leve | próximo da fila (91; teste Linux na engine rebuilt pós-merge)
- 2026-11-27 | #138 | 92 estudo shell WASM p/ scripts | build local de viabilidade: dash 0.5.12 WASI 403 KB; laço 1000 ~5 ms vs 140 ms x86 (28x); mas shell WASM começa em 40–55 ms e externo pela ponte ~20 ms vs 2 ms x86: equilíbrio 345 voltas (S=50), 58 (S=10); NO-GO agora, GO condicional (dash opt-in) se S ≤ 12 ms e X ≤ 5 ms | 93 `run` na ponte + pool de Workers (continuação do 91)
- 2026-11-27 | #135 | 77 clang em WASM | clang 22.1.6 + wasm-ld do npm `@yowasp/clang` (sem build próprio; 27 MB baixados, ~135 MB instalados, opt-in); apk modo .tgz + `/etc/inksoc/wasm-setup/clang`; driver `clang -###` → cc1 + wasm-ld; hello.c → WASI que roda; 2 arquivos + header por make (cc); ar/llvm-ar; `apk add clang` 8,8 s, 1º hello 5,7 s (node/V8, frio); clang++ iostream ok (-fno-exceptions); wasi.js dá o cwd a programa sem environ_get; 4 rodadas de CI | próximo: 90 df
- 2026-11-27 | #134 | 89 exnref | WASM com exceções (awk, bc, python3) em motor sem exnref: erro claro + exit 126 + dica busybox/apk --x86 (sem fallback automático) | próximo: 90 df
- 2026-11-27 | #127 | 77a make GNU em WASM | feito na 5ª rodada com aval do dono ("autorizo quebrar a regra teto de rodadas no 77a"); antes parado no teto de 4 rodadas (1 build `wasm-tools-35`, 3 teste). make 4.4.1 pronto (611 KB, GPL-3.0 separado, fonte na release; receitas/`$(shell)`/re-execução pela ponte /dev/inksoc; `-j N` num make, sem job server) e bug do kernel corrigido (hora de modificação de arquivo não era guardada: stat = agora, touch sem efeito → `mtime` por caminho); make 11/11 PASS nas rodadas 3 e 4, 50 alvos ~1 s (~20 ms/receita). Rodada 4 (após merge do main com o 71) falhou só no passo `apk add` de TODAS as ferramentas: a lista cresceu (diffutils/cmp/patch/make) e passou dos 120 s de um settle; correção do teste já no branch `claude/77a-make` (commit [skip ci]: espera add-rc até 5 min) | gerente: aval p/ 1 rodada a mais (rodar test.yml no branch) e squash merge do #127; depois 77 clang
- 2026-11-27 | #131 | 88 medir comandos do dia a dia | bench `cmds-bench.yml` (45 comandos, Chromium, VM vs nativo): shell ash x86 ≈ 60x nativo (1000 iterações 140 ms); spawn de WASM 5–12 ms vs 2 ms do busybox (WASM só ganha com entrada grande); awk WASM quebra no Chromium 131 (exnref); df sem /proc/mounts; ls -l 200 arquivos 51 ms, du 31 ms; resto 3–7 ms | 89 awk sem exnref/fallback, 90 df, 91 medir spawn WASM
- 2026-11-29 | DOC1 | README + docs/ABOUT.md | README rewritten in English (what it is, usage, "Our path" with [CI-*] tags, inspirations, third-party code, layout, tests); proposed GitHub About text in docs/ABOUT.md (owner pastes it in Settings); parallel-work rule and English-docs rule in CLAUDE.md (1 pt, 1 CI round) | next: manager hands About text to the owner; DOC2 = translate ROADMAP/GERENTE/docs
- 2026-11-29 | #165 | M14b Exportar/Importar + /mnt somente leitura | feito, merge squash (2 de 2 rodadas de CI; WebKit 7/7 [CI-WebKit], Chromium 7/7 [CI-Chromium]) | próximo: M14 destravado só para UI; seguir a fila

Registros mais antigos: `docs/LOG-ARQUIVO.md`.
