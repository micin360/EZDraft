# Sestavení se zapnutou místní databází (`"emu": true` v plan.json)

| `main` | co v něm je | a (`builds.a`) | b (`builds.b`) | větev |
|---|---|---|---|---|
| 826168e84 | dnešní `main` (2. 1. 2027 20:12): navíc #809, #821, #807, #811 (PR #852) | 53344827083 | 53344830461 | tmp/emu-826168e8 |
| f409034d2 | `main` 9aa6e149c a navíc #825 + #826 (PR #845) a #827 (PR #847), ještě před sloučením | 53342168736 | 53342171756 | tmp/emu-f409034d |
| 9aa6e149c | dnešní `main` (2. 1. 2027 19:13): navíc #828 (PR #842), #829 část 6 (PR #843), #835 (PR #844) | 53337556859 | 53337561092 | tmp/emu-9aa6e149 |
| 5f8f2fed3 | navíc #817 (PR #837) a #831 (PR #838) | 53329137331 | 53329140175 | tmp/emu-5f8f2fed |

Další: `node emu/zapnout.mjs <commit> --sestavit` (asi 4–5 minut), čísla běhů pak ukáže `gh run list --workflow desktop.yml -L 4`.

Smazaná 2. 1. 2027, už je nikdo nepotřeboval: 7794a6bbf (před #804 a #805) a 9c9f881f9 (před #797).
