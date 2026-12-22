#!/usr/bin/env python3
# =====================================================================================================
# Contrôles du déploiement continu (infra/deploy-gate.sh, infra/release.sh, docs/DEPLOY.md partie C). Copie FIGÉE sur
# le VPS (/opt/raijin-deploy, propriété de root) : une livraison ne peut pas modifier ses propres contrôles.
#
# Pourquoi : l'accès à Docker vaut un accès root sur un VPS partagé (MyTradingCoach, XMR Trader). Tout ce qui vient de
# GitHub (images, fichiers Compose) est vérifié AVANT d'être chargé ou démarré, et la configuration effectivement
# démarrée est UNE configuration résolue (aucune interpolation ultérieure), contrôlée juste avant chaque up / run.
#
#   bundle   <archive> <dossier>          archive livrée : fichiers ordinaires seulement, aucun chemin absolu, « .. »,
#                                         lien ni fichier .env ; taille bornée ; extraction dans <dossier> (vide)
#   images   <images.tar.gz> <nom> <sha> [attendues]
#                                         sortie de `docker save` : noms uniques, fichiers et dossiers seulement (aucun
#                                         lien), métadonnées et Config référencées lues en entier (plusieurs passes) ;
#                                         étiquettes <nom>/<image>:<sha> uniquement (liste écrite dans [attendues]) ;
#                                         configuration de chaque image : aucun label traefik.*,
#                                         aucun VOLUME, utilisateur non root
#   yamlcheck <dossier infra>             AVANT tout rendu : aucun include / extends / label_file, env_file limités
#                                         aux deux modèles (Compose lirait sinon des fichiers d'un autre environnement)
#   envfiles <dossier>                    (JSON `docker compose config --no-interpolate` sur l'entrée) : env_file
#                                         limités aux deux modèles du dépôt
#   resolve  <brut.json> <résolu.json>    retire build et x-* du rendu (la config livrée ne construit jamais rien)
#   compose  <résolu.json> --name … --root … --network … --entrypoint … --certresolver … --tag … --hosts a,b
#            [--edge traefik-shared|dedicated] [--traefik-network <réseau de référence>]
#                                         politique complète de la configuration résolue ; --edge (dev seulement,
#                                         RAIJIN_DEV_EDGE, docs/DEPLOY.md C2) : traefik-shared (défaut, option B) = le
#                                         dev rejoint le réseau du Traefik existant (jamais un réseau raijin-…) ;
#                                         dedicated (option A) = réseau d'entrée propre au dev raijin-dev-… ;
#                                         --traefik-network : réseau du Traefik écrit par root sur le VPS
#                                         (/var/lib/raijin-deploy/traefik-network) ; en option B, --network doit
#                                         lui être égal (le .env du dev ne peut pas désigner un autre réseau)
#   loaded   <attendues>                  (sortie de `docker load` sur l'entrée) : exactement les étiquettes attendues
#   copyin   <source> <dest> <max> <uid>  copie racine sûre d'un fichier de l'utilisateur (sans lien, propriétaire)
#   thirdparty <résolu.json>              images tierces (épinglées par empreinte) à télécharger avant `--pull never`
#   oidc     <jeton> --jwks f --aud a --repo r --sha s
#                                         jeton OIDC GitHub Actions (RS256) : émis pour .github/workflows/deploy.yml
#                                         sur refs/heads/main, au commit s, pour l'empreinte de l'archive (audience)
#   traefik-exposure <conteneur>|-       (lecture seule) le Traefik exposerait-il X-Raijin-Edge (EDGE_SHARED_SECRET) ?
#                                         api.insecure, log.level DEBUG/TRACE, en-têtes gardés par le journal d'accès,
#                                         routeur api@internal sans middleware : code 3 et lignes « REFUS<TAB>… »
#                                         (docs/SECURITY.md §17, docs/DEPLOY.md C2)
# Les messages ne contiennent que des noms (services, clés), jamais de valeur (le JSON contient des mots de passe).
# Python 3.8+ ; bibliothèque standard uniquement (PyYAML / tomllib utilisés s'ils sont présents, traefik-exposure).
# =====================================================================================================
import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import sys
import tarfile
import time

# bench-* : le banc est retiré du dépôt, mais les versions livrées avant ce retrait (retour arrière par release.sh
# recover) les citent encore ; même raison pour EDGE_TARGETS et ALLOWED_ENV_FILES plus bas.
PROJECT_IMAGES = ('api', 'web', 'landing', 'migrate', 'bench-api', 'bench-web', 'bench-migrate', 'bot')
THIRD_PARTY = re.compile(r'^(postgres|redis|axllent/mailpit):[\w.-]+@sha256:[0-9a-f]{64}$')
MAX_BUNDLE_FILE = 4 * 1024 ** 3
MAX_INFRA_FILE = 2 * 1024 ** 2
MAX_MEM = 1024 ** 3
MAX_PIDS = 500
MAX_LOG_SIZE = 50 * 1024 ** 2
MAX_LOG_FILES = 5
MAX_PRIORITY = 1000

# Liste blanche des clés de service (tout le reste est refusé : build, ports, privileged, cap_add, devices,
# network_mode, pid, ipc, extra_hosts, dns, dns_search, mac_address, sysctls, volumes_from, secrets, configs…).
ALLOWED_SERVICE_KEYS = {
    'image', 'container_name', 'restart', 'environment', 'command', 'entrypoint', 'healthcheck', 'networks', 'volumes',
    'tmpfs', 'read_only', 'depends_on', 'labels', 'mem_limit', 'memswap_limit', 'cpus', 'pids_limit', 'security_opt',
    'cap_drop', 'init', 'logging', 'shm_size', 'stop_grace_period', 'user', 'profiles', 'working_dir', 'pull_policy',
    'stop_signal',
}
# Rappel explicite (messages plus clairs) : jamais autorisées.
FORBIDDEN_SERVICE_KEYS = ('build', 'privileged', 'cap_add', 'devices', 'network_mode', 'pid', 'ipc', 'userns_mode',
                          'uts', 'cgroup', 'cgroup_parent', 'volumes_from', 'ports', 'expose', 'sysctls',
                          'device_cgroup_rules', 'runtime', 'isolation', 'oom_kill_disable', 'external_links', 'links',
                          'secrets', 'configs', 'credential_spec', 'gpus', 'use_api_socket', 'models', 'provider',
                          'extra_hosts', 'dns', 'dns_search', 'dns_opt', 'mac_address', 'env_file', 'develop',
                          'storage_opt', 'blkio_config', 'annotations', 'attach', 'domainname', 'hostname')
LOG_DRIVERS = {'json-file', 'local'}

# Options Traefik autorisées (clés en minuscules).
ROUTER_OPTIONS = {'rule', 'priority', 'entrypoints', 'tls', 'tls.certresolver', 'service', 'middlewares'}
MIDDLEWARE_OPTIONS = {
    'headers': {'stsseconds', 'stsincludesubdomains', 'stspreload', 'contenttypenosniff', 'framedeny',
                'referrerpolicy', 'permissionspolicy', 'contentsecuritypolicy'},
    'ratelimit': {'average', 'period', 'burst'},
    'compress': {'', 'excludedcontenttypes'},
    'basicauth': {'users', 'removeheader', 'realm'},
    'redirectregex': {'regex', 'replacement', 'permanent'},
    'replacepathregex': {'regex', 'replacement'},
    'errors': {'status', 'service', 'query'},
}
SERVICE_OPTIONS = {'loadbalancer.server.port', 'loadbalancer.healthcheck.path', 'loadbalancer.healthcheck.interval'}
# Seule redirection autorisée : www.<landing> → https://<landing>/… (même nom, sans www).
WWW_REDIRECT_REPLACEMENT = 'https://${1}/${2}'
WWW_REDIRECT_REGEX = r'^https?://www\.([^/:]+)(?::\d+)?/(.*)$'
MAX_CPUS = 1.0
MAX_SHM = 256 * 1024 ** 2
# Fichiers Compose livrés lus par la porte, et clés qui y feraient lire d'AUTRES fichiers (secrets d'un autre
# environnement) : refusées avant tout rendu.
COMPOSE_FILES = ('docker-compose.yml', 'docker-compose.env-dev.yml')
FILE_KEYS = ('include', 'extends', 'label_file', 'env_file')
# Chemins : Path/PathPrefix littéraux, ou préfixe littéral insensible à la casse (routeurs de refus) sous deux formes :
# - Traefik v3 : PathRegexp(`(?i)^/chemin/`), minuscules, sans aucun autre métacaractère ;
# - Traefik v2.11 (Traefik partagé du VPS, sans PathRegexp) : PathPrefix(`/{p:(?i:chemin/)}`), regexp nommée « p »
#   seule, minuscules, sans autre métacaractère ni groupe (inerte en v3, où PathPrefix est littéral).
# Équivalent d'un PathPrefix sans casse dans les deux cas.
RULE_RE = re.compile(r'^Host\(`([a-z0-9.-]+)`\)((?:\s*&&\s*(?:(?:Path|PathPrefix)\(`/[A-Za-z0-9_./-]*`\)|PathRegexp\(`\(\?i\)\^/[a-z0-9_/-]*`\)|PathPrefix\(`/\{p:\(\?i:[a-z0-9_-][a-z0-9_/-]*\)\}`\)))*)$')
# Middleware de refus des routes internes : réécriture vers une route inexistante de l'API (404), rien d'autre.
DENY_MIDDLEWARE = {'replacepathregex.regex': '^.*', 'replacepathregex.replacement': '/api/v1/internal-refuse'}
DEV_HOST_RE = re.compile(r'^(dev|[a-z0-9-]+-dev)\.[a-z0-9.-]+$')
# RAIJIN_DEV_EDGE (docs/DEPLOY.md C2) : option B (défaut) ou option A.
DEV_EDGES = ('traefik-shared', 'dedicated')
NETWORK_RE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}')
INTERNAL_ONLY_IMAGE = re.compile(r'^(postgres|redis|axllent/mailpit):')
MAILPIT_IMAGE = re.compile(r'^axllent/mailpit:')
DEV_EDGE_NETWORK = 'raijin-dev-edge'


def labels_of(service):
    labels = service.get('labels') or {}
    if isinstance(labels, list):
        labels = dict(item.split('=', 1) if '=' in item else (item, '') for item in labels)
    return labels

errors = []


def fail(msg):
    errors.append(msg)


def finish(what):
    if errors:
        for e in errors[:50]:
            print(f'politique {what} : {e}', file=sys.stderr)
        sys.exit(1)
    print(f'politique {what} : conforme')


def safe_name(name):
    name = name[2:] if name.startswith('./') else name
    parts = name.rstrip('/').split('/')
    if not name or name.startswith('/') or '\\' in name or any(p in ('', '.', '..') for p in parts):
        return None
    return '/'.join(parts)


# --- bundle -------------------------------------------------------------------------------------------
def cmd_bundle(archive, dest):
    if os.listdir(dest):
        fail('dossier de destination non vide')
        return finish('bundle')
    with tarfile.open(archive, 'r:') as tar:
        for m in tar:
            name = safe_name(m.name)
            if name is None:
                fail('chemin refusé (absolu, « .. » ou vide)')
                break
            top = name.split('/')[0]
            if not (name == 'images.tar.gz' or top == 'infra'):
                fail('fichier hors de infra/ et images.tar.gz')
                break
            if os.path.basename(name).startswith('.env'):
                fail('fichier .env dans la livraison')
                break
            target = os.path.join(dest, name)
            # infra/ = contenu du dépôt, sans secret, monté en lecture seule dans des conteneurs non root (scripts
            # d'init de Postgres) : lisible par tous, indépendamment de l'umask de la porte (027).
            public = top == 'infra'
            if m.isdir():
                os.makedirs(target, mode=0o750, exist_ok=True)
                os.chmod(target, 0o755 if public else 0o750)
            elif m.isfile():
                limit = MAX_BUNDLE_FILE if name == 'images.tar.gz' else MAX_INFRA_FILE
                if m.size > limit:
                    fail('fichier trop gros')
                    break
                parent = os.path.dirname(target)
                if not os.path.isdir(parent):
                    os.makedirs(parent, mode=0o750, exist_ok=True)
                    if public:
                        os.chmod(parent, 0o755)
                if os.path.lexists(target):
                    fail('doublon dans l\'archive')
                    break
                src = tar.extractfile(m)
                fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640)
                os.fchmod(fd, 0o644 if public else 0o640)
                with os.fdopen(fd, 'wb') as out:
                    while True:
                        chunk = src.read(1024 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
            else:
                fail('type de fichier refusé (lien, périphérique…)')
                break
    if not errors and os.path.isdir(os.path.join(dest, 'infra')):
        for d, dirs, files in os.walk(os.path.join(dest, 'infra')):
            os.chmod(d, 0o755)
            for f in files:
                os.chmod(os.path.join(d, f), 0o644)
    for required in ('images.tar.gz', 'infra/docker-compose.yml'):
        if not os.path.isfile(os.path.join(dest, required)):
            fail(f'fichier manquant : {required}')
    finish('bundle')


# --- images -------------------------------------------------------------------------------------------
def check_image_config(ref, cfg, media='', tag=''):
    cfg = cfg if isinstance(cfg, dict) else {}
    c = cfg.get('config') or cfg.get('Config') or {}
    os_, arch = str(cfg.get('os', '')), str(cfg.get('architecture', ''))
    user_raw = str(c.get('User') or '')
    if os.environ.get('RAIJIN_POLICY_DIAG') == '1':
        # Diagnostic (CI) : seulement le type, l'étiquette, la plateforme et l'utilisateur, jamais d'autre contenu.
        print(f'  diag config {ref} type={media or "?"} image={tag or "?"} plateforme={os_ or "?"}/{arch or "?"} '
              f'User={user_raw!r}', file=sys.stderr)
    # Config non exécutable : manifeste d'attestation BuildKit (plateforme unknown/unknown, aucun processus). Docker
    # refuse d'en créer un conteneur ; rien d'autre n'est dispensé de contrôle.
    if os_ == 'unknown' and arch == 'unknown' and not c.get('Entrypoint') and not c.get('Cmd'):
        if c.get('User') or c.get('Labels'):
            fail(f'{ref} : config d\'attestation inattendue (utilisateur ou labels)')
        return
    if os_ != 'linux':
        fail(f'{ref} : plateforme d\'image inattendue')
    for key in (c.get('Labels') or {}):
        k = str(key).lower()
        # traefik.* : lu par Traefik sur le conteneur (routeur caché dans l'image). com.docker.compose.* (posés par
        # `docker compose build`) : sans effet, Compose les remplace sur le conteneur.
        if k.startswith('traefik'):
            fail(f'{ref} : label d\'image interdit (traefik.*)')
    if c.get('Volumes'):
        fail(f'{ref} : VOLUME déclaré dans l\'image')
    user = user_raw.split(':')[0].strip()
    if user in ('', 'root', '0'):
        fail(f'{ref} : l\'image doit tourner avec un utilisateur non root (USER)')


MAX_META = 4 * 1024 ** 2
# Seules ces configs décrivent une image exécutable (toutes contrôlées : USER non root, aucun label traefik, aucun VOLUME).
IMAGE_CONFIG_TYPES = ('application/vnd.oci.image.config.v1+json', 'application/vnd.docker.container.image.v1+json')
META_FILES = ('manifest.json', 'index.json', 'repositories', 'oci-layout')


def _scan(archive, wanted):
    """Une passe sur l'archive : contrôle de structure (noms uniques, fichiers et dossiers seulement) et lecture
    complète des membres de `wanted` (plafond MAX_META chacun). Renvoie ({nom: octets}, {noms vus})."""
    seen, data = set(), {}
    with tarfile.open(archive, 'r|*') as tar:
        for m in tar:
            name = safe_name(m.name)
            if name is None:
                fail('chemin refusé dans l\'archive d\'images')
                break
            if name in seen:
                # docker load lirait la DERNIÈRE copie : aucun doublon.
                fail('nom en double dans l\'archive d\'images')
                break
            seen.add(name)
            if not (m.isfile() or m.isdir()):
                fail('membre ni fichier ni dossier dans l\'archive d\'images (lien, périphérique…)')
                break
            if name in wanted and m.isfile():
                if m.size > MAX_META:
                    fail(f'{name[:80]} trop gros')
                    break
                data[name] = tar.extractfile(m).read()
    return data, seen


def _json(raw, what):
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        fail(f'{what} illisible')
        return None


def _blob(digest):
    m = re.fullmatch(r'sha256:([0-9a-f]{64})', str(digest or ''))
    return f'blobs/sha256/{m.group(1)}' if m else None


def cmd_images(archive, name, sha, expected_out=None):
    if not re.fullmatch(r'[0-9a-f]{40}', sha) or not re.fullmatch(r'raijin(-dev)?', name):
        fail('nom ou commit invalide')
        return finish('images')
    ref = re.compile(r'^(?:docker\.io/)?' + re.escape(name) + r'/(' + '|'.join(PROJECT_IMAGES) + r'):' + sha + r'$')
    data, seen = _scan(archive, set(META_FILES))
    if errors:
        return finish('images')
    manifest = _json(data.get('manifest.json'), 'manifest.json') if 'manifest.json' in data else None
    if not isinstance(manifest, list) or not manifest:
        fail('manifest.json absent ou vide (archive docker save attendue)')
        return finish('images')
    tags, configs, pending, manifest_tags = [], set(), set(), set()
    config_info = {}
    for entry in manifest:
        repo_tags = entry.get('RepoTags') or []
        if not repo_tags:
            fail('image sans étiquette')
        tags += [str(t) for t in repo_tags]
        manifest_tags.update(re.sub(r'^docker\.io/', '', str(t)) for t in repo_tags)
        cfg = safe_name(str(entry.get('Config', '')))
        if not cfg:
            fail('Config absente de manifest.json')
        else:
            configs.add(cfg)
            config_info.setdefault(cfg, ('manifest.json', ','.join(str(t) for t in repo_tags)))
    index = _json(data['index.json'], 'index.json') if 'index.json' in data else None
    if index is not None:
        if not isinstance(index, dict):
            fail('index.json invalide')
        else:
            for desc in index.get('manifests') or []:
                ann = desc.get('annotations') or {}
                if ann.get('io.containerd.image.name') is not None:
                    tags.append(str(ann['io.containerd.image.name']))
                rn = ann.get('org.opencontainers.image.ref.name')
                if rn is not None and rn != sha:
                    tags.append(str(rn))
                b = _blob(desc.get('digest'))
                if not b:
                    fail('descripteur d\'index sans empreinte sha256')
                else:
                    pending.add(b)
    if 'repositories' in data:
        repositories = _json(data['repositories'], 'repositories')
        if isinstance(repositories, dict):
            for repo, tag_map in repositories.items():
                for tag in (tag_map or {}):
                    tags.append(f'{repo}:{tag}')
        else:
            fail('repositories invalide')
    # Suivi des index et manifestes OCI référencés (passes supplémentaires, sans budget) jusqu'aux Config.
    blobs, depth = {}, 0
    while pending and not errors and depth < 4:
        depth += 1
        want = pending - set(blobs)
        missing = want - seen
        if missing:
            fail('blob référencé absent de l\'archive')
            break
        got, _ = _scan(archive, want)
        blobs.update(got)
        pending = set()
        for b in want:
            doc = _json(blobs.get(b), 'manifeste OCI')
            if not isinstance(doc, dict):
                continue
            for desc in doc.get('manifests') or []:
                nb = _blob(desc.get('digest'))
                if nb:
                    pending.add(nb)
            if doc.get('config'):
                cb = _blob(doc['config'].get('digest'))
                if not cb:
                    fail('config OCI sans empreinte sha256')
                elif str(doc['config'].get('mediaType', '')) in IMAGE_CONFIG_TYPES:
                    configs.add(cb)
                    config_info.setdefault(cb, (str(doc['config'].get('mediaType')), 'index.json'))
                # Sinon : config qui n'est pas une image exécutable (attestation in-toto de BuildKit, signature…) :
                # Docker ne peut pas en créer de conteneur ; rien à contrôler côté USER / labels.
                elif not str(doc['config'].get('mediaType', '')):
                    fail('config OCI sans type (mediaType)')
    if pending and not errors:
        fail('index OCI trop imbriqué')
    if not errors:
        missing = configs - seen
        if missing:
            fail('configuration d\'image référencée absente')
        else:
            got, _ = _scan(archive, configs)
            for c in configs:
                cfg = _json(got.get(c), 'configuration d\'image')
                if cfg is None or c not in got:
                    fail('configuration d\'image illisible')
                else:
                    media, tag = config_info.get(c, ('', ''))
                    check_image_config(c[-12:], cfg, media, tag)
    for tag in tags:
        if not ref.match(tag):
            fail(f'étiquette refusée (attendu {name}/<image>:<commit livré>)')
    if not errors and expected_out:
        with open(expected_out, 'w') as out:
            for t in sorted(manifest_tags):
                out.write(t + '\n')
    finish('images')


def cmd_loaded(expected_file):
    """Sortie de `docker load` sur l'entrée : exactement les étiquettes attendues, rien d'autre (ni ID seul)."""
    expected = {line.strip() for line in open(expected_file) if line.strip()}
    loaded = set()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        m = re.fullmatch(r'Loaded image: (\S+)', line)
        if not m:
            fail('ligne inattendue dans la sortie de docker load')
            continue
        loaded.add(re.sub(r'^docker\.io/', '', m.group(1)))
    if loaded != expected:
        fail('images chargées différentes de la liste attendue')
    finish('loaded')


def cmd_copyin(src, dst, max_bytes, uid):
    """Copie sûre (racine) d'un fichier de la zone de l'utilisateur : fichier ordinaire, sans lien, au propriétaire
    attendu, taille bornée ; destination créée exclusivement."""
    try:
        fd = os.open(src, os.O_RDONLY | os.O_NOFOLLOW)
    except OSError:
        fail('source absente ou lien symbolique')
        return finish('copie')
    st = os.fstat(fd)
    import stat as st_mod
    if not st_mod.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != int(uid) or st.st_size > int(max_bytes):
        os.close(fd)
        fail('source refusée (pas un fichier ordinaire unique, autre propriétaire ou trop gros)')
        return finish('copie')
    out = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    total = 0
    with os.fdopen(fd, 'rb') as i, os.fdopen(out, 'wb') as o:
        while True:
            chunk = i.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > int(max_bytes):
                fail('source grossie pendant la copie')
                break
            o.write(chunk)
    finish('copie')


# --- envfiles -----------------------------------------------------------------------------------------
ALLOWED_ENV_FILES = ('${RAIJIN_API_ENV_FILE:-.env.api}', '${RAIJIN_BENCH_API_ENV_FILE:-.env.bench-api}')


def cmd_envfiles(root):
    root = root.rstrip('/')
    cfg = json.load(sys.stdin)
    for svc, s in (cfg.get('services') or {}).items():
        for ef in s.get('env_file') or []:
            path = str(ef.get('path') if isinstance(ef, dict) else ef)
            rel = path[len(root) + 1:] if path.startswith(root + '/') else path
            if rel not in ALLOWED_ENV_FILES:
                fail(f'{svc} : env_file refusé (seuls les deux modèles du dépôt)')
    finish('env_file')


# --- yamlcheck ----------------------------------------------------------------------------------------
# AVANT tout rendu : `docker compose config` suit include / extends / env_file / label_file et lirait d'autres
# fichiers (ceux d'un autre environnement) sans laisser de trace dans la configuration résolue. Refusés, sauf les deux
# env_file modèles du dépôt. Double contrôle : lecture YAML exacte (PyYAML, obligatoire : clés échappées ou entre
# guillemets comprises) et recherche textuelle des clés.
def _walk(node, path, where):
    if isinstance(node, dict):
        for k, v in node.items():
            key = str(k)
            if key in ('include', 'extends', 'label_file'):
                fail(f'{where} : clé « {key} » refusée ({path or "racine"})')
            if key == 'env_file':
                items = v if isinstance(v, list) else [v]
                for it in items:
                    pth = it.get('path') if isinstance(it, dict) else it
                    if str(pth) not in ALLOWED_ENV_FILES:
                        fail(f'{where} : env_file hors des deux modèles du dépôt ({path})')
            _walk(v, f'{path}.{key}' if path else key, where)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            _walk(v, f'{path}[{i}]', where)


def cmd_yamlcheck(directory):
    names = sorted(os.listdir(directory))
    for n in names:
        if re.search(r'\.(ya?ml|json)$', n) and n.startswith(('docker-compose', 'compose')) and n not in COMPOSE_FILES:
            fail(f'fichier Compose inattendu : {n[:60]}')
    for n in COMPOSE_FILES:
        path = os.path.join(directory, n)
        if not os.path.isfile(path):
            continue
        text = open(path, encoding='utf-8').read()
        for no, line in enumerate(text.split('\n'), 1):
            code = line.split(' #', 1)[0] if not line.lstrip().startswith('#') else ''
            if re.search(r'(^|[\s{,\[])["\']?(include|extends|label_file)["\']?\s*:', code):
                fail(f'{n}:{no} : clé include / extends / label_file refusée')
            if re.search(r'["\']?env_file["\']?\s*:', code) and n != 'docker-compose.yml':
                fail(f'{n}:{no} : env_file refusé hors du fichier principal')
        try:
            import yaml  # noqa: PLC0415 (paquet python3-yaml, obligatoire : docs/DEPLOY.md C1)
        except ImportError:
            fail('PyYAML absent (sudo apt install python3-yaml) : lecture exacte des fichiers Compose impossible')
            break

        class Loader(yaml.SafeLoader):
            pass

        def any_tag(loader, suffix, node):
            if isinstance(node, yaml.MappingNode):
                return loader.construct_mapping(node, deep=True)
            if isinstance(node, yaml.SequenceNode):
                return loader.construct_sequence(node, deep=True)
            return loader.construct_scalar(node)

        Loader.add_multi_constructor('!', any_tag)
        try:
            for doc in yaml.load_all(text, Loader=Loader):
                _walk(doc, '', n)
        except yaml.YAMLError:
            fail(f'{n} : YAML illisible')
    finish('yaml')


# --- resolve ------------------------------------------------------------------------------------------
def cmd_resolve(src, dst):
    cfg = json.load(open(src))
    for key in [k for k in cfg if k.startswith('x-')]:
        del cfg[key]
    for s in (cfg.get('services') or {}).values():
        s.pop('build', None)
    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as out:
        json.dump(cfg, out, indent=1, sort_keys=True)
    print('configuration résolue écrite')


# --- compose ------------------------------------------------------------------------------------------
def size_bytes(value):
    m = re.fullmatch(r'\s*(\d+)\s*([kmgb]?)b?\s*', str(value).lower())
    if not m:
        return None
    return int(m.group(1)) * {'': 1, 'b': 1, 'k': 1024, 'm': 1024 ** 2, 'g': 1024 ** 3}[m.group(2)]


def under(path, root):
    real = os.path.realpath(path)
    return real == root or real.startswith(root + os.sep)


def prefixed(value, name):
    v = str(value).lower()
    return v.startswith(name + '-') and (name == 'raijin-dev' or not v.startswith('raijin-dev-'))


# En-tête X-Raijin-Edge (docs/SECURITY.md §17, option B du dev) : posé par Traefik vers l'API de la PROD, valeur
# EDGE_SHARED_SECRET (64 hex, générée sur le VPS). Prod : obligatoire et valide sur chaque routeur vers ces services ;
# dev : toujours vide (Traefik retire l'en-tête), jamais le secret de la prod. Aucune valeur dans les messages.
EDGE_OPT = 'customrequestheaders.x-raijin-edge'
EDGE_SECRET_RE = re.compile(r'[0-9a-f]{64}')
EDGE_TARGETS = ('api', 'bench-api')


def env_of(service):
    env = service.get('environment') or {}
    if isinstance(env, list):
        env = dict(item.split('=', 1) if '=' in item else (item, '') for item in env)
    return env


def check_labels(svc, labels, a):
    for key, value in labels.items():
        # La configuration résolue échappe « $ » en « $$ » (relue par Compose) : valeur réelle comparée.
        k, v = str(key).lower(), str(value).replace('$$', '$')
        if k.startswith('com.docker.'):
            fail(f'{svc} : label {k} réservé à Docker')
            continue
        if not k.startswith('traefik'):
            continue
        if k == 'traefik.enable':
            if v.lower() not in ('true', 'false'):
                fail(f'{svc} : traefik.enable invalide')
            continue
        if k == 'traefik.docker.network':
            if v != a.network:
                fail(f'{svc} : traefik.docker.network doit être le réseau d\'entrée de l\'environnement')
            continue
        m = re.match(r'^traefik\.http\.(routers|middlewares|services)\.([^.]+)\.(.+)$', k)
        if not m:
            fail(f'{svc} : label {k[:120]} refusé (seuls traefik.enable, traefik.docker.network, routeurs, middlewares, services HTTP)')
            continue
        kind, obj, rest = m.groups()
        if not prefixed(obj, a.name):
            fail(f'{svc} : {kind} {obj[:60]} doit commencer par {a.name}-')
        if kind == 'routers':
            if rest not in ROUTER_OPTIONS:
                fail(f'{svc} : option de routeur refusée ({k[:120]})')
            elif rest == 'rule':
                rm = RULE_RE.fullmatch(v)
                if not rm:
                    fail(f'{svc} : règle du routeur {obj} refusée (forme stricte Host(`nom`) [&& Path|PathPrefix(`/…`) | PathRegexp(`(?i)^/…`) | PathPrefix(`/{{p:(?i:…)}}`)]…, sans || ni !)')
                elif rm.group(1) not in a.hosts:
                    fail(f'{svc} : routeur {obj} : nom de domaine hors de l\'environnement')
                if rm and '(?i' in v:
                    a.ci_routers.add((svc, obj))
            elif rest == 'priority':
                if not re.fullmatch(r'\d{1,4}', v) or int(v) > MAX_PRIORITY:
                    fail(f'{svc} : routeur {obj} : priority entière ≤ {MAX_PRIORITY} exigée')
            elif rest == 'entrypoints':
                if v != a.entrypoint:
                    fail(f'{svc} : routeur {obj} : entrypoint différent de celui de l\'environnement')
            elif rest == 'tls':
                if v.lower() != 'true':
                    fail(f'{svc} : routeur {obj} : tls=true exigé')
            elif rest == 'tls.certresolver':
                if v != a.certresolver:
                    fail(f'{svc} : routeur {obj} : certresolver différent de celui de l\'environnement')
            elif rest == 'service':
                a.edge_routers.setdefault((svc, obj), {})['service'] = v
                if '@' in v or not prefixed(v, a.name):
                    fail(f'{svc} : routeur {obj} : service refusé (autre fournisseur ou autre projet)')
            elif rest == 'middlewares':
                a.edge_routers.setdefault((svc, obj), {})['mws'] = [x.strip() for x in v.split(',') if x.strip()]
                for mw in [x.strip() for x in v.split(',') if x.strip()]:
                    if '@' in mw or not prefixed(mw, a.name):
                        fail(f'{svc} : routeur {obj} : middleware refusé (autre fournisseur ou autre projet)')
        elif kind == 'middlewares':
            mtype, _, opt = rest.partition('.')
            if obj == f'{a.name}-internal-deny':
                a.deny_mw[rest] = v
            allowed = MIDDLEWARE_OPTIONS.get(mtype)
            if allowed is None:
                fail(f'{svc} : middleware {obj} : type {mtype[:40]} refusé')
                continue
            if mtype == 'headers' and opt == EDGE_OPT:
                if a.name == 'raijin-dev':
                    if v:
                        fail(f'{svc} : middleware {obj} : X-Raijin-Edge doit rester vide dans le dev (secret de la prod)')
                elif EDGE_SECRET_RE.fullmatch(v):
                    a.edge_mws.add(obj)
                else:
                    fail(f'{svc} : middleware {obj} : X-Raijin-Edge sans EDGE_SHARED_SECRET valide (64 hex, '
                         'généré par infra/vps-setup.sh dans le .env de la prod)')
                continue
            if mtype == 'headers' and (opt.startswith('customresponseheaders.') or opt == 'customrequestheaders.x-raijin-robots'):
                continue
            if opt not in allowed:
                fail(f'{svc} : middleware {obj} : option {rest[:80]} refusée')
            elif mtype == 'redirectregex' and opt == 'regex' and v != WWW_REDIRECT_REGEX:
                fail(f'{svc} : middleware {obj} : expression de redirection différente de celle de www refusée')
            elif mtype == 'redirectregex' and opt == 'replacement' and v != WWW_REDIRECT_REPLACEMENT:
                fail(f'{svc} : middleware {obj} : redirection vers un autre nom refusée')
            elif mtype == 'replacepathregex' and opt == 'replacement' and not v.startswith('/'):
                fail(f'{svc} : middleware {obj} : réécriture hors chemin local refusée')
            elif mtype == 'errors' and opt == 'service' and ('@' in v or not prefixed(v, a.name)):
                fail(f'{svc} : middleware {obj} : service d\'erreur refusé')
            elif mtype == 'errors' and opt == 'query' and not v.startswith('/'):
                fail(f'{svc} : middleware {obj} : page d\'erreur hors chemin local refusée')
        elif kind == 'services':
            if rest not in SERVICE_OPTIONS:
                fail(f'{svc} : service {obj} : option {rest[:80]} refusée (seuls port et healthcheck)')
            elif rest == 'loadbalancer.server.port' and not re.fullmatch(r'\d{2,5}', v):
                fail(f'{svc} : service {obj} : port invalide')
            elif rest == 'loadbalancer.healthcheck.path' and not v.startswith('/'):
                fail(f'{svc} : service {obj} : chemin de santé invalide')


def cmd_compose(argv):
    p = argparse.ArgumentParser(prog='deploy_policy.py compose')
    p.add_argument('config')
    for opt in ('--name', '--root', '--network', '--entrypoint', '--certresolver', '--tag', '--hosts'):
        p.add_argument(opt, required=True)
    p.add_argument('--edge', default='')
    p.add_argument('--traefik-network', default='')
    a = p.parse_args(argv)
    a.edge_mws, a.edge_routers, a.edge_env = set(), {}, {}
    a.ci_routers, a.deny_mw = set(), {}
    a.root = os.path.realpath(a.root)
    a.hosts = {h.strip().lower() for h in a.hosts.split(',') if h.strip()}
    name = a.name
    if not re.fullmatch(r'raijin(-dev)?', name):
        fail('nom de projet invalide')
        return finish('compose')
    if not re.fullmatch(r'[0-9a-f]{40}|deployed', a.tag):
        fail('étiquette attendue : commit complet')
        return finish('compose')
    edge = a.edge or 'traefik-shared'
    if edge not in DEV_EDGES:
        fail('RAIJIN_DEV_EDGE : traefik-shared ou dedicated attendu (docs/DEPLOY.md C2)')
        return finish('compose')
    if not NETWORK_RE.fullmatch(a.network):
        fail('réseau d\'entrée : nom invalide')
        return finish('compose')
    if name == 'raijin-dev':
        for h in a.hosts:
            if not DEV_HOST_RE.match(h):
                fail('nom de domaine du dev sans « dev. » ni « -dev. »')
        if edge == 'dedicated' and not prefixed(a.network, name):
            fail('réseau d\'entrée du dev (option A, dedicated) : raijin-dev-… exigé (docs/DEPLOY.md C2)')
        if edge == 'traefik-shared' and a.network.lower().startswith('raijin'):
            # Option B : le réseau du Traefik existant, jamais un réseau de Raijin (interne de la prod ou du dev).
            fail('réseau d\'entrée du dev (option B, traefik-shared) : réseau du Traefik existant attendu, '
                 'jamais un réseau raijin-… (docs/DEPLOY.md C2)')
        elif edge == 'traefik-shared' and a.network != a.traefik_network:
            # Exactement le réseau du Traefik relevé par root sur le VPS (comme la prod), pas un autre réseau existant.
            fail('réseau d\'entrée du dev (option B) : TRAEFIK_NETWORK doit être le réseau du Traefik de référence '
                 '(/var/lib/raijin-deploy/traefik-network, écrit par infra/vps-setup.sh, docs/DEPLOY.md C2)')
    elif a.edge:
        fail('--edge ne concerne que le dev')
    elif a.network.lower().startswith('raijin'):
        fail('la production ne peut pas utiliser un réseau raijin-… comme réseau d\'entrée')
    raw = open(a.config).read()
    # Aucune interpolation possible au démarrage : chaque « $ » de la configuration résolue doit être échappé (« $$ »).
    if '$' in raw.replace('$$', ''):
        fail('variable non résolue dans la configuration (« $ » seul)')
    cfg = json.loads(raw)
    for key in cfg:
        if key not in ('name', 'services', 'networks', 'volumes'):
            fail(f'section de premier niveau refusée : {key[:40]}')
    if cfg.get('name') != name:
        fail('nom de projet différent de celui de l\'environnement')
    networks = cfg.get('networks') or {}
    # Réseaux « d'entrée » : externes, ou portant le nom du réseau d'entrée ou de raijin-dev-edge (quel que soit le
    # drapeau) : Postgres, Redis et Mailpit n'y vont jamais.
    edge_names = {a.network.lower(), DEV_EDGE_NETWORK}
    edge_keys = {k for k, n in networks.items() if n.get('external') or str(n.get('name', '')).lower() in edge_names}
    for key, net in networks.items():
        net_name = str(net.get('name', ''))
        if not net.get('external') and net_name.lower() in edge_names:
            fail(f'réseau {key[:40]} : nom du réseau d\'entrée ou de {DEV_EDGE_NETWORK} refusé pour un réseau du projet')
        if net.get('external'):
            if net_name != a.network:
                fail(f'réseau externe {key[:40]} refusé (seul le réseau d\'entrée de l\'environnement)')
        elif not (net.get('internal') and prefixed(net_name, name)):
            fail(f'réseau {key[:40]} : doit être interne et nommé {name}-…')
        if net.get('driver') or net.get('driver_opts'):
            fail(f'réseau {key[:40]} : driver / driver_opts refusés')
    volumes = cfg.get('volumes') or {}
    for key, vol in volumes.items():
        if vol.get('external') or not prefixed(vol.get('name', ''), name):
            fail(f'volume {key[:40]} : doit être propre au projet et nommé {name}-…')
        if vol.get('driver') or vol.get('driver_opts'):
            fail(f'volume {key[:40]} : driver / driver_opts refusés (montage de l\'hôte possible)')
    project_image = re.compile(r'^' + re.escape(name) + r'/(' + '|'.join(PROJECT_IMAGES) + r'):' + re.escape(a.tag) + r'$')
    for svc, s in (cfg.get('services') or {}).items():
        for key in s:
            if key in FORBIDDEN_SERVICE_KEYS or key not in ALLOWED_SERVICE_KEYS:
                fail(f'{svc} : clé « {key[:40]} » refusée')
        if s.get('pull_policy') not in (None, 'never'):
            fail(f'{svc} : pull_policy autre que never refusé')
        image = str(s.get('image', ''))
        own = bool(project_image.match(image))
        if not own and not THIRD_PARTY.match(image):
            fail(f'{svc} : image refusée (attendu {name}/<image>:<commit livré> ou image officielle épinglée)')
        cname = s.get('container_name')
        if cname is not None and not prefixed(cname, name):
            fail(f'{svc} : container_name doit commencer par {name}-')
        sec = [str(o).lower() for o in (s.get('security_opt') or [])]
        if not any(o.replace('=', ':') == 'no-new-privileges:true' for o in sec):
            fail(f'{svc} : security_opt no-new-privileges:true obligatoire')
        if any(not o.replace('=', ':').startswith('no-new-privileges:') for o in sec):
            fail(f'{svc} : security_opt autre que no-new-privileges refusé')
        if own and 'ALL' not in (s.get('cap_drop') or []):
            fail(f'{svc} : cap_drop ALL obligatoire pour les images du projet')
        if own and str(s.get('user', '')).split(':')[0] in ('root', '0'):
            fail(f'{svc} : utilisateur root refusé')
        mem = size_bytes(s.get('mem_limit', ''))
        if mem is None or mem <= 0 or mem > MAX_MEM:
            fail(f'{svc} : mem_limit obligatoire (≤ 1 Go)')
        swap = s.get('memswap_limit')
        if swap is not None and size_bytes(swap) != mem:
            fail(f'{svc} : memswap_limit doit égaler mem_limit (pas de swap)')
        cpus = s.get('cpus')
        try:
            cpus_ok = cpus is not None and 0 < float(cpus) <= MAX_CPUS
        except (TypeError, ValueError):
            cpus_ok = False
        if not cpus_ok:
            fail(f'{svc} : cpus obligatoire (≤ {MAX_CPUS:g})')
        if 'shm_size' in s:
            shm = size_bytes(s.get('shm_size'))
            if shm is None or shm > MAX_SHM:
                fail(f'{svc} : shm_size ≤ 256 Mo')
        pids = s.get('pids_limit')
        if not isinstance(pids, int) or pids <= 0 or pids > MAX_PIDS:
            fail(f'{svc} : pids_limit obligatoire (≤ {MAX_PIDS})')
        log = s.get('logging') or {}
        opts = log.get('options') or {}
        if log.get('driver') not in LOG_DRIVERS:
            fail(f'{svc} : logging.driver json-file ou local obligatoire')
        ms = size_bytes(opts.get('max-size', ''))
        if ms is None or ms <= 0 or ms > MAX_LOG_SIZE:
            fail(f'{svc} : logging.options.max-size obligatoire (≤ 50 Mo)')
        if not re.fullmatch(r'[1-5]', str(opts.get('max-file', '1'))):
            fail(f'{svc} : logging.options.max-file ≤ {MAX_LOG_FILES}')
        if set(opts) - {'max-size', 'max-file', 'compress'}:
            fail(f'{svc} : option de journalisation refusée')
        for v in s.get('volumes') or []:
            vtype = v.get('type')
            if vtype == 'volume':
                if v.get('source') not in volumes:
                    fail(f'{svc} : volume non déclaré par le projet')
            elif vtype == 'bind':
                if not under(str(v.get('source', '/')), a.root) or not v.get('read_only'):
                    fail(f'{svc} : montage de l\'hôte refusé (seulement en lecture seule, dans la livraison)')
            elif vtype != 'tmpfs':
                fail(f'{svc} : volume de type {str(vtype)[:20]} refusé')
        nets = s.get('networks') or {}
        for net in nets:
            if net not in networks:
                fail(f'{svc} : réseau non déclaré')
            elif net in edge_keys and INTERNAL_ONLY_IMAGE.match(image):
                # Postgres, Redis et Mailpit restent sur le réseau interne du projet : jamais sur le réseau du Traefik,
                # partagé avec les autres projets (et avec le dev en option B), ni sur raijin-dev-edge.
                fail(f'{svc} : base de données, cache ou Mailpit sur le réseau d\'entrée refusé')
        if INTERNAL_ONLY_IMAGE.match(image):
            if any(str(k).lower().startswith('traefik') for k in (labels_of(s))):
                fail(f'{svc} : labels Traefik refusés (service jamais exposé)')
            if MAILPIT_IMAGE.match(image):
                env = s.get('environment') or {}
                if isinstance(env, list):
                    env = dict(item.split('=', 1) if '=' in item else (item, '') for item in env)
                if not str(env.get('MP_UI_AUTH') or env.get('MP_UI_AUTH_FILE') or '').strip():
                    fail(f'{svc} : Mailpit sans authentification (MP_UI_AUTH obligatoire)')
        check_labels(svc, labels_of(s), a)
        secret = str(env_of(s).get('EDGE_SHARED_SECRET') or '')
        if name == 'raijin-dev' and secret:
            fail(f'{svc} : EDGE_SHARED_SECRET interdit dans le dev (secret de la prod, docs/SECURITY.md §17)')
        a.edge_env[svc] = bool(EDGE_SECRET_RE.fullmatch(secret))
    # Préfixes insensibles à la casse (PathRegexp v3, PathPrefix à regexp nommée v2.11) : réservés aux routeurs de refus
    # des routes internes (nom en -internal-deny ou -internal-deny-v2), dont le premier middleware est la réécriture
    # <nom>-internal-deny vers /api/v1/internal-refuse (docs/DEPLOY.md C8, docs/SECURITY.md §17).
    deny_ok = a.deny_mw == DENY_MIDDLEWARE
    for (svc, router) in sorted(a.ci_routers):
        if not (router.endswith('-internal-deny') or router.endswith('-internal-deny-v2')):
            fail(f'{svc} : routeur {router} : préfixe insensible à la casse réservé aux routeurs -internal-deny(-v2)')
            continue
        mws = a.edge_routers.get((svc, router), {}).get('mws', [])
        if not mws or mws[0] != f'{name}-internal-deny':
            fail(f'{svc} : routeur {router} : premier middleware {name}-internal-deny exigé')
        elif not deny_ok:
            fail(f'{svc} : middleware {name}-internal-deny : réécriture ^.* → /api/v1/internal-refuse exigée, sans autre option')
    if name == 'raijin':
        targets = {f'{name}-{t}' for t in EDGE_TARGETS}
        for (svc, router), r in sorted(a.edge_routers.items()):
            if r.get('service') not in targets:
                continue
            if not any(mw in a.edge_mws for mw in r.get('mws', [])):
                fail(f'{svc} : routeur {router} vers {r["service"]} sans en-tête X-Raijin-Edge (docs/SECURITY.md §17)')
            if not a.edge_env.get(svc):
                fail(f'{svc} : EDGE_SHARED_SECRET absent ou invalide dans l\'environnement du conteneur (docs/SECURITY.md §17)')
    finish('compose')


def cmd_thirdparty(path):
    cfg = json.load(open(path))
    for s in (cfg.get('services') or {}).values():
        image = str(s.get('image', ''))
        if THIRD_PARTY.match(image):
            print(image)


# --- oidc ---------------------------------------------------------------------------------------------
SHA256_DIGEST_INFO = bytes.fromhex('3031300d060960864801650304020105000420')


def b64u(s):
    return base64.urlsafe_b64decode(s + '=' * (-len(s) % 4))


def cmd_oidc(argv):
    p = argparse.ArgumentParser(prog='deploy_policy.py oidc')
    p.add_argument('token')
    for opt in ('--jwks', '--repo', '--sha'):
        p.add_argument(opt, required=True)
    # --aud absent : pré-contrôle AVANT réception de l'archive (signature, émetteur, branche, commit, expiration) ;
    # l'audience (empreinte de l'archive) est vérifiée ensuite.
    p.add_argument('--aud')
    a = p.parse_args(argv)
    try:
        h64, p64, s64 = a.token.split('.')
        header, claims, sig = json.loads(b64u(h64)), json.loads(b64u(p64)), b64u(s64)
    except ValueError:
        fail('jeton illisible')
        return finish('oidc')
    if header.get('alg') != 'RS256':
        fail('algorithme du jeton refusé (RS256 attendu)')
        return finish('oidc')
    keys = [k for k in (json.load(open(a.jwks)).get('keys') or []) if k.get('kid') == header.get('kid') and k.get('kty') == 'RSA']
    if not keys:
        fail('clé de signature GitHub introuvable (kid)')
        return finish('oidc')
    n = int.from_bytes(b64u(keys[0]['n']), 'big')
    e = int.from_bytes(b64u(keys[0]['e']), 'big')
    k = (n.bit_length() + 7) // 8
    s = int.from_bytes(sig, 'big')
    if len(sig) != k or s >= n:
        fail('signature invalide')
        return finish('oidc')
    em = pow(s, e, n).to_bytes(k, 'big')
    t = SHA256_DIGEST_INFO + hashlib.sha256(f'{h64}.{p64}'.encode()).digest()
    expected = b'\x00\x01' + b'\xff' * (k - len(t) - 3) + b'\x00' + t
    if not hmac.compare_digest(em, expected):
        fail('signature invalide')
        return finish('oidc')
    now = time.time()
    want = {
        'iss': 'https://token.actions.githubusercontent.com',
        'aud': a.aud,
        'repository': a.repo,
        'ref': 'refs/heads/main',
        'workflow_ref': f'{a.repo}/.github/workflows/deploy.yml@refs/heads/main',
        'sha': a.sha,
    }
    if a.aud is None:
        want.pop('aud')
    elif not str(claims.get('aud', '')).startswith('raijin-depot-prod:'):
        fail('audience inattendue')
    for key, value in want.items():
        got = claims.get(key)
        if (got if isinstance(got, str) else json.dumps(got)) != value:
            fail(f'revendication {key} inattendue')
    if not (isinstance(claims.get('exp'), (int, float)) and claims['exp'] > now - 60):
        fail('jeton expiré')
    if not (isinstance(claims.get('iat'), (int, float)) and claims['iat'] < now + 300):
        fail('jeton émis dans le futur')
    if not errors:
        print(json.dumps({'run_id': claims.get('run_id'), 'workflow_ref': claims.get('workflow_ref'),
                          'event_name': claims.get('event_name'), 'iat': claims.get('iat')}))
    finish('oidc')


# --- traefik-exposure ---------------------------------------------------------------------------------
# Le secret EDGE_SHARED_SECRET est posé par Traefik (customRequestHeaders.X-Raijin-Edge, labels de la prod) : il est
# donc EN CLAIR dans la configuration dynamique de Traefik. Il fuit si Traefik expose son API sans protection
# (--api.insecure : port 8080 joignable depuis tout conteneur d'un réseau de Traefik, dev compris en option B), journalise
# sa configuration (--log.level=DEBUG/TRACE) ou garde les en-têtes dans ses journaux d'accès. Lecture seule : arguments,
# variables TRAEFIK_*, fichier de configuration statique monté (lu sur l'hôte), labels des routeurs vers api@internal.
# Rien n'est jamais affiché d'autre que des NOMS (les variables de Traefik contiennent des clés de l'hébergeur DNS).
TRAEFIK_TRUE = ('', 'true', '1', 'yes', 'on')
TRAEFIK_DEFAULT_FILES = ('/etc/traefik/traefik.yml', '/etc/traefik/traefik.yaml', '/etc/traefik/traefik.toml',
                         '/traefik.yml', '/traefik.yaml', '/traefik.toml')
TRAEFIK_FIX = {
    'api-insecure': ('API de Traefik sans protection (api.insecure) : la configuration, en-tête X-Raijin-Edge compris, '
                     'est lisible depuis tout conteneur relié à Traefik (port 8080)',
                     'retirer --api.insecure (ou TRAEFIK_API_INSECURE / api.insecure du fichier) ; si le tableau de '
                     'bord sert, le publier par un routeur vers api@internal protégé (basicAuth + liste d\'IP)'),
    'log-debug': ('journal de Traefik en DEBUG/TRACE : la configuration dynamique (en-têtes compris) est journalisée',
                  'remettre --log.level=INFO (ou WARN / ERROR), puis effacer les journaux déjà écrits'),
    'accesslog-keep': ('journal d\'accès de Traefik qui conserve les en-têtes (headers.defaultMode=keep ou '
                       'names.X-Raijin-Edge=keep)',
                       'remettre accesslog.fields.headers.defaultMode à drop (défaut) et X-Raijin-Edge à drop ou '
                       'redact, puis effacer les journaux d\'accès déjà écrits'),
    'api-router': ('routeur Docker vers api@internal SANS middleware (API de Traefik publiée sans authentification)',
                   'ajouter un middleware basicAuth ou forwardAuth (et une liste d\'IP) à ce routeur, ou le retirer'),
}


def _traefik_flat_cli(args):
    out, i = {}, 0
    args = [a for a in (args or []) if isinstance(a, str)]
    while i < len(args):
        a = args[i]
        i += 1
        if not a.startswith('--'):
            continue
        key, eq, val = a[2:].partition('=')
        if not eq:
            # « --log.level DEBUG » : valeur dans l'argument suivant ; « --api.insecure » seul = vrai.
            if i < len(args) and not args[i].startswith('-'):
                val = args[i]
                i += 1
            else:
                val = 'true'
        out[key.strip().lower()] = val
    return out


def _traefik_flat_env(env):
    out = {}
    for item in env or []:
        if not isinstance(item, str) or '=' not in item:
            continue
        key, val = item.split('=', 1)
        if key.upper().startswith('TRAEFIK_') and key.upper() != 'TRAEFIK_':
            out[key[8:].lower().replace('_', '.')] = val
    return out


def _traefik_flat_tree(node, prefix, out):
    if isinstance(node, dict):
        if prefix:
            out.setdefault(prefix, '')
        for k, v in node.items():
            _traefik_flat_tree(v, f'{prefix}.{str(k).lower()}' if prefix else str(k).lower(), out)
    elif isinstance(node, list):
        out.setdefault(prefix, '')
    elif prefix:
        out[prefix] = '' if node is None else (str(node).lower() if isinstance(node, bool) else str(node))


def _traefik_flat_yaml(text):
    try:
        import yaml  # python3-yaml (installé par infra/vps-setup.sh) ; sinon lecture simplifiée ci-dessous
        out = {}
        _traefik_flat_tree(yaml.safe_load(text) or {}, '', out)
        return out
    except ImportError:
        pass
    out, stack = {}, []
    for raw in text.splitlines():
        s = raw.strip()
        if not s or s.startswith('#') or s.startswith('-'):
            continue
        m = re.match(r'^(\s*)([^:#\s][^:#]*?)\s*:(?:\s+(.*))?$', raw.split(' #', 1)[0].rstrip())
        if not m:
            continue
        indent, key, val = len(m.group(1)), m.group(2).strip('\'"').lower(), (m.group(3) or '').strip().strip('\'"')
        while stack and stack[-1][0] >= indent:
            stack.pop()
        path = '.'.join([k for _, k in stack] + [key])
        out[path] = val
        if not val:
            stack.append((indent, key))
    return out


def _traefik_flat_toml(text):
    try:
        import tomllib  # Python 3.11+
        out = {}
        _traefik_flat_tree(tomllib.loads(text), '', out)
        return out
    except ImportError:
        pass
    except ValueError:
        return {}
    out, section = {}, ''
    for raw in text.splitlines():
        s = raw.split('#', 1)[0].strip()
        if not s:
            continue
        m = re.fullmatch(r'\[+\s*([^\]]+?)\s*\]+', s)
        if m:
            section = m.group(1).strip().strip('"').lower()
            out.setdefault(section, '')
            continue
        if '=' in s:
            k, v = s.split('=', 1)
            k = k.strip().strip('"').lower()
            out[f'{section}.{k}' if section else k] = v.strip().strip('\'"')
    return out


def _traefik_check(flat, src, refus):
    def low(k):
        v = flat.get(k)
        return None if v is None else str(v).strip().lower()
    if low('api.insecure') in TRAEFIK_TRUE:
        refus.append(('api-insecure', src))
    if low('log.level') in ('debug', 'trace'):
        refus.append(('log-debug', src))
    keep = low('accesslog.fields.headers.defaultmode') == 'keep'
    for k, v in flat.items():
        if k.startswith('accesslog.fields.headers.names.') and k[31:] == 'x-raijin-edge' and str(v).lower() == 'keep':
            keep = True
    if keep:
        refus.append(('accesslog-keep', src))
    api = low('api')
    return (api is not None and api not in ('false', '0', 'no', 'off')) or any(k.startswith('api.') for k in flat)


def _traefik_host_path(path, mounts):
    best = None
    for m in mounts or []:
        d = (m.get('Destination') or '').rstrip('/') or '/'
        if (path == d or path.startswith(d.rstrip('/') + '/')) and m.get('Source'):
            if best is None or len(d) > len(best[0]):
                best = (d, m['Source'])
    if best is None:
        return None
    rest = path[len(best[0]):].lstrip('/') if best[0] != '/' else path.lstrip('/')
    return os.path.join(best[1], rest) if rest else best[1]


def cmd_traefik_exposure(argv):
    # traefik-exposure <conteneur> : lit `docker inspect` (lecture seule) ; traefik-exposure - : JSON sur l'entrée
    # ({"inspect": <docker inspect>, "labels": [<labels de chaque conteneur>]}, tests). Code 3 = exposition trouvée.
    import subprocess
    if len(argv) != 1:
        print('usage : deploy_policy.py traefik-exposure <conteneur>|-', file=sys.stderr)
        sys.exit(2)
    if argv[0] == '-':
        data = json.load(sys.stdin)
        inspect, labels_list = data.get('inspect'), data.get('labels') or []
    else:
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}', argv[0]):
            print('traefik-exposure : nom de conteneur invalide', file=sys.stderr)
            sys.exit(2)
        def docker(*a):
            return subprocess.run(['docker', *a], check=True, capture_output=True, text=True, timeout=60).stdout
        inspect = json.loads(docker('inspect', '--type', 'container', argv[0]))
        ids = docker('ps', '-q').split()
        labels_list = [json.loads(line) for line in (docker('inspect', '-f', '{{json .Config.Labels}}', *ids)
                                                    if ids else '').splitlines() if line.strip()]
    if isinstance(inspect, list):
        inspect = inspect[0] if inspect else {}
    inspect = inspect or {}
    cfg = inspect.get('Config') or {}
    args = list(inspect.get('Args') or [])
    # L'entrée de l'image (« traefik ») peut porter les arguments dans Config.Cmd ou Config.Entrypoint.
    for extra in (cfg.get('Entrypoint') or [], cfg.get('Cmd') or []):
        args += [a for a in extra if isinstance(a, str) and a not in args]
    refus, infos, api_on = [], [], False
    cli = _traefik_flat_cli(args)
    api_on |= _traefik_check(cli, 'arguments de commande', refus)
    env = _traefik_flat_env(cfg.get('Env'))
    api_on |= _traefik_check(env, 'variables TRAEFIK_*', refus)
    explicit = cli.get('configfile') or env.get('configfile')
    files = [explicit] if explicit else list(TRAEFIK_DEFAULT_FILES)
    seen_file = False
    for path in files:
        path = path if path.startswith('/') else os.path.join(cfg.get('WorkingDir') or '/', path)
        host = _traefik_host_path(os.path.normpath(path), inspect.get('Mounts'))
        if not host or not os.path.isfile(host):
            continue
        seen_file = True
        try:
            with open(host, 'r', encoding='utf-8', errors='replace') as fh:
                text = fh.read(1024 ** 2)
        except OSError:
            infos.append(f'fichier de configuration statique {path} illisible : vérifie-le à la main')
            continue
        flat = _traefik_flat_toml(text) if path.endswith('.toml') else _traefik_flat_yaml(text)
        api_on |= _traefik_check(flat, f'fichier {path}', refus)
    if explicit and not seen_file:
        infos.append(f'fichier de configuration statique {explicit} non trouvé parmi les montages : vérifie-le à la main')
    elif not seen_file and not cli and not env:
        infos.append('aucun argument ni fichier de configuration statique monté : si l\'image contient une '
                     'configuration, vérifie api.insecure, log.level et accessLog.fields.headers à la main')
    routers = {}
    for labels in labels_list:
        low = {str(k).lower(): str(v) for k, v in (labels or {}).items()}
        for k, v in low.items():
            m = re.fullmatch(r'traefik\.http\.routers\.([^.]+)\.service', k)
            if m and v.strip().lower() == 'api@internal':
                routers[m.group(1)] = bool(low.get(f'traefik.http.routers.{m.group(1)}.middlewares', '').strip())
    if api_on and not any(code == 'api-insecure' for code, _ in refus):
        bad = sorted(r for r, protected in routers.items() if not protected)
        if bad:
            refus.append(('api-router', 'labels : ' + ', '.join(re.sub(r'[^A-Za-z0-9_@-]', '?', r)[:60] for r in bad[:5])))
        elif routers:
            infos.append('API de Traefik publiée par un routeur avec middleware : vérifie que c\'est une '
                         'authentification (basicAuth / forwardAuth)')
        else:
            infos.append('API de Traefik activée sans routeur Docker vers api@internal : si la configuration '
                         'dynamique (fichiers) en définit un, vérifie qu\'il est protégé')
    for code, src in refus:
        what, fix = TRAEFIK_FIX[code]
        print(f'REFUS\t{what} ({src}). À changer côté Traefik : {fix}.')
    for msg in infos:
        print(f'INFO\t{msg}.')
    sys.exit(3 if refus else 0)


def main(argv):
    if argv and argv[0] == 'traefik-exposure':
        return cmd_traefik_exposure(argv[1:])
    if len(argv) == 3 and argv[0] == 'bundle':
        return cmd_bundle(argv[1], argv[2])
    if len(argv) in (4, 5) and argv[0] == 'images':
        return cmd_images(argv[1], argv[2], argv[3], argv[4] if len(argv) == 5 else None)
    if len(argv) == 2 and argv[0] == 'loaded':
        return cmd_loaded(argv[1])
    if len(argv) == 5 and argv[0] == 'copyin':
        return cmd_copyin(argv[1], argv[2], argv[3], argv[4])
    if len(argv) == 2 and argv[0] == 'yamlcheck':
        return cmd_yamlcheck(argv[1])
    if len(argv) == 2 and argv[0] == 'envfiles':
        return cmd_envfiles(argv[1])
    if len(argv) == 3 and argv[0] == 'resolve':
        return cmd_resolve(argv[1], argv[2])
    if argv and argv[0] == 'compose':
        return cmd_compose(argv[1:])
    if len(argv) == 2 and argv[0] == 'thirdparty':
        return cmd_thirdparty(argv[1])
    if argv and argv[0] == 'oidc':
        return cmd_oidc(argv[1:])
    print('usage : deploy_policy.py bundle|images|envfiles|resolve|compose|thirdparty|oidc|traefik-exposure …', file=sys.stderr)
    sys.exit(2)


if __name__ == '__main__':
    main(sys.argv[1:])
