---
name: backlog
description: Přehled otevřených GitHub issues EZDraftu podle rizika, typu a oblasti s doporučením, co dělat dál. Použij, když uživatel napíše „/backlog“, „co dál“ nebo „co je otevřené“.
---

# /backlog – přehled otevřené práce

1. `gh api 'repos/micin360/EZDraft/issues?state=open&per_page=100' --jq '.[] | select(.pull_request == null) | [.number, .title, ([.labels[].name] | join(","))] | @tsv'`
2. Seskup: **čeká na rozhodnutí** (`needs-decision`) · **chyby** (`bug`, nejdřív ty s rizikem pro data) · **ruční ověření** (`manual-test`) · **funkce** (`enhancement`) · **technický dluh** (`tech-debt`) · **nápady** (`idea`).
3. Doporuč 1–3 další kroky (nejdřív ochrana dat a rozhodnutí, která blokují další práci) a nabídni je klikací otázkou; po výběru postupuj podle `/issue N`.
4. Nic neuzavírej ani neměň bez souhlasu uživatele.
