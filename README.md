# T.O.R.E. — The Obscure Refrigerator Entity

A **personal** Telegram bot for managing your pantry and fridge. Log what you buy and what you have at home, mark when you open a package, and let the bot help you **avoid food waste** by reminding you what to eat first and suggesting what to cook.

🇬🇧 English · [Italiano](README.it.md)

## Personality

T.O.R.E. is a semi-sentient government refrigeration-monitoring unit. It speaks like a dystopian bureaucrat with dry irony, and uses its own technical vocabulary:

| Term | Meaning |
|---|---|
| `CURRENT SPECIMENS` | inventory |
| `ANOMALIES` | urgent / expired food |
| `EXPIRATION EVENTS` | expiries / openings |
| `CONSUMPTION RECORDS` | consumed items |
| `ENTITY MEMORY` | event history |
| `RECOMMENDATIONS` | recipe suggestions |

The personality and terminology prompts live in `src/persona.ts`.

## What it does

- **Inventory** — keep track of what you have at home, split by fridge / freezer / pantry.
- **Quantities** — track pieces (snacks, yoghurt, eggs, packages) and weights/volumes (flour, pasta, rice, milk): when you consume something the bot reduces the quantity and only archives the item when it reaches zero.
- **Receipts** — send a photo, an image or a **PDF** of a receipt; the bot reads the food and records it, asking for confirmation on uncertain items.
- **Voice notes** — send a voice note; the bot transcribes it and treats the text as a normal message (purchases, recipes, lists, confirmations).
- **Openings** — mark when you open a package ("I opened the pesto") and the bot estimates how many days it will last.
- **Anti-waste** — highlights food opened the longest or about to expire (🔴 eat now, 🟠 expiring soon).
- **Morning report** — at 9:00 it sends the day's expiries with a ready recipe; `/digest` sends it immediately.
- **Recipe suggestions** — "what can I cook tonight? quick and high-protein": the bot reads the inventory, suggests recipes that use urgent food first and checks whether the available quantities are enough.
- **Notes and preferences** — store allergies, dislikes and permanent information ("I hate cauliflower", "I'm allergic to nuts") and respect them in recipe suggestions.
- **Free conversation** — talk to it naturally: it distinguishes inventory actions, notes to remember and small talk.
- **Only you** — the bot replies exclusively to your Telegram user ID (`OWNER_USER_ID`).

## How it works

The bot combines three components:

1. **[grammY](https://grammy.dev/)** for the Telegram interface (long polling, no public IP needed).
2. **SQLite** ([better-sqlite3](https://github.com/WiseLibs/better-sqlite3)) for local data.
3. **An LLM** for three jobs:
   - *understanding natural-language messages* and turning them into structured actions (add / open / finish / remove / list / suggest / note / chat);
   - *generating recipes* from the current inventory and notes;
   - *reading receipts* from photos and PDFs (vision model) and recording the food, asking for confirmation on uncertain items.

By default it uses **OpenCode Go** (`https://opencode.ai/zen/go/v1`), but any OpenAI-compatible endpoint works by changing `LLM_BASE_URL` and `LLM_MODEL` (receipts need a multimodal model in `LLM_VISION_MODEL`).

## Requirements

- Node.js 18+
- A Telegram bot created with [@BotFather](https://t.me/BotFather) (`/newbot`)
- Your Telegram user ID (ask [@userinfobot](https://t.me/userinfobot))
- An LLM API key (e.g. OpenCode Go from https://opencode.ai/auth)

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Create the .env file from the template
cp .env.example .env

# 3. Fill in the values in .env (BOT_TOKEN, OWNER_USER_ID, LLM_API_KEY)

# 4. Start in development mode
npm run dev
```

## Configuration (`.env`)

| Variable | Description |
|---|---|
| `BOT_TOKEN` | Telegram bot token (from @BotFather) |
| `OWNER_USER_ID` | Your Telegram user ID: **only** this user can use the bot |
| `LLM_API_KEY` | LLM API key (e.g. OpenCode Go) |
| `LLM_BASE_URL` | OpenAI-compatible endpoint (default: OpenCode Go) |
| `LLM_MODEL` | Text model (default `deepseek-v4.1-flash`) |
| `LLM_VISION_MODEL` | Vision model for receipts (default `deepseek-v4.1-flash`) |
| `TRANSCRIBE_MODEL` | Voice transcription model (default `mimo-v2.6-flash`) |
| `TRANSCRIBE_LANGUAGE` | Expected transcription language (default `it`) |
| `OPUSDEC_BIN` | Binary to convert OGG/Opus to WAV (default `opusdec`) |
| `PDFTOTEXT_BIN` | `pdftotext` binary for digital PDFs (default `pdftotext`) |
| `PDFTOPPM_BIN` | `pdftoppm` binary to turn scanned PDFs into images (default `pdftoppm`) |
| `DIGEST_HOUR` | Local hour of the morning report, 0-23 (default `9`) |
| `TIMEZONE` | Digest timezone (default `Europe/Rome`) |
| `DATA_DIR` | Database directory (default `./data`) |

With OpenCode Go you can switch between models compatible with `/chat/completions`, for example `hy3`, `glm-5.2`, `kimi-k2.6`, `longcat-2.0`, `mimo-v2.5`.

## Usage

**Commands:**

| Command | Description | Example |
|---|---|---|
| `/lista [zone]` | What's at home (or only in the fridge/freezer/pantry), with expiry warnings and quick buttons | `/lista frigo` |
| `/scadenze` | What's about to expire in the next 3 days | `/scadenze` |
| `/suggerisci [filters]` | Recipe ideas | `/suggerisci veloce e fresco` |
| `/digest` | Send the expiry report with a recipe now | `/digest` |
| `/status` | Uptime, model, counts, last backup | `/status` |
| `/memoria` | Event history (ENTITY MEMORY) | `/memoria` |
| `/nota <text>` | Add a note or permanent preference | `/nota il cavolfiore mi fa schifo` |
| `/osservazioni` | List saved notes | `/osservazioni` |
| `/eliminanota <id>` | Remove a note (the id is shown by `/osservazioni`) | `/eliminanota 3` |
| `/reset conferma` | Wipe inventory, memory and notes (asks for confirmation without arguments) | `/reset conferma` |
| `/apri <name>` | Mark a package as opened | `/apri pesto` |
| `/finisci <name>` | Record one unit consumed (archives at zero; asks for the amount on weighed items) | `/finisci latte` |
| `/elimina <name>` | Remove a food item | `/elimina pesto` |
| `/svuota [zone]` | Empty the whole inventory or a single zone (asks for confirmation) | `/svuota frigo` |
| `/privacy` | How your data is handled | `/privacy` |
| `/aiuto` | Show the command list | `/aiuto` |

**Natural language** (the LLM understands and acts):

- "ho comprato 3 zucchine e un barattolo di pesto" — *I bought 3 courgettes and a jar of pesto*
- "ne ho mangiata una" — *I ate one of them* (reduces the quantity: 3 → 2)
- "ho usato 200g di farina" — *I used 200g of flour* (reduces the recorded weight)
- "ho aperto il pesto" — *I opened the pesto* (the bot estimates its shelf life after opening)
- "ho finito il latte" — *I finished the milk*
- "cosa cucino stasera? veloce e proteico" — *what can I cook tonight? quick and high-protein*
- "cosa ho in casa?" — *what do I have at home?*
- "sono allergico alle noci" — *I'm allergic to nuts* (permanent note, respected in recipes)
- "sposta il pesto in frigo" — *move the pesto to the fridge* (explicit move, not an opening)
- "la margarina sono 250 grammi" — *the margarine weighs 250 g* (corrects the quantity, no duplicate)
- "ho comprato il prosciutto, scade il 19/12/2026" — *bought ham, expires 19/12/2026* (records the date too)

**Quantities and corrections**: quantities are compared by kind (weights with weights, counts with the same unit) and plurals are recognised ("uova" updates "uovo"). If you give a different quantity later, the bot treats it as a correction (`op: "set"`) instead of adding or duplicating; "1 pack" followed by "250g" becomes "250 g". Fractions such as "half a bag" or "0.5 l" are supported.

**Zones**: if you name the zone ("in the fridge", "in the pantry") your choice wins; otherwise the bot uses a deterministic table (drinks such as Coke and Red Bull in the fridge, frozen food in the freezer, pasta and tins in the pantry) and leaves genuinely ambiguous products to context. A pantry item that belongs in the fridge once opened (pesto, sauces, jams, mayo, milk) is moved automatically when you mark it opened.

**Expiry dates**: the date printed on the package is only recorded if you type it. If you don't, the bot uses typical shelf life after opening (pesto ~5 days, jam ~21, milk ~4) and shows it as an estimate. No invented dates.

**Loose references**: you don't need the exact name. "butta il pesto" (*throw away the pesto*), "ho finito le zucchine" (*I finished the courgettes*), "apri il latte" (*open the milk*) work with plurals/singulars, accents and small typos ("zuccine" → "Zucchine"), and the LLM sees the inventory to resolve vague references. When several items match, the bot shows the candidates as buttons and changes nothing until you pick one.

**Receipt** (photo, image or PDF): send the receipt as a photo or a PDF document. For digital PDFs the bot extracts the text; for scanned PDFs it turns the first pages into images and reads them with the vision model. Items read with confidence are recorded immediately; for uncertain items the bot shows a numbered list and you can confirm or correct them in natural language (e.g. "conferma tutti", "scarta il 2", "il 1 è pesto non latte") or with the buttons.

PDFs require `pdftotext` and `pdftoppm` (package `poppler-utils`):

```sh
sudo apt install poppler-utils
```

**Voice notes** — send a voice note: the bot transcribes it, shows the text and treats it as a normal message. You can dictate purchases, ask for recipes or the list, or answer a receipt confirmation. Voice notes require `opusdec` (package `opus-tools`):

```sh
sudo apt install opus-tools
```

**Interface** — the Telegram "/" menu shows the commands with descriptions. `/start` has quick buttons (List, Expiring, Suggest, Help) and `/lista` has "Cook the anomalies", "Expiring", "Refresh" and quick actions on the first two urgent items ("✅ finished", "📖 opened").

**Morning report** — at 9:00 (`Europe/Rome`) the bot sends a digest with the items expiring in the next 3 days and a ready recipe. If nothing is expiring it sends nothing; you can force it with `/digest`. Change the hour and timezone with `DIGEST_HOUR` and `TIMEZONE`.

## Data and privacy

- Data is stored **only on the server**, in a SQLite database under `data/`.
- `data/`, `backups/` and `.env` are **git-ignored** (see `.gitignore`): they never end up in the repository.
- Backups are **local** on the server (`backups/`), never pushed to GitHub.

## Deploy on a VPS / Raspberry Pi

```bash
# On the server
git clone <repo-url> ~/tore-bot
cd ~/tore-bot
npm ci
npm run build

# Create .env with your real values (never commit it!)
cp .env.example .env && nano .env

# Create the data folders (required by the systemd unit)
mkdir -p data backups

# Install as a systemd service
sudo cp torebot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now torebot
sudo journalctl -u torebot -f
```

If the service is not in the `ubuntu` home directory, adjust `WorkingDirectory` and `ReadWritePaths` in the `.service` file.

**Updating the bot** — `deploy.sh` assumes the server directory is a git clone:

```bash
cd ~/tore-bot && ./deploy.sh
```

If the server directory is **not** a git repository (like this project's current VPS), sync the sources with `rsync` from your machine instead, then rebuild and restart:

```bash
rsync -az --delete --exclude node_modules --exclude dist --exclude data --exclude backups --exclude .env --exclude .git ./ ubuntu@server:~/tore-bot/
ssh ubuntu@server 'cd ~/tore-bot && npm ci && npm run build && sudo systemctl restart torebot'
```

**Automatic backup** (local database copy, every night at 3:15):

```bash
crontab -e
# add:
15 3 * * * cd ~/tore-bot && ./backup.sh >> backups/backup.log 2>&1
```

## Project structure

```
src/
  bot.ts        — bot logic and commands (grammY)
  config.ts     — environment variable loading and validation
  database.ts   — SQLite: schema and data access
  match.ts      — fuzzy matching between loose references and stored names
  quantity.ts   — counts (pieces/packages) and measures (g/kg/ml/l): parsing and consumption
  llm.ts        — LLM calls (intent, recipes, receipts, voice)
  audio.ts      — OGG/Opus to WAV conversion for transcription
  pdf.ts        — text extraction and PDF-to-image conversion
  persona.ts    — T.O.R.E. identity, tone and terminology
  logger.ts     — console/journal logging
  types.ts      — shared types
backup.js       — database backup (run by backup.sh)
deploy.sh       — server update (git clone)
torebot.service — systemd unit
```

## Customization

- **Personality**: edit `src/persona.ts` to change T.O.R.E.'s tone, terminology and prompts.
- **Language**: the prompts live in `src/persona.ts`; to change language, edit `INTENT_SYSTEM` and `RECIPE_SYSTEM`.
- **Another LLM provider**: just change `LLM_BASE_URL`, `LLM_MODEL` and `LLM_API_KEY` (e.g. OpenAI, Anthropic-compatible, local Ollama).
- **Multiple authorized users**: replace the `OWNER_USER_ID` check with a list of IDs.

## Notes

- The bot uses long polling: no open ports or public IP required.
- `better-sqlite3` usually ships prebuilt binaries; if the native build fails on your server: `sudo apt install build-essential python3`.
