# Privacy di WaveDrop

WaveDrop manda file tra dispositivi vicini. Non ha server: i file e i messaggi vanno direttamente da un dispositivo all'altro, cifrati end-to-end, e nessuno (nemmeno l'autore di WaveDrop) può leggerli.

## Cosa resta sul tuo dispositivo

Nome, foto, impostazioni, contatti abbinati, cronologia dei trasferimenti e chiavi di cifratura stanno nella cartella delle impostazioni di WaveDrop sul tuo dispositivo. La chiave privata e l'accesso a Google sono protetti dal sistema (DPAPI su Windows).

## Cosa vede chi è vicino

Con la visibilità «Tutti», i dispositivi WaveDrop sulla stessa rete vedono il nome, la foto, il colore e la chiave pubblica che hai scelto. Con «Solo contatti» li vedono solo i dispositivi abbinati; con «Nessuno» nessuno.

## Accesso con Google (facoltativo)

Se in Impostazioni → Account accedi con Google, WaveDrop:

- usa nome ed email dell'account solo per mostrarteli nell'app;
- salva nella **cartella nascosta per le app** del tuo Google Drive (`appDataFolder`) quello che serve ad avere lo stesso profilo su tutti i tuoi PC: nome, foto, colore, impostazioni, contatti abbinati (nome e chiave pubblica di ciascuno), l'elenco dei tuoi PC e una chiave che li certifica come tuoi.

WaveDrop chiede a Google solo questo permesso: non può vedere né modificare gli altri file del tuo Drive. I file che invii con WaveDrop non passano mai da Google. I dati non vengono mandati altrove, né venduti o condivisi con terzi.

L'uso dei dati ricevuti dalle API di Google rispetta le [Norme relative ai dati utente dei servizi API di Google](https://developers.google.com/terms/api-services-user-data-policy), compresi i requisiti di uso limitato.

## Cancellare i dati

- **Esci** in Impostazioni → Account toglie quel PC dall'account e cancella da Drive il suo file.
- Per cancellare tutto: in [drive.google.com](https://drive.google.com) → Impostazioni → Gestisci app → WaveDrop → *Elimina dati app nascosti*. Puoi anche togliere a WaveDrop l'accesso al tuo account Google da [myaccount.google.com/permissions](https://myaccount.google.com/permissions).
- Disinstallando WaveDrop e cancellando la sua cartella delle impostazioni sparisce anche tutto quello che è sul dispositivo.

## Contatti

Per domande: [github.com/M4Tronick/WaveDrop/issues](https://github.com/M4Tronick/WaveDrop/issues).
