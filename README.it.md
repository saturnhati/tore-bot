# T.O.R.E. — The Obscure Refrigerator Entity

Bot Telegram **personale** per gestire dispensa e frigo. Registri cosa compri e cosa hai in casa, segni quando apri una confezione, e il bot ti aiuta a **evitare gli sprechi** ricordandoti cosa va consumato in fretta e suggerendoti cosa cucinare.

🇮🇹 Italiano · [English](README.md)

## Personalità

T.O.R.E. è un'unità governativa semi-senziente di monitoraggio della refrigerazione. Parla come un burocrate distopico con ironia secca, e usa una terminologia tecnica tutta sua:

| Termine | Significato |
|---|---|
| `CURRENT SPECIMENS` | inventario |
| `ANOMALIES` | alimenti urgenti / scaduti |
| `EXPIRATION EVENTS` | scadenze / aperture |
| `CONSUMPTION RECORDS` | consumi |
| `ENTITY MEMORY` | storico eventi |
| `RECOMMENDATIONS` | suggerimenti ricette |

I prompt con personalità e terminologia sono in `src/persona.ts`.

## Cosa fa

- **Inventario** — tieni traccia di cosa hai in casa, diviso per frigo / freezer / dispensa.
- **Quantità** — registra i pezzi (merendine, yogurt, uova, confezioni) e i pesi/volumi (farina, pasta, riso, latte): quando consumi, il bot scala la quantità e archivia l'alimento solo quando arriva a zero.
- **Scontrini** — manda una foto, un'immagine o un **PDF** dello scontrino e il bot legge gli alimenti e li registra; per gli articoli poco chiari chiede conferma prima di salvarli.
- **Vocali** — manda un vocale e il bot lo trascrive; il testo viene trattato come un messaggio normale (acquisti, ricette, liste, conferme).
- **Aperture** — segna quando apri una confezione ("ho aperto il pesto") e il bot stima entro quanti giorni va consumata.
- **Anti-spreco** — evidenzia gli alimenti aperti da più tempo o in scadenza (🔴 da finire subito, 🟠 scade a breve).
- **Report mattutino** — alle 9:00 manda le scadenze del giorno con una ricetta pronta; `/digest` lo invia subito.
- **Suggerimenti ricette** — "cosa cucino stasera? veloce e proteico": il bot legge l'inventario, propone ricette usando prima gli alimenti urgenti e controlla se le quantità disponibili bastano.
- **Note e preferenze** — registra allergie, avversioni e informazioni permanenti ("il cavolfiore mi fa schifo", "sono allergico alle noci") e le rispetta quando suggerisce le ricette.
- **Conversazione libera** — puoi parlargli normalmente: distingue da solo tra azioni sull'inventario, note da ricordare e chiacchiere.
- **Solo tu** — il bot risponde esclusivamente al tuo Telegram user ID (`OWNER_USER_ID`).

## Come funziona

Il bot combina tre componenti:

1. **[grammY](https://grammy.dev/)** per l'interfaccia Telegram (long-polling, niente IP pubblico).
2. **SQLite** ([better-sqlite3](https://github.com/WiseLibs/better-sqlite3)) per i dati, salvati in locale.
3. **Un LLM** per tre compiti:
   - *capire i messaggi in linguaggio naturale* e trasformarli in azioni strutturate (aggiungi / apri / finisci / elimina / lista / suggerisci / nota / chat);
   - *generare le ricette* usando l'inventario corrente e le note;
   - *leggere gli scontrini* dalle foto e dai PDF (modello vision) e registrare gli alimenti, chiedendo conferma su quelli incerti.

Di default usa **OpenCode Go** (`https://opencode.ai/zen/go/v1`), ma qualunque endpoint OpenAI-compatibile va bene cambiando `LLM_BASE_URL` e `LLM_MODEL` (per gli scontrini serve un modello multimodale in `LLM_VISION_MODEL`).

## Prerequisiti

- Node.js 18+
- Un bot Telegram creato con [@BotFather](https://t.me/BotFather) (comando `/newbot`)
- Il tuo Telegram user ID (chiedilo a [@userinfobot](https://t.me/userinfobot))
- Una chiave API per l'LLM (es. OpenCode Go da https://opencode.ai/auth)

## Setup

```bash
# 1. Installa le dipendenze
npm install

# 2. Crea il file .env dal template
cp .env.example .env

# 3. Compila i valori in .env (BOT_TOKEN, OWNER_USER_ID, LLM_API_KEY)

# 4. Avvia in sviluppo
npm run dev
```

## Configurazione (`.env`)

| Variabile | Descrizione |
|---|---|
| `BOT_TOKEN` | Token del bot Telegram (da @BotFather) |
| `OWNER_USER_ID` | Il tuo Telegram user ID: **solo** questo utente può usare il bot |
| `LLM_API_KEY` | Chiave API dell'LLM (es. OpenCode Go) |
| `LLM_BASE_URL` | Endpoint OpenAI-compatibile (default OpenCode Go) |
| `LLM_MODEL` | Modello da usare (default `deepseek-v4.1-flash`) |
| `LLM_VISION_MODEL` | Modello vision per leggere gli scontrini (default `deepseek-v4.1-flash`) |
| `TRANSCRIBE_MODEL` | Modello per trascrivere i vocali (default `mimo-v2.6-flash`) |
| `TRANSCRIBE_LANGUAGE` | Lingua attesa nella trascrizione (default `it`) |
| `OPUSDEC_BIN` | Binario per convertire OGG/Opus in WAV (default `opusdec`) |
| `PDFTOTEXT_BIN` | Binario `pdftotext` per i PDF digitali (default `pdftotext`) |
| `PDFTOPPM_BIN` | Binario `pdftoppm` per convertire i PDF scansionati in immagini (default `pdftoppm`) |
| `DIGEST_HOUR` | Ora locale del report mattutino, 0-23 (default `9`) |
| `TIMEZONE` | Fuso orario del digest (default `Europe/Rome`) |
| `DATA_DIR` | Cartella del database (default `./data`) |

Con OpenCode Go puoi cambiare modello tra quelli compatibili con `/chat/completions`, ad esempio `hy3`, `glm-5.2`, `kimi-k2.6`, `longcat-2.0`, `mimo-v2.5`.

## Uso

**Comandi:**

| Comando | Descrizione | Esempio |
|---|---|---|
| `/lista [zona]` | Cosa c'è in casa (o solo in frigo/freezer/dispensa), con avvisi di scadenza e pulsanti rapidi | `/lista frigo` |
| `/scadenze` | Cosa sta per scadere nei prossimi 3 giorni | `/scadenze` |
| `/suggerisci [filtri]` | Idee ricette | `/suggerisci veloce e fresco` |
| `/digest` | Invia ora il report scadenze con una ricetta | `/digest` |
| `/status` | Uptime, modello, conteggi, ultimo backup | `/status` |
| `/memoria` | Storico eventi (ENTITY MEMORY) | `/memoria` |
| `/nota <testo>` | Aggiungi una nota o preferenza permanente | `/nota il cavolfiore mi fa schifo` |
| `/osservazioni` | Elenca le note salvate | `/osservazioni` |
| `/eliminanota <id>` | Rimuovi una nota (l'id lo vedi con `/osservazioni`) | `/eliminanota 3` |
| `/reset conferma` | Azzera inventario, memoria e note (senza argomenti chiede conferma) | `/reset conferma` |
| `/apri <nome>` | Segna una confezione come aperta | `/apri pesto` |
| `/finisci <nome>` | Registra il consumo di un'unità (a zero archivia; per i pesi chiede quanto) | `/finisci latte` |
| `/elimina <nome>` | Rimuovi un alimento | `/elimina pesto` |
| `/svuota [zona]` | Svuota tutto l'inventario o una sola zona (chiede conferma) | `/svuota frigo` |
| `/aiuto` | Mostra la lista comandi | `/aiuto` |

**Linguaggio naturale** (l'LLM capisce e agisce):

- "ho comprato 3 zucchine e un barattolo di pesto"
- "ne ho mangiata una"  *(scala la quantità: da 3 a 2)*
- "ho usato 200g di farina"  *(scala il peso registrato)*
- "ho aperto il pesto"  *(il bot stima la durata dopo l'apertura)*
- "ho finito il latte"
- "cosa cucino stasera? veloce e proteico"
- "cosa ho in casa?"
- "sono allergico alle noci"  *(nota permanente, rispettata nelle ricette)*
- "sposta il pesto in frigo"  *(spostamento esplicito, non è un'apertura)*
- "la margarina sono 250 grammi"  *(corregge la quantità, non crea un doppione)*
- "ho comprato il prosciutto, scade il 19/12/2026"  *(registra anche la scadenza)*

**Quantità e correzioni**: le quantità sono confrontabili (pesi con pesi, conteggi con la stessa unità) e i plurali sono riconosciuti ("uova" aggiorna "uovo"). Se specifichi una quantità diversa in un secondo momento, il bot la usa come correzione (`op: "set"`) invece di sommare o duplicare; "1 confezione" seguito da "250g" diventa "250 g". Frazioni come "mezza busta" o "0,5 l" sono supportate.

**Zone**: se nomini la zona ("in frigo", "in dispensa") vince la tua indicazione; altrimenti il bot usa una tabella deterministica (bevande come Coca-Cola e Red Bull in frigo, surgelati nel freezer, pasta e scatolame in dispensa) e lascia al contesto i prodotti ambigui. Una confezione aperta che va in frigo (pesto, sughi, confetture, maionese, latte) viene spostata automaticamente al momento dell'apertura.

**Scadenze**: la data stampata sulla confezione la registra solo se la scrivi. Se non la scrivi, il bot usa durate tipiche dopo l'apertura (pesto ~5 giorni, confettura ~21, latte ~4) e le mostra come stima. Nessuna data inventata.

**Riferimenti liberi**: non serve scrivere il nome esatto. "butta il pesto", "ho finito le zucchine", "apri il latte" funzionano anche con plurali/singolari, accenti e piccoli refusi ("zuccine" → "Zucchine"), e l'LLM vede l'inventario per capire riferimenti vaghi. Se più alimenti corrispondono, il bot mostra i candidati con pulsanti e non tocca nulla finché non scegli.

**Scontrino** (foto, immagine o PDF): invia lo scontrino come foto o come documento PDF. Per i PDF digitali il bot estrae il testo; per quelli scansionati converte le prime pagine in immagini e le legge con il modello vision. Gli articoli letti con sicurezza vengono registrati subito; per quelli incerti il bot mostra una lista numerata e puoi confermare o correggere in linguaggio naturale (es. "conferma tutti", "scarta il 2", "il 1 è pesto non latte") oppure con i pulsanti.

Per i PDF servono `pdftotext` e `pdftoppm` (pacchetto `poppler-utils`):

```sh
sudo apt install poppler-utils
```

**Vocale** — manda un vocale: il bot lo trascrive, mostra il testo e lo tratta come un messaggio normale. Puoi dettare acquisti, chiedere ricette o la lista, oppure rispondere a una conferma scontrino. Per i vocali serve `opusdec` (pacchetto `opus-tools`):

```sh
sudo apt install opus-tools
```

**Interfaccia** — il menu “/” di Telegram mostra i comandi con la descrizione. `/start` ha i pulsanti rapidi (Lista, Scadenze, Suggerisci, Aiuto) e `/lista` ha “Cucina con le anomalie”, “Scadenze”, “Aggiorna” e le azioni rapide sulle prime due unità urgenti (“✅ finito”, “📖 aperto”).

**Report mattutino** — alle 9:00 (`Europe/Rome`) il bot manda un digest con le unità in scadenza nei prossimi 3 giorni e una ricetta pronta. Se non c'è nulla in scadenza non manda nulla; puoi forzarlo con `/digest`. Ora e fuso si cambiano con `DIGEST_HOUR` e `TIMEZONE`.

## Dati e privacy

- I dati sono salvati **solo sul server**, in un database SQLite nella cartella `data/`.
- `data/`, `backups/` e `.env` sono **esclusi da git** (vedi `.gitignore`): non finiscono mai nella repository.
- Il backup è **locale** sul server (cartella `backups/`), mai pushato su GitHub.

## Deploy su VPS / Raspberry Pi

```bash
# Sul server
git clone <url-della-repo> ~/tore-bot
cd ~/tore-bot
npm ci
npm run build

# Crea .env con i tuoi valori reali (non committarli!)
cp .env.example .env && nano .env

# Crea le cartelle dati (richieste dal servizio systemd)
mkdir -p data backups

# Installa come servizio systemd
sudo cp torebot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now torebot
sudo journalctl -u torebot -f
```

Se il servizio non è nella home di `ubuntu`, adatta `WorkingDirectory` e `ReadWritePaths` nel file `.service`.

**Aggiornare il bot** — `deploy.sh` presume che la directory sul server sia un clone git:

```bash
cd ~/tore-bot && ./deploy.sh
```

Se la directory sul server **non** è un repository git (come sul VPS attuale), sincronizza i sorgenti con `rsync` dal Mac, poi ricompila e riavvia:

```bash
rsync -az --delete --exclude node_modules --exclude dist --exclude data --exclude backups --exclude .env --exclude .git ./ ubuntu@server:~/tore-bot/
ssh ubuntu@server 'cd ~/tore-bot && npm ci && npm run build && sudo systemctl restart torebot'
```

**Backup automatico** (copia locale del database, ogni notte alle 3:15):

```bash
crontab -e
# aggiungi:
15 3 * * * cd ~/tore-bot && ./backup.sh >> backups/backup.log 2>&1
```

## Struttura del progetto

```
src/
  bot.ts        — logica del bot e comandi (grammY)
  config.ts     — lettura e validazione delle variabili d'ambiente
  database.ts   — SQLite: schema e funzioni di accesso
  match.ts      — corrispondenza fuzzy tra riferimenti liberi e nomi salvati
  quantity.ts   — conteggi (pezzi/confezioni) e misure (g/kg/ml/l): parsing e consumo
  llm.ts        — chiamate LLM (interpretazione, ricette, scontrini, vocali)
  audio.ts      — conversione OGG/Opus in WAV per la trascrizione
  pdf.ts        — estrazione testo e conversione in immagini dei PDF
  persona.ts    — identità, tono e terminologia di T.O.R.E.
  logger.ts     — log su console/journal
  types.ts      — tipi condivisi
backup.js       — backup del database (eseguito da backup.sh)
deploy.sh       — aggiornamento sul server (git clone)
torebot.service — unit systemd
```

## Personalizzazioni

- **Personalità**: modifica `src/persona.ts` per cambiare tono, terminologia e prompt di T.O.R.E.
- **Lingua**: i prompt sono in `src/persona.ts`; per cambiare lingua modifica `INTENT_SYSTEM` e `RECIPE_SYSTEM`.
- **Altro provider LLM**: basta cambiare `LLM_BASE_URL`, `LLM_MODEL` e `LLM_API_KEY` (es. OpenAI, Anthropic-compatibile, Ollama locale).
- **Più utenti autorizzati**: sostituisci il controllo su `OWNER_USER_ID` con una lista di ID.

## Note

- Il bot usa long-polling: non serve aprire porte o avere un IP pubblico.
- `better-sqlite3` di solito ha binari precompilati; se la build nativa fallisce sul tuo server: `sudo apt install build-essential python3`.
