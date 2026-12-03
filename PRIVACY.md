# Privacy — T.O.R.E.

Ultimo aggiornamento: 3 dicembre 2026

T.O.R.E. è il bot della dispensa: registra alimenti, legge scontrini e vocali e suggerisce ricette.

## Dati trattati

- Alimenti: nome, categoria, quantità, posizione e scadenze.
- Eventi: aperture, consumi e smaltimenti.
- Note e preferenze.
- Foto di scontrini, PDF e vocali quando li invii.
- ID dell'utente proprietario.
- Nei log tecnici possono comparire ID utente, comandi e testo trascritto.

## Dove sono salvati

Sul server del gestore, nel database SQLite `data/dispensa.db`. I backup locali restano in `backups/`, leggibili solo dall'amministratore.

## Terze parti

- Telegram, per ricevere e inviare messaggi.
- Il provider LLM/visione/trascrizione configurato riceve immagini, testo o audio quando usi quelle funzioni.

Nessuna pubblicità, profilazione o analytics.

## Cookie

Nessun cookie.

## Cancellazione

`/elimina` rimuove un alimento, `/eliminanota` una nota. Per cancellare tutto, contatta l'amministratore del bot.
