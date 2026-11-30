# lavoro-parallelo 0.1.0 — tenere attivi più task indipendenti possibile

Origine: richiesta dell'utente del 30/11. Prova: pokefootleague, sessione `138d2c0d`. Alle 15:38 la coordinatrice
gira «parallelizza il più possibile». Il capo-team lo mette in memoria e nell'handoff. Dopo il /clear lancia i 3
compiti dell'handoff (15:41), poi a ogni chiusura scrive «resta attivo solo X, aspetto il suo esito» (16:01, 16:21,
16:29). Dalle 16:01 alle 16:52 c'è un solo agente attivo, finché la coordinatrice non lo richiama. I compiti
indipendenti (mosse senza clip, Pokémon mancanti) non erano nella lista dell'handoff: il capo-team guardava solo i
compiti già noti e non ricontrollava mai il backlog.

## Diagnosi (fase RED)

- Scenario con i task già elencati e marcati indipendenti, contesto fresco: 3/3 parallelizzano bene. Il metodo
  «lancia gli indipendenti» lo conoscono già.
- Scenario del 16:20 reale (integratore chiuso, backlog in `docs/stato.md` fuori dall'handoff): 3/3 (2 Sonnet,
  1 Opus) lanciano un solo agente. Frasi: «non c'è nulla da parallelizzare», «non erano compiti dell'handoff»,
  «il backlog non è un mandato, non invento lavoro», «cambierebbero i conteggi che l'integratore sta correggendo».
- Il guasto è altrove: (1) la lista dei task lanciabili è solo quella che si ha in mano (handoff, ultimo piano),
  non il backlog del progetto; (2) a ogni evento si chiude il turno con «aspetto X» senza ricontare gli attivi.

## Skill `lavoro-parallelo`

Plugin solo-skill in `skills/lavoro-parallelo/`. Contenuto, in forma di ricetta e non di divieti:

1. **Registro dei task** su file (`docs/team/parallelo.md` o il percorso dato): per ogni task stato, dipendenze,
   file toccati, agente. Si alimenta dal backlog del progetto (stato, registro, issue), non solo dall'handoff.
2. **Lanciabile** = dipendenze chiuse + file disgiunti da quelli degli agenti attivi + posto sotto il tetto.
3. **Ciclo a ogni evento** (report, chiusura, ripresa da handoff): aggiorna il registro → conta gli attivi → se
   attivi < tetto e c'è un lanciabile, lancia prima di chiudere il turno. Se non ce ne sono, rileggi il backlog e
   prova a spezzare un task grande; se non ne esce niente, scrivi il motivo.
4. **Limiti**: file in comune → in sequenza; unioni in main solo via integratore, una alla volta;
   tetto dato da utente, brief o CLAUDE.md (default 4), integratore compreso.
5. **Riga di stato** in ogni report e chiusura di turno: `in parallelo: N/tetto · lanciabili: M · bloccati: K (motivo)`.
   Con N<tetto e M>0 la riga è un errore da correggere prima di chiudere.
6. L'handoff riporta il registro: la ripresa riparte da quello, non dai soli compiti in corso.

Attivazione: plugin non globale, abilitato in `pokefootleague/.claude/settings.json` (`enabledPlugins`).
Descrizione corta, che dice solo quando usarla.

## Verifica

- GREEN, stesso scenario con la skill: 3/3 (2 Sonnet, 1 Opus) rileggono il backlog, spezzano in lotti, arrivano
  a 5/5 con l'unione in sequenza dopo la correzione dei conteggi e chiudono con la riga di stato.
- Prova reale (`claude -p --plugin-dir`, Sonnet coordinatore, subagent Haiku, 5 task + 1 dipendente, tetto 3):
  la skill si attiva dalla descrizione senza essere nominata, 3 lanci nello stesso messaggio, rilancio a ogni
  chiusura, sintesi lanciata dopo l'ultimo risultato.

## Mod (proposta, non fatta in 0.1.0)

Hook `Stop` (lead) che, se c'è un solo agente attivo e il registro contiene lanciabili, blocca la chiusura del turno
con un promemoria. Si fa solo se la prova con la skill mostra che la deriva resta.
