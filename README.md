# Antipode Studio

Atelier de composition et de sound design local pour macOS, conçu autour du moteur DSP [Antipode Audio](https://github.com/mchl-schrdng/antipode-audio). L’agent MCP et le musicien travaillent sur le même arrangement local, avec lecture temps réel Web Audio, effets automatisables et export WAV stéréo PCM 16 bits à 48 kHz.

## Lancer le studio

Ouvre **Lancer Antipode Studio.command** (ou exécute en terminal) :

```sh
cd antipode-studio
.venv/bin/python -B studio.py --port 4318 --open
```

Pour installer les dépendances dans un nouvel environnement Python 3.11+ :

```sh
python3 -m venv .venv
.venv/bin/pip install git+https://github.com/mchl-schrdng/antipode-audio.git
```

L’interface s’ouvre sur `http://127.0.0.1:4318`. Les projets sont sauvegardés dans `~/.antipode/studio/projects` et les sons dans `~/.antipode/audio` (personnalisables via `ANTIPODE_STUDIO_PROJECTS` et `ANTIPODE_WORKSPACE`).

## Composer & organiser l’arrangement

- **Jusqu’à 24 pistes et 256 mesures** en 4/4 (fin possible sur n’importe quel temps).
- **Réorganisation des pistes** : glisse la poignée (`⋮⋮`) d’une piste dans la frise, clique `↑` / `↓` dans l’inspecteur ou utilise `Alt+↑` / `Alt+↓`. L’ordre est sauvegardé et pris en charge par Annuler / Rétablir.
- **Vues d’affichage pour sessions denses** : sélecteur de hauteur **`S / M / L`** (Compacte, Standard, Détaillée) + bouton **`Courbes`** pour replier ou afficher les pistes d’automation dans la frise.
- **Contrôles rapides par piste** : boutons **`V`** (Courbe Volume sur la timeline), **`M`** (Muet) et **`S`** (Solo sans altérer les réglages de mute) directement dans l’en-tête de chaque piste, plus raccourcis clavier `M` et `S`.
- **Clips** : clic sur une case vide pour placer, glisser pour déplacer, `Option` + glisser pour copier, `Répéter`, `Retour arrière` pour retirer, **Dupliquer la piste**.

## Jouer et sculpter tous les paramètres Antipode

L’onglet **Antipode DSP** et l’inspecteur exposent l’ensemble des capacités de `antipode-audio` :

- **Recettes multicouches (`render_recipe`)** :
  - Paramètres globaux : `duration` (avec synchronisation rapide `1m / 2m / 4m` au BPM), `peak_db`, `seed` (+ tirage aléatoire).
  - Frise visuelle des **1 à 16 couches** (ajout, duplication, suppression) avec tous les réglages par couche : timbre (`preset` + description) ou matériau modal (`material`, `gesture`, `damping` si actif dans le moteur), `note` / `frequency`, glissando `note_end` / `frequency_end`, `start`, `duration`, `fade_in`, `fade_out`, `level_db`, mouvement stéréo `pan` → `pan_end`, filtres `highpass_hz` / `lowpass_hz`, `seed`.
  - **Effets maître de recette** (`recipe.effects`) : coupe-bas, coupe-haut, saturation (`drive`), délai stéréo synchronisable au BPM (`delay_mix`, `delay_seconds`, `delay_feedback`) et réverbération (`reverb_mix`, `reverb_seconds`).
  - Mode **`Auto-écoute`**, bouton **`Sauver WAV`** (exporte WAV + recette `.json` dans `~/.antipode/audio`), et éditeur **JSON** complet.
- **Clavier de jeu intégré** : joue directement une synthèse sur plusieurs octaves (avec mode **Assigner** pour appliquer la note à la couche active) ou joue n’importe quel WAV en pitch chromatique.
- **Traitement WAV (`process_audio`) & Analyse (`analyze_audio`)** : mesures crête, RMS, centre spectral (`Sombre / Chaud / Brillant`), balance stéréo et détection de clipping en direct, plus labo DSP non destructif (**Paulstretch** 1–32× avec fenêtre FFT et graine, `highpass_hz`, `lowpass_hz`, **pente spectrale** `spectral_tilt_db`, `gain_db`, `fade_in`, `fade_out`, **courbes de fondu** `linear` / `cosine` / `exponential` pour attaques lentes, `normalize_db`, `reverse`) avec **Aperçu**, **Appliquer** ou **+ Piste**.
- **Créateur de sons (`✦ Nouveau son`)** : modèles prêts à sculpter et synthèse rapide par timbre Antipode.
- **Sculpture rapide (`Antipode DSP`)** : transposition `±1 / ±12 st`, inversion stéréo, assombrissement, mutation organique sur recettes, et préréglages rapides (`Sub propre`, `Velours sombre`, `Air & Clarté`, `Inverser + Fondu`, `Paulstretch ×4`, `Halo ×8`, `Attaque lente`) sur WAV.

## Effets temps réel & automation

L’onglet **Effets** propose une **courbe Volume post-fader** sur la timeline (fondus d’entrée/sortie, respirations et dynamique sans éditer les WAV, avec préréglages `Fondu entrée`, `Fondu sortie`, `Respiration`) ainsi que 10 processeurs Web Audio temps réel par piste (**Pitch**, **Délai**, **Espace**, **Phaser stéréo**, **Filtre résonant**, **Gel granulaire**, **Nuage**, **Résonateur**, **Flanger**, **Écho dub**), chacun avec sa courbe d’automation et l’enregistrement gestuel (**Écrire en lecture**). Double-clique sur un potard ou un curseur pour le réinitialiser ; maintiens `Maj` pour un réglage fin.

## Compagnon MCP (`studio_mcp.py`)

```sh
codex mcp add antipode-studio -- "$PWD/Lancer Antipode Studio.command" --mcp
```

## Tests

```sh
.venv/bin/python -m unittest discover -s . -p "test_*.py" -v
node --test test_*.mjs
```

[Moteur et plugin `antipode-audio`](https://github.com/mchl-schrdng/antipode-audio)
