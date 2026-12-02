# Consignes pour Claude — site Aunis Atlantique Basket

Site du club (aunisatlantiquebasket.com) : Node.js + TypeScript, Express et EJS, données en JSON dans `data/`,
généré en site statique (`npm run build:static`) et publié sur GitHub Pages par `.github/workflows/publier.yml`.
Le fonctionnement détaillé est dans le README. Ce dépôt est public : ce fichier aussi.

## Publication : jamais sans accord

- **Chaque push sur `main` met le site en ligne.** Ne jamais pousser, ni lancer le robot (« Run workflow »,
  commit vide…), sans un accord explicite de l'utilisateur pour cette modification (« oui publie », « publie »).
  Un accord vaut pour la modification présentée, pas pour les suivantes.
- Déroulé : faire la modification → la vérifier sur l'aperçu (`npm run dev`) → la montrer (capture ou description
  précise, ordinateur et téléphone) → attendre l'accord → commiter et pousser.
- Avant de pousser : `git pull --rebase`. Le robot commite lui-même les données FFBB et Facebook
  (`data/matches.json`, `data/teams.json`, `data/ffbb-sync.json`, `data/facebook*.json`) : ne pas commiter les
  versions de ces fichiers modifiées par une synchronisation locale, sauf correction voulue des données.
- Messages de commit en français, qui décrivent le changement visible sur le site.

## Données personnelles

- **Ne jamais publier de numéro de téléphone** (dans un texte, une affiche, une image). Les affiches d'événements
  Facebook qui en portent un sont recadrées.
- **Jamais de nom complet d'un licencié** sur le site (beaucoup sont mineurs) : au plus « Prénom N. · catégorie ».
  Les noms complets restent dans la feuille Google du club.
- Ne jamais mettre dans le dépôt de fichier contenant des données de licenciés (exports, listes d'e-mails…).
- Ne jamais saisir d'identifiants, mots de passe ou jetons : `FB_PAGE_TOKEN` n'existe que comme secret GitHub.

## Règles fonctionnelles

- **FFBB** : la synchronisation prime sur les équipes saisies à la main ; une équipe reprise garde ce que la FFBB
  ne fournit pas (coachs, horaires, effectif). La source (relais non officiel de la FFBB) renvoie parfois des
  données incomplètes : un match déjà connu n'est jamais effacé parce qu'il manque dans une lecture.
- **Aider aux matchs** (`/aider-aux-matchs`) : branchée sur la feuille Google du planning via le script
  `apps-script/benevoles.gs`. Après toute modification de ce script, l'utilisateur doit le recoller dans la feuille
  puis faire Déployer → Gérer les déploiements → Nouvelle version.
- **Boutique** (`/boutique`, `data/boutique.json`) : vitrine des articles de la boutique en ligne du club, qui ne
  peut pas être intégrée dans une page. Ne pas citer le nom du prestataire sur le site.
- **Repas de Noël** : la fiche `/evenements/repas-de-noel-2026` (avec inscription) reste accessible par son lien
  seul (`unlisted`), car réservée aux licenciés ; l'annonce publique est `/evenements/repas-de-noel`.
- Pages ou événements « cachés » : `unlisted: true` (lien seul, hors menu, accueil et plan du site, noindex).

## Style

- Textes en français, ton chaleureux et simple, sans jargon technique.
- Vérifier chaque changement visuel aussi sur téléphone (largeur 375 px), sans débordement horizontal.
