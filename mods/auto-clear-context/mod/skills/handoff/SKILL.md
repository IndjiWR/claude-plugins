---
name: handoff
description: Salva lo stato del lavoro in .claude/handoff/pending/<id della sessione>.md del repo principale, lo fa validare da un subagent fresco e lo segna come validato, così la mod auto-clear-context esegue /clear e fa ripartire il lavoro da solo. Da usare quando la mod segnala una zona di contesto (morbida, dura, margine di sicurezza) o quando l'utente chiede un handoff.
---

# Handoff

1. **Porta il lavoro a un punto stabile**, secondo la zona che la mod ha segnalato:
   - **morbida** (o handoff chiesto dall'utente): il prossimo punto naturale, cioè un sotto-task finito e verificato (test verdi o build ok), il risultato di un subagent integrato, il momento prima di aprire un file nuovo o iniziare un sotto-task nuovo, la fine di una risposta quando il passo dopo è un argomento nuovo. Mai a metà di un edit, con modifiche su più file incoerenti, a metà di un debug o con una domanda all'utente in sospeso.
   - **dura**: completa l'azione atomica in corso e non iniziarne altre.
   - **margine di sicurezza**: subito, anche con lavoro a metà.

   In ogni zona: nessun lavoro in background ancora attivo (subagent, comandi in background, monitor): aspettalo o fermalo. Se in zona dura o nel margine resta lavoro a metà (debug aperto, test rossi, modifica incompleta), l'handoff ha la sezione "Lavoro interrotto".
2. **Raccogli i fatti, non andare a memoria**: `git status --short`, `git rev-parse --abbrev-ref HEAD`, `git log --oneline -5` e l'esito dei comandi di test/build che citerai. Ciò che non hai verificato in questa sessione va in "Ipotesi da verificare", non in "Stato verificato".
3. **Se sei un agente** (subagent o teammate: la nota della mod indica un file `…--<id agente>.md`), da qui segui la «Variante agente» in fondo, non i passi 3-6: il file `${CLAUDE_SESSION_ID}.md` è della sessione principale.

   **Scrivi `<radice>/.claude/handoff/pending/${CLAUDE_SESSION_ID}.md`**, dove `<radice>` è la radice del repo principale anche se lavori in un worktree: esegui `git rev-parse --path-format=absolute --git-common-dir` e togli il `/.git` finale (se l'uscita non finisce con `/.git` o non sei in git, la root del progetto). Usa il percorso assoluto; se la nota della mod ne indica uno, è quello. In un worktree il file sta fuori dal cwd e Write può chiedere il permesso: se è negato, non annunciare l'handoff e dillo nella riga finale. Usa il formato qui sotto (punta a 1.000-2.000 token, massimo 10.500 caratteri), `status: draft` e `session: ${CLAUDE_SESSION_ID}`.
   - È il file di questa sessione. Nella stessa cartella possono lavorare altre sessioni, ognuna con il suo, e la mod esegue /clear solo nella sessione che l'ha scritto e allega l'handoff alla sessione pulita che la segue.
   - Non scrivere in `.claude/handoff/pending.md` (il file condiviso delle versioni precedenti) né nel file di un'altra sessione.
   - Solo se il percorso qui sopra non contiene un id di sessione, usa quello dell'ultima nota di zona della mod e metti in `session` l'id che compare nel nome di quel file.
   - Se il progetto è un repo git, `.claude/handoff/` deve stare in `.git/info/exclude`; aggiungilo se manca. Niente commit né push di questi file.
4. **Salta la validazione se è già valida**: se prima di riscrivere il file esisteva con `status: validated` e `validated_hash: sha256:<hash>`, e il corpo (tutto dopo il secondo `---`) ha lo stesso hash (`awk 'c>=2{print} /^---$/{c++}' <file> | shasum -a 256`), non lanciare il validatore: tieni `validated_hash` e `rounds` e vai al passo 5. Se il corpo è cambiato, valida come sotto.
   **Controllo scriptato**: chiama il tool `mcp__auto-clear-context__check_handoff` con `path` = percorso assoluto del file. Verifica gratis sezioni, dimensione, percorsi citati, `branch`/`head`, `git status` e una prova per ogni voce di «Stato verificato» e di «Fatto quando»: correggi ogni lacuna che elenca e richiamalo, al più 2 volte dopo la prima chiamata, finché risponde «controllo superato» (una riga «avviso» sulla lunghezza, tra 9.001 e 10.500 caratteri, non è una lacuna: non accorciare il file); le lacune che restano dopo la seconda correzione vanno nella sezione `## Lacune residue` e si prosegue col validatore (se il tool non c'è, controlla tu quei punti).
   **Fallo validare** dall'agent `auto-clear-context:handoff-validator`, in foreground, con `model: sonnet` (l'effort low è nella sua definizione), passandogli il percorso assoluto del file e, sulla riga dopo, `Controllo scriptato superato: percorsi, branch/HEAD e git status già verificati, non ricontrollarli.` Confronta la sua ricostruzione con lo stato reale. **Con `VERDETTO: completo` vai al passo 5, anche se ci sono NOTE**: sono facoltative, applicane al volo quelle utili senza rilanciarlo. Solo con `da integrare` correggi le lacune, ripassa dal controllo scriptato e rilancia.
   **Tetto: al massimo 2 giri di validator.** Dopo la seconda bocciatura non lanciarne un terzo: aggiungi in fondo la sezione `## Lacune residue` con le lacune che restano (una per riga, con il motivo per cui non le chiudi) e vai al passo 5.
5. **Segna l'handoff come validato** nel frontmatter: `status: validated`, `validated_at` (ISO 8601), `rounds` e `validated_hash: sha256:<hash del corpo, calcolato come al passo 4>`; `session` resta com'è. Se è un handoff di **pausa** (spegnimento del PC, chiusura notturna, stop chiesto dall'utente) aggiungi `mode: pausa`: la mod esegue /clear e archivia l'handoff, ma non fa ripartire il lavoro.
6. **Verifica il file con `test -s <percorso assoluto>`**: se fallisce (manca o è vuoto), riscrivilo e non annunciarlo. Poi **chiudi il turno con una sola riga** che nomina il file dell'handoff con il percorso assoluto, senza altre azioni. A fine turno la mod esegue /clear, allega l'handoff alla sessione pulita e fa ripartire il lavoro (con `mode: pausa` resta fermo: l'handoff va in `.claude/handoff/archive/` e si allega al primo prompt dell'utente); se il /clear non arriva, la riga dice da quale file riprendere a mano.

## Formato

Ogni sezione è obbligatoria; se non ha contenuto scrivi "nessuno", tranne "Lavoro interrotto" che compare solo quando serve.

```markdown
---
status: draft
session: ${CLAUDE_SESSION_ID}
created_at: <ISO 8601>
validated_at:
rounds: 0
validated_hash:
branch: <branch git, o "nessun repo">
head: <sha corto di HEAD>
mode: <solo per una pausa: "pausa"; altrimenti togli la riga>
---
# Handoff: <titolo del lavoro>

## Obiettivo
<che cosa si costruisce e perché, 2-4 righe>
- Fatto quando: <criterio verificabile di tutto l'obiettivo, compresa la parte ancora da fare: `<comando>` → <esito atteso>, il file atteso o il fatto osservabile; con più parti, una riga «Fatto quando (<parte>)» ciascuna>

## Vincoli dell'utente
- "<vincolo citato parola per parola>"

## Stato verificato
- <cosa funziona adesso>: `<comando>` → <esito in una riga> (ogni voce ha la sua prova: se non è un comando, la fonte: tool, commit, parole dell'utente)

## Modifiche
- `<percorso>[:riga | simbolo]`: <cosa è cambiato e perché, una riga>
- Non committato: <file da `git status --short`, o "nessuno">

## Decisioni
- <decisione>: <motivazione>; scartato <alternativa> perché <motivo>

## Strade escluse
- <tentativo>: <perché non funziona, così non si riprova>

## Ipotesi da verificare
- <assunzione non ancora provata e come verificarla>

## Task
- [fatto | in corso | da fare | bloccato] <task>: <descrizione>
  - [stato] <sotto-task>: <descrizione>

## Metodo di coordinamento
- Task list: <dove sta e come si aggiorna>
- Skill da richiamare: `<plugin:skill>`: <a che punto del flusso; per esempio executing-plans al task 3 del piano>
- Plugin, server MCP e CLI necessari: <nome>: <a cosa serve; se è spento o non connesso, dillo>
- Subagent e ruoli: `<tipo di agent>`: <chi fa cosa>
- Teammate attivi: <nome>: <tipo, compito, a che punto è; la mod li rilancia col loro nome, quindi riportalo esatto>
- Build e test: <comandi esatti>
- Convenzioni: <stile, naming>

## Riferimenti
- `<percorso o URL>`: <cosa contiene: spec, piano, log; non copiarne il contenuto>

## Lavoro interrotto
<solo se l'handoff parte in zona dura o nel margine di sicurezza con lavoro a metà>
- In corso: <cosa si stava facendo e a che punto è rimasto>
- Test che falliscono: `<comando>`: <errore, le righe che contano>
- Primo passo per riprendere: <azione concreta, con file e comando>

## Verifica alla ripresa
- `<comando>`: <esito atteso> (da lanciare prima di toccare il codice)

## Prossimo passo immediato
<una sola azione concreta: file, simbolo, comando>
- Poi: <passi successivi in ordine>
```

## Regole

- **Autosufficiente**: si legge a freddo. Niente "come detto sopra", "quel file", "la soluzione di prima".
- **Solo fatti verificati** in "Stato verificato"; il resto va in "Ipotesi da verificare". Niente "fatto" senza prova: ogni voce porta comando (o fonte) ed esito, anche quelle su processi avviati, messaggi mandati, tempi e file aggiornati.
- **Una domanda all'utente in sospeso** si riporta per intero, con che cosa vale come risposta e che cosa fare finché non arriva. Ordine dei passi uguale in "Task" e in "Prossimo passo immediato"; ore con il fuso ("ora locale" o UTC); le variabili (`$W`) definite nella sezione che le usa.
- **Riferimenti, non contenuti**: percorsi con riga o simbolo; niente output grezzo di tool, stack trace o log interi (al massimo le 2-3 righe che contano).
- Niente segreti (token, password, chiavi).
- Percorsi relativi alla root del progetto.
- Skill, plugin e agent con il **nome esatto** con cui si invocano (`plugin:skill`), solo quelli in uso o necessari per i prossimi passi; "nessuno" se non ce ne sono.
- I vincoli dati dall'utente (per esempio "niente commit") vanno in "Vincoli dell'utente", parola per parola.
- "Lavoro interrotto", quando c'è, ha sempre i suoi tre elementi; senza test che falliscono lo dice ("nessuno"). Le ipotesi escluse vanno in "Strade escluse".

## Variante agente

Vale quando la nota di zona arriva a un subagent o a un teammate (non alla sessione principale) e indica il percorso del file. Sostituisce i passi 3-6: un agente non scrive `${CLAUDE_SESSION_ID}.md` (è il file della principale; con `agent:` nel frontmatter la mod lo ignora).

- **File**: quello della nota, con il percorso assoluto nel repo principale (`<radice>/.claude/handoff/pending/<sessione>--<id agente>.md`, `<radice>` come al passo 3, anche se il tuo cwd è un worktree), non `${CLAUDE_SESSION_ID}.md`. Stesso formato, ma frontmatter `status: ready` (non `draft`) e `agent: <id agente>`; per un teammate da fermare (chiusura, spegnimento, stop chiesto) aggiungi `mode: pausa`: la mod lo valida, lo archivia e ferma il teammate senza rilanciarlo.
- **Commit**: prima di scrivere l'handoff committa i file che hai modificato tu, per nome (`git add <file>…`; mai `git add -A` né `git add .`; mai i file di `.claude/handoff/`), con un messaggio che dica il punto raggiunto. Se non puoi (test rossi, file in comune con altri, permesso negato, niente repo git), elenca nell'handoff, in «Modifiche», alla riga «Non committato», i file non committati e il motivo.
- **Teammate**: non lanciare il validatore e non segnare `validated`. Scrivi il file, chiudi il turno con la sola riga `HANDOFF <percorso>: la mod valida e rilancia questo teammate, non riprendere da solo`: la mod lo valida, ferma il teammate e lo rilancia con lo stesso nome, tipo e modello (non l'effort), dandogli l'handoff come prompt.
- **Subagent**: la mod non lo valida. Chiama `mcp__auto-clear-context__check_handoff` sul file (se c'è) e correggi le lacune, poi controllalo da solo sui punti di testo del validatore (nessun validator) e rispondi con una sola riga: `HANDOFF <percorso>: rilancia un subagent <tipo> con prompt «Riprendi dall'handoff <percorso>»`. Chi ti ha lanciato rilancia.
- **Prima della riga finale** `test -s <percorso>`: se fallisce, riscrivi il file e non annunciarlo.
- Se il compito si chiude in pochi passi, finiscilo e rispondi come al solito. Niente `/clear` dentro un agente.
