# Earth Engine — carte Δ forêt (monorepo)

Application carte **Mapbox GL** + **Google Earth Engine** (OAuth Python). Ce dépôt fournit :

- une **API Django** (Ninja) sous `/api/` ;
- la couche métier partagée **`py_map/`** (EE, légendes, tuiles, frise) ;
- le front **Vite** dans `mapbox-vite/` ;
- un déploiement **Docker Compose** (Nginx + Django + PostgreSQL + Redis).

## Architecture

```mermaid
flowchart LR
  Browser[Navigateur]
  Nginx[Nginx]
  Django[Django_Ninja]
  PG[(PostgreSQL)]
  Redis[(Redis)]
  EE[Earth_Engine_OAuth]
  Browser --> Nginx
  Nginx -->|"/api_|/admin_|/static_"| Django
  Nginx -->|fichiers statiques| ViteDist[dist_Vite]
  Django --> PG
  Django --> Redis
  Django --> EE
```

- **Cache global** (bénéfice pour tous les utilisateurs) : réponses JSON d’API mises en cache (Redis + clés déterministes) ; proxy tuiles `/api/map/tiles/ee-fetch` avec cache mémoire + option **volume disque** (`EE_TILE_CACHE_DIR`). Les miniatures JSON `/api/map/tiles/delta/thumb` sont aussi mises en cache (TTL `MAP_THUMB_JSON_CACHE_TTL_SEC`).
- **Persistance par compte** : modèle `UserMapState` — `GET/PATCH /api/me/map-state` (session Django + CSRF). Le panneau *Compte* sur la carte permet enregistrer / restaurer la vue. **L’application carte et les routes `/api/map/*`, `/api/session`** exigent une session ouverte (sauf `/api/health*`) ; la page `login.html` sert à la connexion et à l’inscription.

## Prérequis

- Python ≥ 3.12 (venv recommandé), Node ≥ 20.
- Projet GCP avec **Earth Engine** activé et variable `EE_PROJECT_ID`.
- Credentials OAuth EE (fichier sous `~/.config/earthengine/credentials`), ou montage équivalent dans Docker.

## Développement local

### API Django + Vite (recommandé)

À la racine du dépôt :

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt -r requirements-django.txt
cd backend && ../.venv/bin/python manage.py migrate
```

Création / mise à jour d’un **superutilisateur** (identifiant de connexion = e-mail par défaut) :

```bash
cd backend && ../.venv/bin/python manage.py ensure_superuser \
  --email cdechassey@gmail.com \
  --password 'choisissez_un_mot_de_passe'
```

Sous Docker : `docker compose exec django python manage.py ensure_superuser --email … --password …`. Mot de passe optionnel via `BOOTSTRAP_SUPERUSER_PASSWORD` (voir `env.template`).

Page de **connexion** dédiée : `/login.html` ou `/login` (prod Nginx) ; `?next=/` fixe la redirection après connexion réussie.

Terminal 1 — Django (port **8010**, rechargement auto des `.py`) :

```bash
npm run map:django
# ou : cd backend && ../.venv/bin/python manage.py runserver 0.0.0.0:8010
```

Terminal 2 — Vite (**HMR** Mapbox/CSS/JS, `vite --host`). Dans `mapbox-vite/.env.local` :

```env
VITE_DJANGO_API_URL=http://127.0.0.1:8010
VITE_MAPBOX_TOKEN=sk.…
```

Puis :

```bash
npm install --prefix mapbox-vite
npm run dev --prefix mapbox-vite
```

Sur **Docker Desktop** (Mac/Windows), si les changements de fichiers ne déclenchent pas le HMR, définir dans `mapbox-vite/.env.local` : `VITE_WATCH_POLLING=1` (ou `CHOKIDAR_USEPOLLING=true`). Derrière un tunnel / nom d’hôte différent pour le WebSocket : `VITE_HMR_HOST` et optionnellement `VITE_HMR_CLIENT_PORT`.

Scripts racine `package.json` : `npm run map:django`, `npm run dev:django` (Django + Vite en parallèle).

### Rechargement côté serveurs (hors Vite)

- **FastAPI OAuth** (`npm run map:oauth`) : `uvicorn … --reload`.
- **Express** (`npm run web`) : `node --watch`.
- **Scripts EE** (`npm run ee:dev`) : `node --watch`.

### Docker avec HMR (Vite + Django live)

Le service **`vite`** (profil Compose **`dev`**, port **8080**) est défini dans [docker-compose.yml](docker-compose.yml). Le fichier [docker.hmr.env](docker.hmr.env) active **`COMPOSE_PROFILES=dev`**, **`DJANGO_USE_RUNSERVER=1`** et **`DJANGO_DEBUG=1`** (aucun second fichier compose). Ne pas activer en parallèle le profil **`prod`** (nginx) : même port hôte **8080**.

```bash
npm run dev:docker
# équivalent : docker compose --env-file docker.hmr.env up --build
```

Ouvrir **http://localhost:8080** (HMR actif). Le profil **`prod`** (nginx + bundle statique) utilise le même port hôte : ne pas lancer les deux profils en même temps.

Pour la prod statique (sans HMR), le fichier [.env.docker.example](.env.docker.example) fixe **`COMPOSE_PROFILES=prod`** puis **`docker compose up`** (ou **`npm run docker:up`**) — voir ci-dessous.

### Mode legacy (FastAPI + Express)

Sans `VITE_DJANGO_API_URL`, le proxy Vite envoie `/api/map` et `/api/session` vers FastAPI (`npm run map:oauth`, port 3050) et le reste des `/api/*` vers Express (port 3040). Voir `npm run dev` à la racine.

## Docker Compose

**Credentials OAuth EE** : dans le conteneur, le SDK attend le fichier **`/root/.config/earthengine/credentials`** (refresh token). L’erreur *Please authorize … / earthengine authenticate* signifie que ce fichier est **absent** ou que le montage volume est vide.

- **Option A (recommandée)** : dans `.env`, chemin **absolu** vers ton dossier local déjà rempli par `npm run ee:oauth` :
  `EE_OAUTH_CREDENTIALS_DIR=/Users/tonnom/.config/earthengine`
- **Option B** : copie dans le dépôt puis défaut compose :
  `mkdir -p .docker-ee-credentials && cp ~/.config/earthengine/credentials .docker-ee-credentials/`
- Vérifier : `test -f "${EE_OAUTH_CREDENTIALS_DIR:-.docker-ee-credentials}/credentials"` (depuis la racine du dépôt, adapter le chemin si tu utilises l’option A).

Exemple (HTTP sur le port **8080** par défaut) :

```bash
cp .env.docker.example .env
# Éditer .env : EE_PROJECT_ID, secrets, etc.
npm run docker:ee-sync   # copie ~/.config/earthengine/credentials → .docker-ee-credentials/
docker compose up --build   # nécessite COMPOSE_PROFILES=prod dans .env (défaut .env.docker.example)
```

(`npm run docker:up` enchaîne sync + **`COMPOSE_PROFILES=prod docker compose up --build`**.)

**Front sur le port 8080** : en **prod** (profil **`prod`**, nginx), le bundle **Vite compilé** dans l’image (`Dockerfile.nginx`). **Pas de HMR** : toute modification de `mapbox-vite/` exige une **reconstruction** (`docker compose build nginx` puis `docker compose up`). Pour le **HMR**, **`npm run dev:docker`** : Vite sur **http://localhost:8080** (profil **`dev`**) ; polling : `VITE_WATCH_POLLING` / `CHOKIDAR_USEPOLLING`.

Services : `db` (PostgreSQL), `redis`, `django`, puis selon le profil : **`nginx`** (**`prod`**, bundle statique) ou **`vite`** (**`dev`**, HMR). Variable `EE_TILE_CACHE_DIR=/var/cache/ee-tiles` avec volume `ee_tile_cache`, volume npm `mapbox_vite_node_modules` pour Vite. Le volume OAuth est en **lecture-écriture** pour permettre le rafraîchissement du jeton.

**Rechargement du code Django sans rebuild** : le compose monte **`./py_map`** et **`./backend`**. Avec **`GUNICORN_RELOAD=1`** dans `.env` (décommenter dans [.env.docker.example](.env.docker.example)), Gunicorn démarre avec **`--reload`** (profil **prod**). Le mode HMR **`docker.hmr.env`** / **`npm run dev:docker`** utilise **`manage.py runserver`** (`DJANGO_USE_RUNSERVER=1`).

Le service `django` charge **`env_file`** (optionnels) : `.env` à la racine puis `mapbox-vite/.env`. Tu peux donc laisser `EE_PROJECT_ID` uniquement dans `mapbox-vite/.env` comme en dev Vite ; éviter de redéfinir la même clé dans le bloc `environment` du compose avec une interpolation vide, ce qui l’écrasait auparavant.

Le service `django` définit **`EARTHENGINE_DOTENV_OVERLAY=1`** et monte **`.env`** + **`mapbox-vite/.env`** dans l’image (`/app/…`) pour que [`load_env`](py_map/load_env.py) rejoue la **même fusion** qu’en local — y compris **`EE_APPLY_CLOUD_API_KEY=1`** et **`GOOGLE_CLOUD_API_KEY`** (appliqués après `ee.Initialize` via [`ee_cloud_key_env`](py_map/ee_cloud_key_env.py)). Si `mapbox-vite/.env` n’existe pas : `touch mapbox-vite/.env`.

Référence des variables : [env.template](env.template), [mapbox-vite/env.template](mapbox-vite/env.template), [.env.docker.example](.env.docker.example).

**Miniatures / `GetThumbnailPixels`** : si Google renvoie `403` avec `API_KEY_SERVICE_BLOCKED`, la clé API du projet (console GCP → Identifiants → restrictions d’API) n’autorise pas la méthode Earth Engine concernée — ou une URL avec `?key=` a été appelée directement depuis le navigateur. Le flux prévu charge les PNG via **`/api/map/tiles/ee-fetch`** (OAuth serveur) ; le JSON `/api/map/tiles/delta/thumb` expose une `thumbUrl` **sans** paramètre `key`. Après mise à jour, vider ou attendre le cache des miniatures (**Redis** ou TTL `MAP_THUMB_JSON_CACHE_TTL_SEC`) pour ne pas servir d’anciennes réponses en cache.

## API (extraits)

| Méthode | Chemin | Rôle |
|--------|--------|------|
| GET | `/api/health` | État EE (`ee_ready`, …) — sans auth |
| GET | `/api/map/config` | Config carte + légende **(session requise)** |
| GET | `/api/map/tiles/*`, `/api/map/timeline/*` | Tuiles / timeline **(session requise)** |
| GET | `/api/map/tiles/ee-fetch?u=…` | Proxy tuile EE authentifié **(session requise)** |
| GET | `/api/auth/csrf` | Jeton CSRF (public) |
| GET | `/api/auth/whoami` | Vérif session ; `401` si anonyme |
| POST | `/api/auth/register`, `/api/auth/login`, `/api/auth/logout` | Comptes + session |
| GET/PATCH | `/api/me/map-state` | JSON d’état carte utilisateur (auth requise) |
| POST | `/api/map/lidar-paths/detect` | **DeepTrail** (U-Net) sur mosaïque LiDAR HD IGN (WMTS). Corps : `{ west, south, east, north, zoom?, layer?, simplify_m?, ndtm_radius_m?, prob_threshold?, min_cc_pixels? }`. Runtime **ONNX** ou **Keras** selon `DEEPTRAIL_*` (voir `env.template`). Clé optionnelle : `IGN_GEOPF_API_KEY` / `VITE_IGN_GEOPF_API_KEY`. Limite : `LIDAR_PATH_MAX_TILES`. |

OpenAPI (Swagger) Django Ninja : **`/api/docs`**.

## Maintenance de cette documentation

Toute évolution d’architecture, d’URL d’API, de cache ou de composition Docker doit être reflétée **dans le même changement** dans ce fichier et, le cas échéant, dans [`.cursor/rules/earthengine-architecture.mdc`](.cursor/rules/earthengine-architecture.mdc).
