# Aunis Atlantique Basket — site web du club

Site Node.js + TypeScript (Express 5, templates EJS, données en fichiers JSON),
**publié gratuitement en site statique sur GitHub Pages**, mis à jour automatiquement toutes les 3 h.

## Travailler sur le site (sur votre ordinateur)

```bash
npm install
npm run dev              # aperçu avec rechargement auto → http://localhost:3000
npm run build:static     # génère le site statique dans site/
npm run preview:static   # prévisualise site/ comme en ligne → http://localhost:4000
```

## Mise en ligne (automatique)

Le robot `.github/workflows/publier.yml` (GitHub Actions, gratuit) tourne **toutes les 3 heures** et
**à chaque modification envoyée sur GitHub** : synchronisation FFBB → enregistrement des données →
génération du site statique → publication sur GitHub Pages.

- Pour modifier le site : changer les fichiers (`data/`, `src/config.ts`, photos…), puis les envoyer sur GitHub
  (`git add`, `git commit`, `git push`) : le site en ligne est à jour quelques minutes après.
- Pour forcer une mise à jour : onglet **Actions** du dépôt → « Publier le site » → **Run workflow**.
- En cas d'échec de la FFBB, le site est publié quand même avec les données précédentes (avertissement dans Actions).
- **Site en construction** (`enConstruction` dans `src/config.ts`) : l'adresse du club affiche une page d'attente
  (`views/pages/construction.ejs`) et le vrai site reste consultable, non référencé par les moteurs de recherche,
  sur `https://aunisatlantiquebasket.com/apercu/`. Site ouvert au public depuis le 7 novembre 2026 (`enConstruction: false`) ;
  les anciens liens `/apercu/…` sont redirigés vers la même page.

Le site étant statique, les filtres du calendrier et des équipes s'appliquent dans la page (`public/js/filters.js`)
et la page Contact propose un e-mail prérempli (pas de formulaire, pas de téléphone).

## Application installable et icônes du mois

Le site s'installe comme une application sur mobile et tablette (`public/manifest.webmanifest`, `public/sw.js`,
icônes dans `public/img/app/`). Icônes saisonnières : un logo `assets/icones-app/{mois}.webp` (« octobre » en rose,
« novembre » avec la moustache…), puis `npm run app-icons` crée `public/img/app/{mois}/` (extérieur du rond
transparent ; fond blanc pour les icônes Apple et « maskable »). Pendant ce mois, le site publié utilise ces icônes ;
le reste de l'année, l'icône habituelle.

## Synchronisation avec la FFBB

Les équipes engagées, le calendrier, les scores et les classements FFBB sont récupérés
automatiquement via l'API [ffbb-api.desimone.fr](https://ffbb-api.desimone.fr/), un service indépendant
(non officiel) qui relaie les données de la FFBB. La FFBB ne propose pas d'API publique, et son site
[competitions.ffbb.com](https://competitions.ffbb.com/ligues/naq/comites/0017/clubs/naq0017020)
bloque les robots depuis fin septembre 2026 : il reste la référence pour les liens du site.

Depuis le 22 décembre 2026, ce service est **privé** : il faut une clé, à demander à son auteur
(voir [son projet](https://github.com/nickdesi/ffbb-data-client)). Une fois la clé obtenue, dans le dépôt GitHub :
**Settings → Secrets and variables → Actions → New repository secret**, nom `FFBB_API_KEY`, valeur : la clé.
Ne jamais l'écrire dans un fichier du dépôt. Sans clé, la synchro s'arrête et le site garde les données précédentes.

- **En ligne** : par le robot de publication, toutes les 3 h.
- **Sur votre ordinateur** : `npm run sync-ffbb`, ou automatiquement pendant `npm run dev`
  (`FFBB_SYNC=off` la désactive, `FFBB_SYNC_HOURS=6` change la fréquence).
- État de la dernière synchro (date, erreur éventuelle) : `data/ffbb-sync.json`.

Ce que la synchro modifie, et ce qu'elle ne touche jamais :

| Fichier | Géré par la synchro | Jamais modifié |
|---|---|---|
| `data/matches.json` | les matchs `"source": "ffbb"` (recréés à chaque synchro) | les autres matchs (amicaux, tournois…) |
| `data/teams.json` | `championship`, `ffbbId`, `ffbbKey`, `ffbbUrl`, `ranking`, `standings`, `active` ; ajout des nouvelles équipes engagées | `name`, `slug`, `coach`, `trainings`, `players`, équipes hors FFBB (loisirs) |

En cas d'erreur (FFBB indisponible, pages modifiées), **rien n'est écrit** : le site garde les données précédentes.

**Vie des équipes d'une saison à l'autre :**
- **Nouvelle équipe engagée** : créée automatiquement (nom déduit de la catégorie, ex. « U17 Masculins »), avec sa page. Il reste à compléter coach, horaires et effectif.
- **Nouvelle saison / nouvelle phase** : la FFBB change l'identifiant des équipes. La synchro retrouve chaque équipe par sa clé
  `ffbbKey` (catégorie-sexe-numéro, ex. `SE-M-1`) : nom, coach, horaires et effectif sont conservés.
- **Équipe engagée en championnat et en coupe** : une seule équipe sur le site, avec tous ses matchs.
- **Équipe plus engagée** : marquée `"active": false` et masquée du site (pas supprimée) ; elle réapparaît si elle est réengagée.
  Pour la supprimer définitivement, retirer son entrée de `data/teams.json`.

**Noms en majuscules** : la FFBB écrit les noms de clubs et de salles en majuscules sans accents.
Ils sont mis en forme automatiquement ; pour corriger un nom, ajoutez-le dans `data/ffbb-noms.json`
(`"NOM FFBB": "Nom affiché"`), y compris pour les villes des salles (`"GEMOZAC": "Gémozac"`). La correction s'applique à la synchro suivante.

## Structure

```
src/
  server.ts            routes Express
  config.ts            infos du club, page FFBB du club, réglages de synchro
  data/types.ts        types Team, Match, Article…
  data/repository.ts   lecture/écriture des fichiers JSON
  ffbb/api.ts          lecture des données FFBB (API ffbb-api.desimone.fr)
  ffbb/client.ts       lecture des pages FFBB (bloquée par la FFBB) et types communs
  ffbb/sync.ts         fusion des données FFBB dans data/
  ffbb/scheduler.ts    synchro automatique
  ffbb/logos.ts        copie locale des logos de clubs, fond blanc rendu transparent
  scripts/sync-ffbb.ts commande npm run sync-ffbb
  scripts/build-static.ts   génération du site statique (site/)
  scripts/preview-static.ts prévisualisation du site statique
.github/workflows/publier.yml  robot de publication (GitHub Actions)
data/
  teams.json           équipes, entraînements, effectifs
  matches.json         calendrier et résultats
  articles.json        actualités
  ffbb-noms.json       corrections des noms FFBB
  ffbb-sync.json       état de la dernière synchro (créé automatiquement)
views/                 pages et partials EJS
public/                CSS, scripts, logos (img/clubs : adversaires, générés par la synchro ; img/trombi : photos)
```

## Mettre à jour le contenu

- **Infos du club** : `src/config.ts` (dont `sportEasyUrl`, le lien « Espace membres » de l'en-tête et du pied de page ; vide = lien masqué)
- **Coach, entraînements, effectif** : `data/teams.json`
- **Match amical / hors championnat** : ajouter une entrée dans `data/matches.json` avec `"source": "manual"` ;
  après le match, ajouter `"score": { "us": 80, "them": 72 }`
- **Actualités** : les publications de la page Facebook du club sont importées automatiquement
  (`src/facebook/sync.ts` → `data/facebook.json`, photos dans `public/img/facebook/` ; pour un album, toutes
  les photos sont reprises et affichées en carrousel en haut de la page de l'actualité). Une actualité
  propre au site peut aussi être ajoutée dans `data/articles.json` (le `slug` sert d'URL).
  Sont écartés automatiquement : les posts sans texte (photo seule), les résultats bruts (texte de moins de 200 caractères avec un score), les posts calendrier (au moins deux « 🆚 » ou « 📅 »), déjà sur le site,
  et les doublons (même titre, même photo repérée par son empreinte visuelle, ou texte repris à 60 %
  ou plus : seule la publication la plus récente est gardée). Pour retirer un post
  précis, ajouter son identifiant (le nombre après `facebook-` dans l'adresse de l'actualité) dans
  `data/facebook-exclus.json`.
  Jeton d'accès Facebook (une fois) : developers.facebook.com → créer une app « Entreprise » ; dans
  l'Explorateur de l'API Graph, jeton utilisateur avec `pages_show_list`, `pages_read_engagement`,
  `pages_read_user_content` ; le prolonger dans le Débogueur de jetons ; `me/accounts` → `access_token`
  de la page (« Expire : Jamais ») ; l'enregistrer dans GitHub → Settings → Secrets → Actions sous `FB_PAGE_TOKEN`.
- **Événements** : ceux de la page Facebook du club sont importés automatiquement avec le même jeton
  (`src/facebook/events.ts` → `data/facebook-evenements.json`, couvertures dans `public/img/evenements/`,
  recadrées en bandeau). Les lignes contenant un numéro de téléphone et les lignes de hashtags sont retirées.
  Un événement absent de Facebook peut être ajouté à la main dans `data/evenements.json` :
  ```json
  { "slug": "loto-2026", "title": "Loto du club", "kind": "Vie du club", "date": "2026-11-21",
    "endDate": "2026-11-22", "time": "19h00", "place": "Salle des fêtes, Saint-Jean-de-Liversay",
    "summary": "Phrase courte pour la liste.", "description": ["Paragraphe 1", "Paragraphe 2"] }
  ```
  `endDate`, `time`, `place`, `kind` et `description` sont facultatifs. L'événement passe tout seul dans
  « Déjà passés » le lendemain de son dernier jour ; les 3 prochains s'affichent sur l'accueil.
- **Aider aux matchs** (`/aider-aux-matchs`) : les inscriptions (responsable de salle, arbitres,
  marqueur, chronométreur réservés aux licenciés ; buvette ouverte à tous) sont écrites dans le planning
  des matchs à domicile, une feuille Google du club, par le script `apps-script/benevoles.gs`. Ce script ajoute
  aussi au planning, toutes les heures, les matchs à domicile publiés par le site (`/aider-aux-matchs/matchs.json`).
  Mise en place (une fois) : fichier au format Google Sheets (pas .xlsx) → Extensions → Apps Script → coller
  le script → exécuter `installer` (autoriser) → Déployer → Nouveau déploiement → Application Web, exécuter
  en tant que « Moi », accès « Tout le monde » → copier l'adresse `…/exec` dans `benevoles.apiUrl`
  (`src/config.ts`). Après une modification du script : Déployer → Gérer les déploiements → modifier →
  Nouvelle version (l'adresse ne change pas). Aperçu local sans feuille : `BENEVOLES_API=demo npm run build:static`.
- **Trombinoscope** (`/trombinoscope`) :
  - les **coachs** sont repris automatiquement du champ `coach` de chaque équipe (`data/teams.json`, plusieurs noms séparés par des virgules) ;
  - le **bureau**, le **comité directeur** et les **bénévoles** se complètent dans `data/trombinoscope.json`
    (listes `bureau`, `comite`, `benevoles`, entrées `{ "name": "…", "role": "Trésorière" }`) ;
  - les **photos** se déposent dans `public/img/trombi/`, nommées d'après la personne en minuscules sans accents
    (`audrey.jpg`, `anaelle-viaud.jpg`…, formats jpg, png ou webp). Sans photo, un avatar aux initiales s'affiche.
    Ne publier une photo qu'avec l'accord de la personne.

En aperçu local (`npm run dev`), les fichiers JSON sont relus à chaque requête : pas besoin de redémarrer.
