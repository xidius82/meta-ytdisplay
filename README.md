# YTDisplay — YouTube per Meta Ray-Ban Display

Web App standalone dedicata a **YouTube (esperienza pubblica)** per **Meta Ray-Ban Display** (600×600, display ottico additivo `#000000`, Neural Band).

## Funzionalità incluse
- **Home / Tendenze (`Home`)**: video popolari in Italia divisi per categoria (*Tendenze, Musica, Gaming, Tech, News, Sport*).
- **Ricerca (`Cerca`)**: ricerca testo e **vocale** (`🎤`), filtri per tipo (*Video, Canali, Playlist*), ordinamento (*Rilevanza, Più recenti, Visualizzazioni, Valutazione*), durata (*Tutte, Brevi, Medi, Lunghi*) e paginazione (*Carica altri*).
- **Player (`Player`)**: riproduzione tramite **YouTube IFrame Player API** con controlli rapidi per Neural Band (*−10s, Play/Pausa, +10s, velocità 0.75×–2×, Salva*), più schede **Correlati**, **Commenti** (in lettura) e **Info**.
- **Libreria locale (`Libreria`)**: *Salvati* (Guarda più tardi), *Cronologia* e *Canali* visitati, salvati in `localStorage` senza bisogno di login Google.
- **Chiave API (`Key`)**: la **YouTube Data API v3 key** resta salvata solo in locale (`localStorage`). Nessuna chiave è presente nel repository.
- **Neural Band & Sicurezza**: tema `#000000` ad alto contrasto, `:focus-visible` giallo (`4px`) e conferma uscita anti-pinch accidentale.

## Configurazione Google Cloud (API Key)
1. Apri Google Cloud Console e crea o seleziona un progetto.
2. Abilita solo **YouTube Data API v3** (quota gratuita: 10.000 unità/giorno).
3. Crea una **API key** e impostane le restrizioni:
   - **Application restrictions → Websites:** `https://<utente>.github.io/*`
   - **API restrictions:** solo `YouTube Data API v3`.
4. Apri YTDisplay, vai su **Key**, incolla la chiave e premi **Salva e attiva**.

## Pubblicazione HTTPS
Pubblica questo repository su **GitHub Pages** (`https://<utente>.github.io/<repo>/`).
- **Meta AI**: `Impostazioni dispositivo > Apps > Manage > Add a shortcut`.
- **Android (Chrome)**: apri l'URL → **Installa app**.

## Limite noto
Senza login Google OAuth 2.0 non sono disponibili azioni sull'account personale (like reali, iscrizioni sincronizzate, commenti in scrittura, cronologia del tuo account).
