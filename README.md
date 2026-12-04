<p align="center">
  <img src="assets/icon.png" width="128" height="128" alt="Icona di WaveDrop">
</p>

<h1 align="center">WaveDrop</h1>

<p align="center">
  Condivisione file in stile AirDrop per Windows, Linux, Android e iPhone, cifrata end-to-end.<br>
  <sub>di <b>Matteo Davanzo</b> · licenza <a href="LICENSE">MIT</a></sub>
</p>

<p align="center">
  <a href="https://github.com/M4Tronick/WaveDrop/releases/latest"><img alt="Ultima versione" src="https://img.shields.io/github/v/release/M4Tronick/WaveDrop?label=versione&color=0a84ff"></a>
  <a href="https://github.com/M4Tronick/WaveDrop/releases/latest"><img alt="Scarica" src="https://img.shields.io/badge/scarica-Windows%20·%20Linux%20·%20Android-34c759"></a>
  <a href="LICENSE"><img alt="Licenza MIT" src="https://img.shields.io/badge/licenza-MIT-8e8e93"></a>
</p>

Condivisione di file in stile AirDrop per Windows (funziona anche su macOS e Linux), con un'interfaccia in sovraimpressione. Ha un'app nativa per **Android** (Kotlin), una per **iPhone** (SwiftUI, compilata da Windows con xtool) e un'app web che funziona su qualsiasi telefono. Tutto è **cifrato end-to-end** e la prima volta si verifica l'altro dispositivo con un **codice a 6 cifre**.

## Come si usa

| Azione | Come |
| --- | --- |
| Aprire WaveDrop | `Ctrl + Alt + D` (si cambia nelle Impostazioni) oppure clic sull'icona vicino all'orologio |
| Inviare file | Clic su un dispositivo → scegli i file, oppure trascinali sull'avatar |
| Inviare cartelle, testo o link | Clic destro sul dispositivo → *Invia una cartella…* / *Invia appunti* |
| Trascinare da Esplora file | Porta i file sulla pillola in alto al centro dello schermo e rilasciali sull'avatar |
| «Invia a» di Esplora file | Impostazioni → Generale → *Mostra in «Invia a»*, poi clic destro su un file → Invia a → WaveDrop |
| Ricevere | Notifica in alto a destra con anteprima: **Rifiuta** / **Accetta**, con la casella *Accetta sempre da…* |

### Primo invio a un dispositivo: il codice
La prima volta che invii a un dispositivo:
1. Sul dispositivo che riceve compare un codice casuale di 6 cifre.
2. Lo scrivi sul tuo PC.
3. I due dispositivi diventano **contatti** e da quel momento si riconoscono da soli.

Se il codice è sbagliato 3 volte, l'abbinamento si annulla. Chi non conosce il codice non può fingersi l'altro dispositivo, e nemmeno mettersi in mezzo alla comunicazione.

### Contatti
In **Impostazioni → Contatti** puoi:
- rinominare un contatto;
- segnarlo come **attendibile**: i suoi file arrivano senza chiedere conferma;
- confrontare il suo codice di sicurezza;
- rimuoverlo;
- abbinare un dispositivo vicino senza inviargli nulla.

Il **clic destro** su un dispositivo nella finestra di WaveDrop apre le altre opzioni: invia file, una cartella o gli appunti, rendilo attendibile, dimenticalo.

### Account (lo stesso profilo su più PC)
In **Impostazioni → Account** accedi con Google su ogni tuo PC:
- **nome, foto e colore** sono gli stessi su tutti;
- anche le **impostazioni** (tema, notifiche, ricezione, ripresa automatica…). Restano di ogni PC la cartella di salvataggio, l'avvio all'accesso, il Bluetooth e la scorciatoia;
- i **contatti abbinati** su un PC valgono sugli altri: niente codice da rifare. I telefoni collegati con il QR restano del PC a cui li hai collegati;
- i tuoi PC si riconoscono tra loro (*Il tuo PC*) e si mandano file **senza chiedere conferma**;
- chi ha abbinato uno dei tuoi PC riconosce anche gli altri, **senza codice**. Basta che quel PC gli abbia mandato o ricevuto qualcosa con WaveDrop 1.3 o successivo.

Entrando in un account che esiste già, un PC prende il profilo e le impostazioni dell'account, e aggiunge i suoi contatti a quelli di tutti. Quando la stessa cosa cambia su due PC, vale la modifica più recente. **Esci** toglie il PC dall'account (profilo e contatti restano com'erano). **Togli** accanto a un altro PC lo fa uscire alla sua prossima sincronizzazione.

I dati dell'account stanno nella cartella nascosta di Google Drive riservata alle app (`appDataFolder`): WaveDrop non vede i tuoi file, e i file che invii non passano mai da Google. Dettagli in [PRIVACY.md](PRIVACY.md).

Su Google, nella pagina dei permessi, spunta la casella sui **dati di configurazione in Google Drive**: senza, l'account non può funzionare.

### Telefono (iPhone e Android)
1. Sul PC apri **Collega telefono** (dall'overlay o da Impostazioni → Telefono).
2. Nell'app WaveDrop tocca **Scansiona il codice QR**. Senza app: inquadra il QR con la fotocamera e tocca **Collega** nella pagina che si apre.

| | Come si installa | Cosa fa in più dell'app web |
| --- | --- | --- |
| **Android** | APK nelle [release](https://github.com/M4Tronick/WaveDrop/releases/latest) (sorgenti in [`android/`](android)) | Compare nel menu **Condividi** di Android; salva in Galleria e in Download; con *Resta raggiungibile* riceve anche con l'app chiusa |
| **iPhone** | Compilata da Windows con xtool: vedi [`ios/README.md`](ios/README.md) | Scanner QR integrato; salva in Foto e in File › WaveDrop; chiave privata nel Portachiavi |
| **App web** | Nessuna installazione: Condividi → *Aggiungi alla schermata Home* (iPhone) o menu ⋮ → *Aggiungi a schermata Home* (Android) | — |

Dal telefono puoi inviare foto, file e testi al PC e accettare quello che il PC ti manda. Le immagini ricevute si salvano in Foto tenendole premute.

**App web nella schermata Home, senza ricollegarla.** Dopo il collegamento l'indirizzo della pagina contiene una chiave (`#h=…`). La chiave sta dopo il `#`, quindi il telefono non la invia mai in rete. Il PC conserva l'identità del telefono cifrata con quella chiave, senza poterla leggere. Quando apri l'icona della schermata Home, la pagina recupera quella copia e torna lo stesso dispositivo, con lo stesso nome e lo stesso identificativo interno, senza QR. Serve perché su iPhone l'icona ha una memoria separata da Safari. Se rimuovi il telefono nelle Impostazioni del PC, anche l'icona viene scollegata. Se l'icona è stata aggiunta prima di collegarsi, nella pagina c'è **Fotografa il codice QR**.

### Da telefono a telefono
Le app native (Android e iPhone) scambiano file anche **direttamente tra telefoni**, senza PC: Android con Android, iPhone con iPhone, Android con iPhone. Basta essere sulla stessa rete Wi-Fi.
1. Apri WaveDrop su entrambi i telefoni. Nella sezione **Telefoni vicini** ognuno vede l'altro.
2. La prima volta, abbinali: tocca **Abbina** accanto all'altro telefono. Sull'altro compare una richiesta: tocca **Mostra il codice QR** e inquadralo con il primo. In alternativa, su uno tocca **Mostra il mio QR** e sull'altro **Inquadra un QR**.
3. Da quel momento l'altro telefono compare accanto ai PC: si invia e si accetta come con il PC.

Come con il PC, tutto è cifrato end-to-end e il QR garantisce che le chiavi siano quelle giuste. Un QR vale **una volta sola** per 5 minuti. In **Impostazioni › Altri telefoni** vedi i telefoni abbinati e i loro codici di sicurezza, puoi rimuoverli e puoi spegnere **Visibile agli altri telefoni**.
- Su **Android**, con *Resta raggiungibile* il telefono riceve anche con l'app chiusa.
- Su **iPhone** riceve solo con WaveDrop aperto, perché iOS sospende le app in background.
- L'app web non può fare da server: questa funzione è solo nelle app native.

### Impostazioni
- **Profilo:** foto o iniziali colorate, nome, codice di sicurezza.
- **Account:** accesso con Google per avere lo stesso profilo su più PC (vedi sopra).
- **Ricezione:**
  - visibilità: *Tutti*, *Solo contatti* (gli estranei non ti vedono nemmeno), *Nessuno*;
  - cartella di salvataggio fissa, oppure *Chiedi ogni volta*;
  - una sottocartella per ogni mittente;
  - accettazione automatica dai contatti attendibili;
  - cosa fare dopo la ricezione;
  - suono di notifica.
- **Generale:** avvio con Windows, isola in alto, «Invia a», scorciatoia, tema, Bluetooth; su Linux anche il **ponte AirDrop** (vedi sotto).
- **Cronologia** dei trasferimenti e **Sicurezza** (dettagli della cifratura, rigenerazione delle chiavi).
- **Informazioni:** autore, licenza, ringraziamenti e **aggiornamenti** (vedi sotto).

### Coda, più destinatari e ripresa
- **Coda.** Puoi mandare altri file a un dispositivo mentre sta ancora ricevendo: si mettono in coda e partono uno dopo l'altro. Gli invii a dispositivi diversi partono insieme.
- **A più persone insieme.** Trascina i file nella finestra, poi tocca un dispositivo dopo l'altro: ognuno riceve gli stessi file. **Invia a tutti** li manda a tutti quelli in vista.
- **Selezioni grandi a parti.** Oltre 2.000 file o 4 GB, l'invio viene diviso in parti che partono una dopo l'altra. Chi riceve accetta una volta sola, e ottiene una copia identica di quello che hai mandato: stesse cartelle e sottocartelle, mai «Foto (1)», «Foto (2)». Vale anche se il PC che riceve si riavvia a metà, per esempio per un aggiornamento.
- **Pausa e ripresa.** Durante un invio a un PC, **Pausa** lo ferma senza perdere niente. Lo stesso succede se cade la connessione, se esci di casa con il portatile o se uno dei due PC si spegne, anche all'improvviso. Quando l'altro dispositivo torna in rete compare *«X è di nuovo raggiungibile: riprendere?»*. **Riprendi** chiede all'altro PC cosa ha già e manda solo il resto: i file completi non ripartono, quelli a metà ripartono dal punto esatto. Lo SHA-256 finale copre lo stesso il file intero. Se premi Riprendi mentre l'altro PC non c'è, l'invio riparte da solo appena torna. **Annulla** invece ferma tutto e chi riceve butta via i pezzi. I pezzi in attesa di ripresa si tengono 7 giorni.
- **Velocità.** Le notifiche di invio e ricezione mostrano la velocità in Mbit/s e il tempo rimanente. In Impostazioni → Generale → *Invio parallelo* scegli quanto viaggia insieme verso un PC:

  | Livello | Pezzi per file | File grandi insieme | Adatto a |
  |---|---|---|---|
  | Ridotto | 2 | 1 | reti lente, dischi meccanici |
  | Automatico | 8 | 2 | quasi sempre |
  | Massimo | 16 | 4 | reti cablate veloci con SSD |

  Tutti i livelli inviano anche più file piccoli insieme.
- **Notifiche.**
  - Una sola notifica per dispositivo, aggiornata sul posto: mostra l'invio in corso, i successivi in coda (*+2 in coda*) e le parti, senza schede che entrano ed escono.
  - **Nascondi** la toglie di mezzo finché il trasferimento non finisce. Con *Durante i trasferimenti → Solo inizio e fine* lo fa sempre, e l'avanzamento resta nell'isola in alto.
  - In *Notifiche → Posizione sullo schermo* scegli l'angolo dello schermo.
- **Ripresa automatica.** Se la rete singhiozza, il pezzo perso viene ritentato fino a 4 volte senza fermare niente; chi riceve riconosce le copie e non le scrive due volte. Se la connessione resta giù, l'invio riprova da solo dopo attese crescenti (3, 6, 12, 24 s, poi ogni 30 s) e riparte appena l'altro PC torna in rete, senza chiedere. Solo una **Pausa** chiesta da te aspetta *Riprendi*. Si disattiva in Impostazioni → Generale → *Riprendi da solo gli invii interrotti*.
- **Niente standby a metà.** Finché ci sono trasferimenti in corso, WaveDrop chiede a Windows di non mettere il PC in sospensione: era una causa comune di invii lunghi che «si fermavano da soli».
- **Registro.** Ogni interruzione finisce, con il motivo tecnico (per esempio `ECONNRESET`, `ECONNREFUSED`), in `transfers.log` nella cartella delle impostazioni: Impostazioni → Generale → *Registro delle interruzioni*.
- **Perché no.** Ogni errore dice cosa è successo e con quale file. La notifica e la *Cronologia* (Perché?) elencano i file non inviati, con il motivo: in uso, senza permessi, collegamento di sistema, modificato durante l'invio.

### Aggiornamenti
WaveDrop controlla l'ultima [release su GitHub](https://github.com/M4Tronick/WaveDrop/releases) all'avvio e poi ogni 6 ore. Il controllo automatico si può spegnere in Impostazioni → Informazioni. Se trova una versione nuova, mostra una notifica, una voce nel menu della barra delle applicazioni e il pulsante **Scarica e installa**. Il file scaricato viene confrontato con `SHA256SUMS.txt` della release; se non corrisponde, viene scartato.

| Installazione | Cosa succede |
| --- | --- |
| Windows, installer | il nuovo `WaveDrop-Setup-*.exe` si installa in silenzio sopra quello attuale e riapre WaveDrop |
| Windows, portatile | il nuovo `WaveDrop-*-portable.exe` viene salvato accanto a quello attuale e avviato |
| Linux, AppImage | il file AppImage viene sostituito con il nuovo e riavviato |
| Android | l'APK viene scaricato e passato all'installer di Android: la prima volta chiede di consentire le installazioni da WaveDrop |
| iPhone | avvisa soltanto: l'app installata con xtool va ricompilata dai sorgenti nuovi |
| App web | si aggiorna da sola insieme al PC che la serve |

Perché l'aggiornamento funzioni, ogni release deve contenere `WaveDrop-Setup-<versione>.exe`, `WaveDrop-<versione>-portable.exe`, `WaveDrop-<versione>.AppImage`, `WaveDrop-Android-<versione>.apk` e `SHA256SUMS.txt`, con un tag `v<versione>`. L'APK va firmato sempre con la stessa chiave, altrimenti Android rifiuta di installarlo sopra quello vecchio.

## Avvio e build

```bash
npm install
npm start            # compila l'app web per telefoni e avvia WaveDrop
npm run start:2      # seconda istanza indipendente, per provare sullo stesso PC
npm run dist         # dist/WaveDrop Setup <versione>.exe (installer) e dist/WaveDrop <versione>.exe (portatile)
npm run dist:linux   # dist/WaveDrop-<versione>.AppImage (da eseguire su Linux)
npm run build:ble    # ricompila l'helper Bluetooth (assets/ble-helper.exe)
npm test             # test dell'adattatore AirDrop sugli output di esempio (test/fixtures/airdrop)
node scripts/make-vectors.js > android/app/src/test/resources/vectors.json   # vettori di test per le app native
```

**Accesso con Google.** Serve un client OAuth, una volta sola:
1. su [console.cloud.google.com](https://console.cloud.google.com) crea un progetto e abilita la **Google Drive API**;
2. in *Schermata consenso OAuth* scegli *Esterno*, aggiungi gli ambiti `openid`, `email`, `profile` e `.../auth/drive.appdata` (tutti non sensibili), poi **Pubblica l'app**. In stato *Test* Google fa scadere l'accesso dopo 7 giorni;
3. in *Credenziali → Crea credenziali → ID client OAuth* scegli **App desktop** e scarica il JSON;
4. salvalo come `google-oauth.json` nella cartella del progetto. È in `.gitignore`, `npm start` lo legge da lì e `npm run dist` lo mette nell'app.

In alternativa puoi usare le variabili `WAVEDROP_GOOGLE_CLIENT_ID` e `WAVEDROP_GOOGLE_CLIENT_SECRET`. Senza client, la sezione Account dice che l'accesso non è configurato e il resto funziona come sempre.

App Android (JDK 17+ e Android SDK; in `android/local.properties` il percorso dell'SDK):
```bash
cd android && ./gradlew testDebugUnitTest assembleRelease
```
App iPhone: vedi [`ios/README.md`](ios/README.md).


Al primo avvio Windows Defender Firewall chiede l'accesso alla rete: consentilo per le **reti private**, altrimenti né gli altri PC né il telefono ti raggiungono. WaveDrop usa la porta TCP **47480** (fissa, così il segnalibro sul telefono resta valido) e la porta UDP 47474 per la ricerca.

## Come funziona

AirDrop usa Bluetooth LE per farsi trovare, una rete Wi-Fi diretta tra dispositivi Apple (AWDL) e HTTPS con certificati legati all'ID Apple. I PC non supportano AWDL e iOS non permette ad altre app di usare AirDrop. WaveDrop ricostruisce lo stesso schema con strumenti disponibili ovunque:

- **Ricerca:**
  - annunci UDP multicast e broadcast sulla rete locale (`src/core/discovery.js`);
  - su Windows, anche un segnale **Bluetooth LE** con l'indirizzo di rete (`native/ble-helper.cs`, `src/core/ble.js`). Così i PC si trovano anche sulle reti che bloccano la ricerca normale, e quelli più vicini compaiono per primi.
- **Identità:** ogni dispositivo ha una coppia di chiavi X25519. Su Windows la chiave privata è protetta da DPAPI.
- **Primo contatto:** CPace, un PAKE su ristretto255, con il codice a 6 cifre. Per i telefoni il QR contiene un segreto monouso e la chiave pubblica del PC.
- **Account** (`src/core/account.js`, `src/core/google.js`, `src/core/account-trust.js`):
  - accesso OAuth per app installate: browser di sistema, ritorno su 127.0.0.1 e PKCE. Il token è protetto da DPAPI, come la chiave privata;
  - nella cartella dell'app su Drive ogni PC scrive solo il proprio `device-<id>.json`, con ogni valore datato. Ognuno legge quelli degli altri e tiene, chiave per chiave, il più recente: due PC che sincronizzano insieme non si annullano mai a vicenda;
  - `account-key.json` contiene una chiave Ed25519 dell'account, che firma la chiave pubblica di ogni PC. Il certificato viaggia negli annunci e nelle richieste. Chi conosce l'account di un tuo PC, perché l'ha ricevuto dentro una richiesta o una risposta cifrata, accetta gli altri con un certificato valido. Senza la chiave dell'account non si può fabbricare un certificato, e uno copiato non serve a niente: tutto è cifrato verso la chiave che il certificato nomina.
- **Trasferimenti** (`src/core/transfer.js`, `src/shared/protocol.js`):
  - richiesta cifrata (`/Ask`), legata alle chiavi dei due contatti;
  - risposta con una chiave effimera, che dà forward secrecy;
  - file a blocchi da 1 MiB cifrati con **ChaCha20-Poly1305** (`/Chunk`). Un blocco alterato interrompe il trasferimento;
  - **verifica di ogni file:** chi invia calcola lo SHA-256 di quello che legge e lo manda, firmato con la chiave della sessione, insieme all'ultimo blocco. Chi riceve calcola lo SHA-256 di quello che ha scritto su disco e controlla la dimensione finale; se non coincidono il file viene scartato. La risposta riporta lo SHA-256 di chi riceve, così anche chi invia sa che i dati coincidono. Nelle notifiche e nella Cronologia compare **verificato ✓**. Il controllo c'è anche nelle app Android e iPhone e nell'app web, in invio e in ricezione, anche da telefono a telefono. Quando il PC invia a un telefono, manda il proprio SHA-256 con l'ultimo blocco di ogni file (intestazioni `x-wd-sha256`, firmate); finito il download, il telefono rimanda i suoi (`/m/verified`), così anche il PC sa che i dati coincidono. Le versioni precedenti ignorano il controllo e funzionano come prima;
  - i file piccoli partono a gruppi di 8, quelli grandi uno alla volta;
  - **velocità:** fino a 4 blocchi dello stesso file viaggiano insieme (`window` nella risposta). Chi riceve li rimette in ordine e li scrive al loro posto, calcolando lo SHA-256 man mano. In Electron, dove ChaCha20 esiste solo in JavaScript, la cifratura gira su un gruppo di thread (`src/core/crypto-pool.js`). Tra due istanze sullo stesso PC: da 42 a oltre 100 MB/s;
  - **coda e ripresa:** ogni invio ha un identificativo di ripresa (`rid`). Le selezioni grandi viaggiano in parti (`group`/`part`/`parts`). Chi riceve annota, mentre scrive, dove è arrivato (`resume.json`) e in quali cartelle vanno le parti di una selezione (`groups.json`); chi invia tiene gli invii interrotti in `jobs.json`. Una richiesta con `resume` riceve l'elenco dei file già completi e da quale blocco riprendere quelli a metà. Chi riceve ricostruisce lo SHA-256 dalla parte già scritta.
- **Cartelle:**
  - fino a 100.000 file per invio; le versioni precedenti alla 1.1.1 ne ricevono al massimo 10.000;
  - collegamenti e giunzioni dentro una cartella non vengono seguiti (Windows ne tiene alcuni in Documenti, come «Immagini», che non si possono leggere). I file che non si possono aprire, perché in uso o senza permessi, vengono saltati durante l'invio e contati nella notifica invece di bloccare tutto (`skip=1`, firmato; chi riceve con una versione precedente alla 1.1.2 si ferma invece con il nome del file);
  - un file modificato mentre parte viene saltato allo stesso modo;
  - se l'altro dispositivo non accetta nemmeno la connessione entro 8 secondi (firewall, PC spento, rete diversa), WaveDrop lo dice subito invece di restare in attesa;
  - prima di accettare, chi riceve controlla di avere abbastanza spazio libero.
- **Solo contatti:** gli annunci contengono solo un numero casuale e un'etichetta per ciascun contatto. Chi non è un contatto non vede né nome né chiave e non può collegare due annunci tra loro.
- **Telefono** (`src/core/mobile.js`, `src/web/`): app web servita dal PC, che usa la stessa crittografia in JavaScript.
- **Da telefono a telefono** (`android/…/net/PeerServer.kt`, `ios/Sources/WaveDropKit/PeerCore.swift`):
  - ogni app nativa ha un piccolo server HTTP con le stesse richieste cifrate del PC (`/Ask`, `/Chunk`, `/Cancel`);
  - i telefoni si trovano con **Bonjour** (`_wavedrop._tcp`), che iOS permette alle app senza permessi speciali, a differenza dei pacchetti UDP che usa il PC;
  - l'abbinamento usa un QR con la chiave pubblica e un segreto monouso, al posto del codice a 6 cifre.

## E l'AirDrop vero di Apple?

AirDrop usa una rete Wi-Fi diretta tra dispositivi Apple (AWDL), un segnale Bluetooth LE e certificati firmati da Apple. Due progetti open source lo reimplementano:
- [OpenDrop](https://github.com/seemoo-lab/opendrop), in Python;
- [omdrop-owl](https://github.com/t4t5/omdrop-owl), basato su OWL.

Entrambi funzionano solo su **Linux** (o macOS), con una scheda Wi-Fi che supporta la modalità monitor e l'iniezione di pacchetti, e solo verso iPhone impostati su «Tutti per 10 minuti».
- **Quali schede:** omdrop-owl tiene un [elenco delle schede provate](https://github.com/t4t5/omdrop-owl). Molte, comprese le Intel più diffuse, funzionano in *modalità esclusiva*: il Wi-Fi si scollega mentre il PC è visibile ad AirDrop.
- **Windows e WSL:** non c'è accesso diretto alla scheda Wi-Fi, quindi non è possibile.
- **App Android o iOS:** nessuna app può usare AWDL. L'unica eccezione è Quick Share sui Pixel 10, che Google ha integrato nel sistema operativo.

WaveDrop quindi parla il proprio protocollo, uguale su PC, Android e iPhone. Su **Linux** può però fare da ponte verso l'AirDrop vero, appoggiandosi a omdrop-owl (sezione seguente).

## Ponte AirDrop (solo Linux)

Con il PC avviato in Linux, WaveDrop può scambiare file con iPhone, iPad e Mac attraverso l'AirDrop di Apple. Non lo fa da solo: comanda la riga di comando di [omdrop-owl](https://github.com/t4t5/omdrop-owl) (la radio AWDL, tramite OWL) e di [omdrop-plugin](https://github.com/netmojo-systems/omdrop-plugin) 0.16 o successivo (il comando `omdrop`, con il ricevitore e il mittente). Il codice è in `src/core/airdrop.js`.

Su **Windows** (e su macOS) la funzione non esiste: l'interruttore non compare e WaveDrop si comporta come prima.

### Come provarlo

Prima controlla che la scheda Wi-Fi del PC sia nell'elenco di omdrop-owl (`lspci -k` mostra il driver in uso, per esempio `iwlwifi` per le Intel). Poi:

1. **Avvia Linux.** Le prove di omdrop-owl sono su Arch/Omarchy, ma ci sono pacchetti anche per Debian/Ubuntu, Fedora e NixOS. Serve Python 3.11 o successivo; con Python 3.10 installa anche `python3-tomli`.
2. **Installa omdrop-owl** (la radio):
   ```bash
   yay -S omdrop-owl                     # Arch / Omarchy (AUR)
   ```
   Su Debian/Ubuntu, dai sorgenti di omdrop-owl: installa le dipendenze di compilazione elencate nel suo README, poi `tools/build-deb.sh` e `sudo apt install ./omdrop-owl_*.deb`. Su Fedora usa invece `tools/build-rpm.sh`. Il pacchetto mette `omdrop-discoverable`, `send-to-peer` e la tabella delle schede (`owl-profiles`) in `/usr/lib/omdrop`, insieme alla regola polkit che permette di accendere la radio senza password dalla sessione grafica.
3. **Installa omdrop-plugin** (il comando `omdrop`):
   ```bash
   omarchy plugin add https://github.com/netmojo-systems/omdrop-plugin.git   # Omarchy
   ```
   Su altre distribuzioni scarica il repository e lancia `omdrop-plugin/bin/omdrop setup`: installa `~/.local/bin/omdrop` e il servizio che riceve i file (`airdrop-receiver.service`). Il ricevitore vuole anche i pacchetti `python-libarchive-c` (o `python3-libarchive-c`) e `keyutils`.
4. **Controlla che sia tutto pronto:**
   ```bash
   omdrop doctor                 # elenca cosa manca
   omdrop firewall install       # solo se usi ufw: apre la porta 8771 su awdl0
   omdrop on 10m                 # prova a renderti visibile (il Wi-Fi si scollega)
   omdrop peers -n               # dispositivi Apple vicini, con il nome
   omdrop off                    # il Wi-Fi si ricollega
   ```
5. **Avvia WaveDrop su Linux** (`npm install && npm start` nella cartella del progetto) e vai in **Impostazioni › Generale › AirDrop**. La riga *Ponte AirDrop (solo Linux)* dice se omdrop-owl è disponibile e quale modalità usa la scheda. Accendila: il PC diventa visibile per 10 minuti.
6. **Sull'iPhone** apri Centro di Controllo › AirDrop e scegli **«Tutti per 10 minuti»**.
7. **Inviare:** apri l'overlay (`Ctrl + Alt + D`). I dispositivi Apple compaiono accanto agli altri con il **marchio AirDrop** blu e la scritta *AirDrop*. Clic o trascinamento come per gli altri dispositivi; il proprietario accetta sul suo schermo. Gli *appunti* partono come link se sono un indirizzo web, altrimenti come file `.txt`.
8. **Ricevere:** dal foglio di condivisione dell'iPhone scegli il nome del PC. I file arrivano nella cartella dei ricevuti di WaveDrop, con la solita notifica e una riga nella **Cronologia** (segnata *AirDrop*). Un link arriva come file `.url` e la notifica ha il pulsante *Apri link*.

Sotto i dispositivi, nell'overlay, la riga *AirDrop* mostra quanto resta della finestra di visibilità e permette di riaccenderla (**Rendi visibile per 10 minuti**) o di spegnerla prima. Mentre WaveDrop tiene aperta la finestra, la cartella di ricezione di omdrop (`omdrop dir`) punta a quella di WaveDrop; alla fine torna com'era.

### Limiti del ponte

- **Wi-Fi scollegato in modalità esclusiva.** Con le schede in modalità esclusiva (per esempio le Intel `iwlwifi`) il Wi-Fi si spegne finché il PC è visibile ad AirDrop: niente Internet e niente dispositivi WaveDrop in rete per quei minuti. Per questo WaveDrop non si rende mai visibile da solo all'avvio: solo quando accendi l'interruttore o premi *Rendi visibile*. Con le schede Intel AWDL gira solo sul canale 6, quindi è lento (circa 17 secondi per una foto da 2,4 MB secondo omdrop-owl).
- **I dispositivi Apple devono essere su «Tutti per 10 minuti».** Senza un'identità firmata da Apple, che omdrop non sa ottenere, il PC usa un certificato autofirmato e non può inviare a chi ha AirDrop su *Solo contatti*.
- **Si vedono solo i dispositivi che rispondono con il nome**, cioè quelli con AirDrop aperto. Gli iPhone ascoltano a intermittenza: se un invio non parte, apri un foglio di condivisione sull'iPhone e riprova.
- **Ricezione senza conferma.** Finché il PC è visibile, il ricevitore di omdrop accetta tutto quello che arriva (come AirDrop su *Tutti*): non c'è il pulsante *Rifiuta*, e le opzioni *Chiedi ogni volta dove salvare* e *Una sottocartella per ogni mittente* non valgono per AirDrop.
- **Niente cartelle**: comprimile prima in un `.zip`. Niente codice di abbinamento né contatti: la sicurezza è quella di AirDrop, non la cifratura di WaveDrop.
- **OpenDrop come alternativa.** Se `omdrop` non c'è ma c'è [OpenDrop](https://github.com/seemoo-lab/opendrop) (`pip3 install opendrop`), WaveDrop usa i suoi comandi `find`, `send` e `receive` (per forzarlo: `WAVEDROP_AIRDROP_BACKEND=opendrop npm start`). Però:
  - **OpenDrop non verifica i certificati Apple**: non controlla che il certificato TLS dell'altro dispositivo sia firmato da Apple né il suo record di validazione, quindi non sai davvero chi c'è dall'altra parte;
  - accetta automaticamente qualsiasi file;
  - non accende la radio: OWL va avviato a mano (come root) e l'interfaccia `awdl0` deve già esistere, senza la gestione della modalità esclusiva di omdrop-owl;
  - invia un file per richiesta, quindi più file chiedono più conferme.
- Su Windows, WSL, Android e iOS non è possibile in nessun modo: serve l'accesso diretto alla scheda Wi-Fi in modalità monitor.

I test (`npm test`) controllano come l'adattatore legge l'output di `omdrop` e di OpenDrop su esempi in `test/fixtures/airdrop`. Quegli esempi sono ricostruiti dai sorgenti dei due progetti, non registrati su un PC vero: alla prima prova su Linux conviene sostituirli con output reali (vedi `test/fixtures/airdrop/README.md`).

## Limiti

- Su Windows non è compatibile con l'AirDrop di Apple (vedi sopra; su Linux c'è il ponte): iPhone e Android usano le app WaveDrop o l'app web.
- Telefono e PC devono essere sulla stessa rete. L'app web è servita in HTTP sulla rete locale: i file sono cifrati, ma chi controlla la rete potrebbe alterare la pagina scaricata dal telefono. Usala su reti di cui ti fidi; un'app nativa eliminerebbe questo limite.
- iPhone e Android ricevono solo mentre la pagina di WaveDrop è aperta: iOS sospende le pagine in background.
- Tra telefoni serve la stessa rete Wi-Fi, e le reti che isolano i dispositivi (Wi-Fi ospiti di alcuni router) bloccano sia Bonjour sia i trasferimenti. I telefoni non si vedono con i PC tramite Bonjour: con il PC si usa sempre il QR di **Collega telefono**.
- Il Bluetooth serve a *trovare* i dispositivi; i file viaggiano sempre in rete. È disponibile solo su Windows.

## Ringraziamenti

WaveDrop non esisterebbe senza chi ha studiato AirDrop e ha condiviso il proprio lavoro:

- [OpenDrop](https://github.com/seemoo-lab/opendrop) e [OWL](https://github.com/seemoo-lab/owl) del Secure Mobile Networking Lab (SEEMOO) della TU Darmstadt, che hanno ricostruito AirDrop e AWDL;
- [omdrop-owl](https://github.com/t4t5/omdrop-owl) di t4t5 e [omdrop-plugin](https://github.com/netmojo-systems/omdrop-plugin) di netmojo-systems, usati dal ponte AirDrop su Linux;
- [xtool](https://github.com/xtool-org/xtool), che permette di compilare l'app iPhone senza un Mac;
- le librerie open source delle tre app: Electron, noble (Paul Miller), node-qrcode, jsQR, OkHttp, Bouncy Castle, ZXing Android Embedded, Jetpack Compose, swift-crypto.

L'elenco completo, con le licenze, è in [CREDITS.md](CREDITS.md). Nessuno di questi progetti è incluso nel repository: WaveDrop usa le librerie come dipendenze e avvia OpenDrop/omdrop come programmi esterni.

## Licenza

[MIT](LICENSE) © 2026 Matteo Davanzo.

AirDrop, iPhone e Apple sono marchi di Apple Inc. WaveDrop è un progetto indipendente, non affiliato né approvato da Apple.
