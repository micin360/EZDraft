# EZDraft ve Figmě

Soubor: [EZDraft – UI](https://www.figma.com/design/v8BHQTsrmnjrXkMAdThC05) (tým „Martin Luskač's team“, tarif Starter).
Zdroj pravdy pro barvy, písmo a rozměry je kód (`src/styles/tokens.css`, `src/icons.ts`); Figma je jeho obraz.

## Stav (2026-12-03)

Hotovo – stránka **Design System**:

| Co | Obsah | ID uzlu / kolekce |
|---|---|---|
| Proměnné Primitives | 26 barev (`--n-*`, `--d-*`, `--blue-*`) | `VariableCollectionId:4:2` |
| Proměnné Color/Light | 35 sémantických barev (světlý režim) | `VariableCollectionId:4:29` |
| Proměnné Color/Dark | stejné názvy, tmavý režim | `VariableCollectionId:4:65` |
| Proměnné Size | rozestupy, zaoblení, výšky ovládacích prvků | `VariableCollectionId:4:101` |
| Styly písma | UI/* (Inter, 10×), Script/* (Courier Prime, 2×) | – |
| Styly stínů | Shadow/1, 2, 3, Up | – |
| Ikony | 21 komponent `Icon/*` z `src/icons.ts` | `5:2` |
| Button | Style (Default, Primary, Toolbar, Selected) × State (Default, Hover, Disabled); vlastnosti Label, Show icon, Icon | `5:114` |
| Input | State Default / Focus / Filled | `6:8` |
| Select | – | `6:9` |
| Tab | Selected true / false | `6:19` |
| Strip Chip | 8 barev stripboardu | `6:36` |
| Scene Card | Number, Heading, Characters | `6:37` |
| Přehled základů | vzorník barev, písmo, rozestupy | `7:3` |

Každá proměnná má Web code syntax = CSS proměnnou z kódu (např. `var(--bg-app)`).

## Zbývá

1. Vizuální kontrola přehledu základů (`7:3`).
2. Obrazovky na stránce **Screens – Light** (`4:133`) z komponent: Hub, Editor, Beat Board, Bible, Natáčení (případně Nástěnka, Rozpočet).
3. Kopie na **Screens – Dark** (`4:134`) s přepojením proměnných z Color/Light na stejnojmenné v Color/Dark.

## Omezení tarifu Starter

- 1 režim na kolekci proměnných → světlá a tmavá sada jsou dvě kolekce místo jedné se dvěma režimy.
- Nejvýš 3 stránky → základy i komponenty jsou na jedné stránce.
- Limit volání Figma MCP – práce se zastavila po jeho vyčerpání; pokračovat po obnovení limitu nebo s vyšším tarifem (Professional + Full/Dev místo).
