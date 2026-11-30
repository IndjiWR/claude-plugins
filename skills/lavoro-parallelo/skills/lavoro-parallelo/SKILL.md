---
name: lavoro-parallelo
description: Usa quando coordini teammate o subagent: all'avvio, a ogni report o chiusura di un agente, alla ripresa da un handoff, o quando l'utente chiede di parallelizzare.
---

# Lavoro parallelo

Chi coordina tiene attivi insieme tutti i task lanciabili, fino al tetto. Il collo di bottiglia tipico non è
non saper parallelizzare: è guardare solo i task che si hanno in mano (handoff, ultimo piano) e chiudere il turno
con «resta solo X, aspetto». A ogni evento si riconta e si rilegge il backlog.

## Registro

File `docs/team/parallelo.md` (o il percorso indicato dal progetto; crealo se manca). Una riga per task:

```
| task | stato (attivo/lanciabile/bloccato/fatto) | dipende da | file toccati | agente | motivo se bloccato |
```

Le fonti del registro sono **tutte**: il backlog del progetto (file di stato, registro, piani, issue, «da fare»),
l'handoff e i report. Un task del backlog che rientra nel lavoro già affidato al progetto è un task, non lavoro
inventato. Restano fuori, annotati come bloccati, i task che richiedono una decisione, un'approvazione o un
permesso dell'utente, o un'azione irreversibile non ancora autorizzata (deploy, spese, migrazioni).

Il task **lanciabile** soddisfa tre condizioni:
1. dipendenze chiuse;
2. file toccati disgiunti da quelli degli agenti attivi (test compresi), ognuno nel proprio worktree; il brief
   elenca i file previsti e chiede un ESITO prima di toccarne altri;
3. posto libero sotto il tetto, integratore compreso (tetto in ordine da utente, brief, CLAUDE.md; altrimenti 4)
   e nessun limite d'uso segnalato.

Prima di dichiarare bloccato un task, spezzalo:
- troppo grande → per lotto o per file;
- un solo file in comune (conteggi nei test, indice, registro) → il task fa la parte disgiunta e lascia la riga
  sul file comune all'integratore, che la scrive al suo giro.

## Ciclo a ogni evento

Eventi: avvio, report o ESITO, chiusura di un agente, ripresa da handoff, messaggio della coordinatrice.

1. Aggiorna il registro (stato, agente chiuso, nuovi task dal report).
2. Rileggi il backlog del progetto e aggiungi i task nuovi.
3. Conta: attivi N, lanciabili M.
4. Se N < tetto e M > 0: lancia subito, nello stesso messaggio, tanti lanciabili quanti posti liberi, ognuno con
   worktree proprio, file previsti nel brief, `model` ed `effort` espliciti. Eccezione: l'evento è un ESITO
   negativo o un incidente che cambia il quadro; prima gestisci quello, poi riconta.
5. Se M = 0: prova a spezzare un task bloccato; se non si può, scrivi il motivo nella riga di stato.
6. Solo dopo, rispondi all'evento e chiudi il turno con la riga di stato.

## Limiti

- File in comune fra due task (test compresi) che non si può lasciare all'integratore: in sequenza.
- Unioni in main: un solo integratore alla volta. Il lavoro sui rami continua in parallelo.
- Mai due agenti sullo stesso task.

## Riga di stato

In ogni report e a fine di ogni turno:

```
in parallelo: N/tetto · lanciabili: M · bloccati: K (motivo breve per ciascuno)
```

Se la riga dice `N < tetto` e `M > 0`, il turno non è finito: torna al passo 4. Quando scrivi un handoff, mettici il
percorso del registro e la riga di stato: la ripresa riparte da tutti i task, non solo da quelli in corso.

## Giustificazioni da riconoscere

| Pensiero | Realtà |
|---|---|
| «Non c'è nulla da parallelizzare» | Hai guardato solo i task in mano. Rileggi il backlog. |
| «Quei task non erano nell'handoff / nel piano» | L'handoff è un riassunto, non il backlog. |
| «Il backlog non è un mandato, non invento lavoro» | È lavoro già affidato al progetto. Fuori solo ciò che serve all'utente decidere. |
| «Parallelizzare valeva per i task già noti» | Valeva per tutti i task indipendenti. |
| «Cambierebbe file che l'integratore sta toccando» | Spezza: il task fa la parte disgiunta, il file comune lo aggiorna l'integratore. |
| «Resta attivo solo X, aspetto il suo esito» | Con un posto libero e un lanciabile, questa riga è un errore. |
| «Lo lancio dopo che X ha finito» | Solo se dipende davvero da X: scrivilo nel registro. |

## Errori comuni

- Ricontare solo all'avvio e non a ogni chiusura.
- Lanciare un task per volta, aspettando ciascun report.
- Dichiarare «bloccato» un task grande invece di spezzarlo.
- Riga di stato senza motivo dei bloccati.
