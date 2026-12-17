# agent-monitor

Mod per Claude Code: un pannello live accanto alla chat con gli agenti della sessione e le sessioni di progetto in background. Per ognuno mostra stato, nome, modello, token, durata e turni, e avvisa quando un agente consuma troppo.

## Cosa mostra

- **Riepilogo** in un riquadro: conteggi per gruppo (attivi, in attesa, in coda, finiti, errori; solo quelli non zero), token totali con barra sul budget di sessione (se `sessionBudget` > 0) e token per modello.
- **Limiti d'uso** dell'abbonamento, nel riepilogo: due barre, finestra di **5 ore** e **settimana**, con percentuale e ora del reset (oggi `08:30`, altri giorni `gio 10/12 07:00`). Vedi sotto.
- **Tabella** con una riga per agente sotto la **Sessione principale**: stato, nome ad albero, modello, token con barra (colorata per soglia: verde, giallo, rosso rispetto ad `alertTokens`), **CTX** (contesto usato, vedi sotto), durata e turni. Gli agenti finiti sono in grigio.
- **Selezione**: il pulsante a sinistra della riga (`▸` selezionato, `○` altrimenti) sceglie l'agente. All'apertura è selezionato il primo agente attivo. Sotto la tabella la barra azioni mostra **Transcript** e **Ferma** per l'agente scelto, con il dettaglio `in · out · cache`.
- Su pannelli stretti la tabella si riduce: sotto 70 colonne spariscono TURNI e la barra dei token; sotto 53 sparisce CTX; sotto 50 restano solo glifo di stato, nome e token.
- Si aggiorna ogni `refreshMs` (default 2000 ms) solo mentre il pannello è aperto.
- Se la lista degli agenti non si legge, compare la nota "elenco non aggiornato".

## Sessioni di progetto

Sotto il riepilogo e sopra la tabella degli agenti la sezione **SESSIONI DI PROGETTO** elenca le sessioni in background.

- **Fonti**: `claude agents --json` (sessioni vive) e il registro della coordinatrice `sessioni.json` (opzione `sessionsRegistry`; vuota = nessun registro). Si vedono le sessioni vive e quelle chiuse nelle ultime 24 ore.
- **Stati**: `blocc` (in attesa di te, con il motivo), `lav`, `ferma`, `chiusa`; per le chiuse c'è l'esito.
- **Lettura**: in parallelo agli agenti e al più ogni 10 s, per non lanciare `claude` a ogni aggiornamento.
- Se `claude agents --json` fallisce, la lista resta quella dell'ultima lettura con la nota "sessioni non aggiornate · <motivo>" (uscita e prima riga dello stderr, o errore del lancio).
- **Windows**: il registro predefinito è un percorso macOS; imposta `sessionsRegistry` col percorso Windows di `sessioni.json` (es. `C:\Progetti\corporate\coordinatrice\sessioni.json`). Senza registro il progetto è l'ultima cartella del `cwd`. Se `HOME` manca vale `USERPROFILE`.
- **Dettaglio** della sessione scelta: `id · cwd`, motivo del blocco, esito.
- **Copia attach**: copia `claude attach <id>` negli appunti. Gli id sono validati come esadecimali.
- **Apri nel terminale**: solo nella superficie terminale; apre `claude attach <id>` in una nuova finestra del terminale in uso (opzione `terminalApp`, default `auto`):
  - **Warp** (`TERM_PROGRAM=WarpTerminal`, o `terminalApp: warp`): scrive la launch configuration `~/.warp/launch_configurations/agent-monitor-attach.yaml` (riscritta a ogni pressione) e apre `warp://launch/agent-monitor-attach`. Prerequisiti: Warp installato e registrato per gli URI `warp://` (succede al primo avvio di Warp); nessun permesso di Accessibilità. Se la scrittura o l'apertura falliscono, ripiega su Terminal.app.
  - **Terminal.app** (`Apple_Terminal` e ogni altro terminale, iTerm compreso, o `terminalApp: terminal`): nuova finestra con `osascript`; la prima volta macOS chiede il permesso di Automazione su Terminal.
  - Se tutto fallisce, avviso e copia dell'attach.
  - Con `auto` conta il `TERM_PROGRAM` del processo di Claude: una sessione in background (senza terminale proprio) usa Terminal.app; per Warp anche lì, imposta `terminalApp: warp`.
- Il testo di `/agenti` (fallback) elenca prima le sessioni.
- I subagent sono etichettati per descrizione (poi nome, poi id); l'id è nella riga di dettaglio.

**Limite del motore**: `$.ui.view` può passare solo agli agenti di questa sessione, quindi una mod non può portare la vista su un'altra sessione; si entra con `claude attach <id>`.

## Contesto

La colonna **CTX** (8 caratteri, dopo TOKEN) mostra quanto contesto usa ogni riga, per esempio `47% mor`; la riga delle sessioni di progetto aggiunge `ctx 47% mor`, il testo di `/agenti` `ctx 47% (zona morbida)`.

- **Tre fonti**: la sessione principale legge la finestra dal motore (`$.session.usage()`); i subagent dall'ultima richiesta del modello (`turn.step`: input + cache letta + cache scritta); le sessioni di progetto dal file che ognuna pubblica a ogni turno (nome = id del job, cioè l'`id` di `claude agents --json`).
- **Zone**: `nor`, `mor` (morbida), `dur` (dura), `mar` (margine di sicurezza superato), calcolate con le soglie di auto-clear-context lette da `/config`: morbida = `threshold`, dura = max(`hardThreshold`, morbida + 10) fino a 95, margine = dura + 15 fino a 95. Colori: zona normale col testo normale, morbida gialla, dura rossa, margine rosso in grassetto. Senza auto-clear-context (o con soglia morbida <= 0) non c'è zona: solo la percentuale.
- **Subagent**: la percentuale si mostra solo a parità di modello con la sessione principale (stessa finestra); con un altro modello compaiono i token compatti, senza dato `—`.
- **Limiti**: gli override di `/soglia` non sono visti (valgono solo le soglie di `/config`); le sessioni di progetto compaiono con il contesto solo se hanno agent-monitor installato; i file stanno in `~/.claude/agent-monitor/contesto/<id del job>.json`.

## Limiti d'uso

Le barre **5 ore** e **Settimana** mostrano gli stessi dati di `/usage` (sessione corrente e settimana, tutti i modelli).

- **Fonte**: `rateLimits` del motore (`$.session.usage()` ed evento `session.measure`), cioè le finestre che l'API riporta a ogni risposta. Zero token: nessuna chiamata al modello.
- **Aggiornamento**: spinto dal motore quando una finestra si muove di un punto (`session.measure`), più la lettura del contesto che il pannello già fa a ogni `refreshMs` mentre è aperto. Una lettura vuota non cancella l'ultima buona, e una finestra assente da una lettura tiene il valore precedente.
- **Colori**: verde sotto il 70%, giallo dal 70%, rosso dal 90%.
- **Fallback**: senza dato (chiave API invece dell'abbonamento, nessuna risposta ancora) le barre non compaiono; se manca una sola finestra quella riga dice `n/d`; a reset passato `n/d · reset passato` fino alla risposta successiva.
- Il testo di `/agenti` (fallback) ha la riga `Limiti d'uso: 5 ore 33% (reset 08:30) · settimana 3% (reset …)`.
- **Limiti**: la percentuale è quella dell'ultima risposta dell'API ricevuta da questa sessione, quindi può restare indietro di qualche punto rispetto a `/usage` se altre sessioni consumano nel frattempo; la riga «settimana Fable» di `/usage` non è esposta dal motore.

## Comandi

- `/agenti` apre il pannello **Agenti**. Se non può essere posizionato, risponde con un riepilogo testuale.
- `/agenti chat` torna alla chat.

## Pulsanti

- **Transcript**: apre il transcript dell'agente selezionato.
- **Ferma**: compare solo se l'agente selezionato è attivo. Chiede conferma ("Fermo l'agente ...?") e poi usa `TaskStop`.

## Allarme

Quando un agente supera la soglia `alertTokens` (token di input + output), compare un avviso, una sola volta per ogni agente (esclusa la sessione principale). Con `0` l'allarme è spento.

## Opzioni (`/config`)

| Opzione | Default | Significato |
|---|---|---|
| `alertTokens` | `200000` | Soglia di token per agente. `0` spegne l'allarme |
| `refreshMs` | `2000` | Intervallo di aggiornamento in millisecondi. Minimo `500` |
| `sessionBudget` | `0` | Budget di token della sessione per la barra del riepilogo; `0` la nasconde |
| `terminalApp` | `auto` | Terminale per **Apri nel terminale**: `auto` (Warp se in uso, altrimenti Terminal.app), `warp`, `terminal` |
| `sessionsRegistry` | percorso di `sessioni.json` della coordinatrice | Registro delle sessioni; vuoto = nessun registro |

## Limiti

- Mostra solo gli agenti di questa sessione e le sue teammate, più le sessioni di progetto lette da `claude agents --json` e dal registro.
- L'uso dei token sopravvive ai reload della mod, perché è salvato nello stato di sessione.
- Il pulsante **Ferma** passa da `TaskStop`. Il comportamento dal vivo di `TaskStop` lanciato da una mod va ancora provato.

## Installazione

```
/plugin install agent-monitor@indji-plugins
```

## Licenza

MIT, come il resto del repo.
