# Gerente do InkShell

Curto de propósito (simplificado pelo dono em 14/12). Versão antiga, com o Log de cada merge até #630: `docs/history/GERENTE-until-2026-12-14.md`.

## Começar uma sessão nova (copiar e colar)
```
Você é o GERENTE do repositório InkDOSHub/InkShell.
1. Leia CLAUDE.md, docs/GERENTE.md e ROADMAP.md (não leia código ainda).
2. git fetch -q && git show origin/main:ROADMAP.md | grep ^CONTROLE:
   PARAR = não faça nada e me avise. seguir = troque a linha para "seguir (gerente: <sessão>, <data>)" num PR pequeno.
3. Veja PRs abertos: gh api 'repos/InkDOSHub/InkShell/pulls?state=open'. Continue o que estiver aberto; senão, pergunte o próximo item.
4. Fale comigo em português simples, curto, com tabela, dizendo se maior ou menor é melhor.
```

## Ciclo de um item
1. Medir primeiro (CI do item ou 1 comando para o dono no iPhone/iPad) e achar a causa com dado.
2. Branch `claude/<item>`, PR cedo com "State to continue" no corpo.
3. CI do item verde (motor/disco/rede) → squash merge. UI/docs → merge direto.
4. Atualizar a linha do item no `ROADMAP.md` (no mesmo PR quando der).

## Ferramentas (proxy da sessão na nuvem)
- GitHub só por `gh api` REST (GraphQL bloqueado): criar PR `gh api repos/InkDOSHub/InkShell/pulls -f title=... -f head=... -f base=main -F body=@arquivo`; merge `gh api -X PUT .../pulls/N/merge -f merge_method=squash -f sha=<head>`.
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
