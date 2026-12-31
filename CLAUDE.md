# inutero-data — CLAUDE.md

Repository pubblico dei dati di IN/UTƏRØ, opera di web art di DØM B∆RR∆ · DISØRDIN∆RY BÆUTY.
Tagline: *the world, carried to term.*
Il front (l'app) NON sta qui: vive nel sito, file ufficiale `public\tools\inutero.html` del progetto Astro "disverse".

## Concept in breve
Un feto umano, in una rappresentazione artistica e non realistica, cresce in un'ampolla di vetro piena di liquido amniotico: gestazione artificiale, senza madre, utero, cordone o placenta.
Gli eventi reali del mondo agiscono sullo sviluppo in due flussi: corruzione (danno, rosso #ff2d4a) e grazia (giallo #f2ff3a).
I dati sono reali e verificabili; la forma del danno è una traduzione artistica. La creatura rappresenta l'umanità.

## Date
- Giorno 0: 26 dic 2026 (data con significato personale per DØM, non va rimessa in discussione).
- 280 giorni ostetrici, termine 2 ott 2027; dal 3 ott 2027 parte una nuova gestazione (`LEN = 281`, `cycle` in `gestation`).
- Ritardo del vetro: i fatti del giorno X agiscono durante il giorno X+1.

## File
- `scripts/feed.mjs` — job giornaliero. Registro `SOURCES`: ogni fonte fallisce da sola e può dare `metrics`, `points`, `events`, `dose`. `getJSON`/`getText`/`cfGet` riprovano e aspettano 65 s su un 429; `cfGet` toglie il token dai messaggi d'errore.
- `inutero-data.json` — uscita del giorno: `generated`, `gestation`, `sources` (ok, stale, lastOk, license, credit, url, metrics, points, error), `events`, `dose` (source, organ, flow, year, total, perDay, unit).
- `data/ledger.json` — registro storico: una voce per data di run (UTC), solo fatti compatti (stale, co2, heat, dis, net, med, war, raid, air, fam, don, world, aid, dose), circa 1 KB al giorno, nessun dato personale. Un secondo run nello stesso giorno aggiorna la voce, ma se una fonte fallisce resta il fatto buono del primo. Le siccità GDACS si cercano su 7 giorni, gli altri disastri su 2. La traduzione in danno e grazia la fa il front (traduzione versionata, costante `TV`), così si affina senza riscrivere la storia.
- `data/baseline-heat.json` — medie 1991–2020 delle 22 città sentinella.
- `scripts/check-secrets.mjs` — anti-chiavi (stampa solo file e riga, mai la chiave).
- `.github/workflows/daily-feed.yml` — cron `17 3 * * *` + `workflow_dispatch`; fa `git add inutero-data.json data/`, controlla le chiavi, commit "feed AAAA-MM-GG" solo se c'è una differenza.
- `.github/workflows/secret-scan.yml` — scansione chiavi a ogni push. `.githooks/pre-commit` — stesso controllo sul PC.

## Avvio esterno
Il cron di GitHub arriva con 14–16 ore di ritardo. Dal 15 dic 2026 un Worker Cloudflare (`inutero-trigger`, account di DØM, cartella locale `Documenti\inutero-trigger`) chiama `workflow_dispatch` ogni giorno alle 03:17 UTC, con 3 tentativi. Non ha indirizzo pubblico (`workers_dev = false`).
- Secret del Worker: `GH_TOKEN`, chiave GitHub a grana fine `inutero-trigger`, solo questo repository, solo Actions read/write. **Scade il 15 dic 2027**: rinnovarla entro inizio dicembre 2027 (nuova chiave, poi `wrangler secret put` con Read-Host).
- Il cron di GitHub resta come riserva: se il Worker salta una notte, il giro tardivo fa comunque il feed; se no, aggiorna la stessa voce del giorno.

## Fonti attive (14) → organi
| Chiave | Fonte | Organo | Flusso | Licenza |
|---|---|---|---|---|
| co2 | NOAA GML · Scripps, Mauna Loa | Respiro | danno; record = evento | CC0 1.0 |
| heat | Open-Meteo (ERA5), 22 città | Pelle | danno; +5 °C = evento | CC BY 4.0 |
| disasters | GDACS, allerte arancioni e rosse | Pelle | danno, eventi con eventId | CC BY 4.0, © UE |
| migrants | IOM Missing Migrants via OWID | Sangue | dose annuale (2025: 7.911, 21,67/giorno), niente eventi né nomi | CC BY 4.0, "data modified" |
| network | Cloudflare Radar (outage 7 gg, quota DDoS) | Nervi | danno | CC BY-NC 4.0 |
| ema | EMA, medicinali autorizzati nell'UE | Organo della malattia curata | grazia, eventi con numero EMA | riuso libero citando EMA (no logo) |
| war | UCDP Candidate Events, Uppsala | Sangue | danno, un giorno vero di guerra con 60 giorni di ritardo; grazia se il mese ha meno morti dello stesso mese dell'anno prima | CC BY 4.0 |
| raids | GDELT 1.0 | Sangue | danno, evento «reported» | uso libero citando GDELT e il suo indirizzo |
| world | Banca Mondiale, 7 indicatori | Crescita, scheletro, intestino, nervi, polmoni | dose: livello = danno, miglioramento di un anno = grazia | CC BY 4.0 |
| air | Open-Meteo Air Quality (CAMS), PM2.5, 22 città | Polmoni | danno; 75 µg/m³ = evento | CC BY 4.0, citare CAMS |
| famine | IPC via HDX, fase 5 | Intestino, fegato | danno, evento, una volta per analisi | CC0 |
| aid | OCHA FTS via HDX | Intestino, crescita | grazia: quota del bisogno coperta nell'ultimo anno chiuso | CC BY 3.0 IGO |
| outbreaks | OMS, Disease Outbreak News | Sistema della malattia (`PLAGUE` nel front) | danno, evento, uno per bollettino | uso non commerciale di estratti, citando; solo malattia, paese, data |
| wbl | World Bank WBL via OWID | Ampolla (vetro) | dose: riforme = grazia, peggioramenti = crepe | CC BY 4.0 |

## Regole
- **Criterio fonti**: licenza aperta e nessuno scambio con persone (niente mail, permessi, contratti). Chiavi gratuite con iscrizione automatica vanno bene. Escluse: GPSJam, ACLED, OSCE/ODIHR, ClinicalTrials.gov, PA-X (chiede di segnalare l'uso via email). I blocchi dei siti non si aggirano.
- **Fonti nuove**: si possono aggiungere più fonti insieme, provate una per una dal PC di DØM e pubblicate con un solo kit (deciso da DØM il 31 dic 2026). Ognuna va aggiunta a `SOURCES`, al registro (i suoi fatti compatti), alla traduzione nel front, ai crediti dell'About e alla pagina Resources, sotto l'organo giusto. Le dosi annuali si scaricano una volta e si diluiscono (modello: migrants o wbl). Claude prova la logica con dati finti della stessa forma; l'accesso vero si prova sul PC di DØM prima del commit.
- **Pesi (TV=3, confermati da DØM il 31 dic 2026)**: una sola legge logaritmica per chi muore ogni giorno, `dead(n) = 0,0173356 · ln(1+n) / ln(22,67)` (migranti 0,017, guerre circa 0,033, bambini sotto i 5 anni 0,053). Le condizioni pesano per la quota di umanità: `share(v) = 0,08 · v/100`, scala scelta perché nessuna condizione pesi più dei bambini che muoiono. Il livello è danno, il miglioramento è grazia. Mai tarare per compensare.
- **Guerre**: un evento UCDP di più giorni si divide in parti uguali; conta solo ciò che ha almeno un morto. Il confronto con l'anno prima si fa solo tra file mensili (`26.0.11` con `25.0.11`), mai con versioni riviste.
- **Attacchi aerei (GDELT)**: codice 195, notizia principale, luogo = Paese colpito, almeno 50 fonti, Paese con meno di 25 morti nell'ultimo mese UCDP, niente anniversari, una volta ogni 7 giorni per coppia (dopo, è l'eco dei giornali). Provato su tutto dicembre 2026: passa solo Stati Uniti su Cuba, 28 dic.
- **Fatti in ritardo**: `war`, `raid` e `air` si scrivono nel loro giorno appena escono; un fatto già scritto non si tocca mai.
- **Non contare due volte**: fame cronica = dose, catastrofe IPC = evento; del vaccino solo DTP3, non il morbillo; il calo dei migranti morti non è grazia, perché l'OIM lo attribuisce anche a dati mancanti.
- **Prove del job**: `DRY=1` non scrive, `ONLY=war,raids` prova solo quelle fonti; `ADD=…` le aggiunge ai dati del giorno senza rileggere le altre.
- **Fonti ferme**: il job tiene l'ultimo valore e lo segna `stale` (anche per le dosi).
- **Licenze**: ogni voce porta la licenza della sua fonte. Opera non commerciale; finché ci sono fonti NC, niente stampe o edizioni in vendita.
- **Grazia**: ha un peso reale e suo, non tarato per compensare. Lo squilibrio resta perché è vero. La grazia agisce dentro l'organo che il male colpisce; il sistema immunitario è solo grazia.
- **Grazia, fonte ema**: conta solo una sostanza che entra nel registro EMA per la prima volta (niente generici, biosimilari, nuove marche; una combinazione solo se porta una sostanza mai vista), con stato Authorised. Registro: `med: [[id, data, nome, aree MeSH]]`, finestra di 45 giorni, il front usa ogni id una volta e ignora le date prima del giorno 0. L'abbinamento area → organo sta nel front (`HEAL`, `healed`); una cura senza organo chiaro non agisce. Peso 0,08, come un'allerta arancione, diviso tra gli organi. Stessa legge del danno, allo specchio: aspetta l'organo, poi la ferita. La cicatrice resta. Scartata ClinicalTrials.gov (copyright fuori dagli USA).
- **Scelta A (donne)**: i dati sulle donne agiscono sul vetro, non sul feto. Le donne non sono il danno: la fragilità del vetro è costruita, legge dopo legge.
- **Glitch**: nel soggetto è un evento guidato dai dati; nell'interfaccia è uno stile fisso, che non reagisce ai dati e non copre mai il feto.
- **Privacy**: prima del design. Nessun dato personale nel registro; i visitatori parlano solo con il sito (proxy Netlify `/inutero-data/*` → raw.githubusercontent).

## Chiavi
- Mai in chat, nel codice o negli appunti. Si salvano nei Secrets con `Read-Host -AsSecureString` e si provano con il bot, non sul PC.
- GitHub Actions: `CLOUDFLARE_RADAR_TOKEN` (token di account "inutero-radar", solo Radar Read). Se trapela: Roll su Cloudflare, poi di nuovo il comando con Read-Host.
- Anti-chiavi su tre livelli: nel bot prima del commit (cerca anche il valore esatto del secret), `secret-scan.yml`, hook pre-commit.

## Lavoro con DØM
- Comandi per questo repository: Windows PowerShell da solo, cartella `Documenti\inutero-data`, un passo alla volta, output copiato negli appunti (`$o = @(); $o += ...`).
- Ordine: `git checkout -- scripts/feed.mjs inutero-data.json` → `git pull --rebase -X theirs origin main` → file nuovo → commit e push. Dopo un test locale: `git checkout -- inutero-data.json data/ledger.json`.
- File con Ə, Ø, ∆, ₂: scriverli in UTF-8 senza BOM (meglio con un comando base64). Ogni sostituzione deve trovare il pezzo una volta sola.
- Claude controlla da solo i commit del bot clonando il repository; lo stato dei run non lo vede (403).
- Siti bloccati per Claude: GDACS, OWID, World Bank, IOM, EMA, UCDP, GDELT, OMS, HDX. Gli errori ArcGIS arrivano dentro un JSON con codice 200.
