# 🚛 TRANS-FLOTTE — Comptabilité Chauffeurs & Maintenance de Flotte (10 Camions)

Application web de gestion comptable des chauffeurs et de suivi rigoureux des coûts de maintenance et de carburant pour une entreprise de transport routier exploitant une flotte de 10 camions.

Conçue avec une interface moderne inspirée des applications Fintech, 100% en Français, entièrement réactive (les tableaux se transforment en cartes empilées sur smartphone pour une saisie rapide à une main sur le terrain) avec basculement automatique du mode sombre / clair.

---

## Nouveautés v4.35 : suivi des chauffeurs par lien WhatsApp

**Appli « Suivi » du superadmin : `/suivi`** (à installer sur le téléphone : Chrome → « Installer l'application » ; iPhone : Partager → « Sur l'écran d'accueil »), puis « 🔔 Activer ».

1. **L'agent au port enregistre la sortie** (nouveaux champs : **Ville du client** et **Marchandise**). Le superadmin reçoit une notification. Dans « À faire » :
   - **Envoyer au chauffeur** : WhatsApp s'ouvre directement sur la conversation du chauffeur (numéro de sa fiche), avec son lien personnel ;
   - **Partager au groupe** : WhatsApp s'ouvre avec le rapport complet (client, ville, marchandise, BL, conteneur, camion, chauffeur, sortie, franchise), **sans le lien** ; choisissez le groupe.
2. **Le chauffeur ouvre son lien** (rien à installer, pas de mot de passe) : un seul gros bouton à la fois — Je pars livrer → Je suis chez le client → Conteneur déchargé → Je ramène le vide → Vide rendu. Pour terminer : **3 photos obligatoires** (EIR sortie du plein, EIR retour du vide, bon de livraison). Vibration + « C'est noté » ; « Je me suis trompé » pendant 5 minutes ; sans réseau, l'étape part au retour du réseau.
3. **Chaque confirmation du chauffeur** → notification + rapport prêt à partager au groupe.
4. **Points de contrôle automatiques selon la destination** : « devrait être déchargé » puis « le vide devrait être restitué ». Au 2ᵉ contrôle, choisissez **qui ramène le vide** et ses **frais de route** (enregistrés en avance sur son compte ; le retour n'a pas de recette) : il reçoit son propre lien.
5. **Retard** (étape non faite à l'heure + tolérance de 2 h ; 3 h pour « en route ») → le superadmin **doit saisir le motif** (liste + précision). Onglet « Retards » : motifs à saisir, retards par chauffeur et par motif.
6. **Délais par destination** (Réglages) : Douala 8 h / 12 h, Edéa et Littoral proche 12 h / 15 h, Nkongsamba 16 h / 18 h, Kribi 18 h / 20 h, Yaoundé 20 h / 20 h, Ouest 24 h / 24 h, Nord-Ouest, Sud et Est 30 h / 30 h, Grand Nord et corridors 96 h / 96 h, autres 15 h / 18 h (déchargé après la sortie / rendu après le déchargement). La zone est reconnue par la ville du client, sinon par la destination.
7. La nuit (22 h – 6 h), les notifications attendent : un seul résumé à 6 h.
8. **Bureau** : la fiche conteneur (Détention) montre marchandise, ville, chauffeur du retour, les 3 photos et les motifs de retard ; bouton « Appli Suivi (téléphone) ».

Pensez à **renseigner le numéro de téléphone de chaque chauffeur** dans sa fiche : c'est lui qui permet d'ouvrir directement sa conversation WhatsApp.

## Nouveautés v4.34 : mise en service de la détention et assistant IA

- **Détention comptée à partir du 01/12/2026** (réglable dans Détention → Compagnies et franchises → « Détention comptée à partir du »). Un conteneur sorti avant cette date dont la franchise était déjà finie ne compte la détention qu'à partir de ce jour-là ; la vraie date limite reste affichée, avec « compté depuis le 1 déc. ».
- **Actions groupées** : cases à cocher dans la liste, puis :
  - « Marquer comme rendus » : soit « rendus avant la mise en service, date inconnue » (aucune détention comptée), soit à une date précise ; motif obligatoire, EIR facultatif. Réservé au rattrapage : pour les nouveaux retours, la photo de l'EIR reste obligatoire.
  - « Compagnie… » : attribuer la compagnie maritime à plusieurs conteneurs.
  - « Franchise… » : même franchise négociée pour plusieurs conteneurs (motif obligatoire).
  - Bouton « Sélectionner ces conteneurs » pour prendre d'un coup toutes les sorties d'avant la mise en service.
- **Compagnie reconnue par le BL** : nouvelle colonne « Début du BL » par compagnie (MEDU = MSC déjà rempli). Indispensable pour les conteneurs de sociétés de location (TIIU, TCNU, UETU, MSNU…). En enregistrant un préfixe, les conteneurs en cours sans compagnie sont mis à jour.
- **Alerte** si la franchise par défaut est très courte (moins de 3 jours).
- **Assistant IA** :
  - plus de liste de modèles figée : l'application demande à Google les modèles autorisés pour la clé, choisit le meilleur et passe au suivant si l'un est refusé ou a épuisé son quota gratuit ;
  - bouton **Diagnostic** (roue dentée de l'assistant) : clé enregistrée, accès à Google, modèles disponibles, vraie réponse, avec pour chaque étape ce qui ne va pas et quoi faire ;
  - messages d'erreur clairs (clé refusée, quota du jour épuisé, région non autorisée, serveur sans accès à Google) et bouton « Lancer le diagnostic » sous l'erreur pour le superadmin.

## Nouveautés v4.33 : détention conteneurs

**Le compteur démarre quand l'agent au port enregistre la sortie sur sa fiche.** Date de sortie = date de la fiche = jour 1 de franchise. Le bureau n'a rien à faire pour lancer le compteur ; l'import en voyage rattache seulement le voyage au conteneur.

- **Premier réglage (bureau)** : Détention → « Compagnies et franchises ». Pour chaque compagnie : jours de franchise 20'/40', tarif de détention par jour, dépôts de retour, préfixes des conteneurs (MSCU → MSC…). Valeurs par défaut : 10 jours de franchise, alerte 2 jours avant. Les tarifs sont vides au départ : tant qu'ils ne sont pas saisis, le coût estimé reste à 0.
- **Appli de l'agent** :
  - la compagnie est reconnue automatiquement à partir du numéro de conteneur ; le formulaire affiche la franchise et la date limite avant même l'enregistrement ;
  - chaque sortie affiche son compteur (J-5, dernier jour, + 2 jours de détention) ;
  - nouvel onglet **Conteneurs** : en retard, aujourd'hui, bientôt, tous dehors, rendus ; étapes « chez le client », « déchargé », « vide en retour » ;
  - **« Vide restitué »** : photo de l'EIR **obligatoire**, numéro d'EIR, dépôt, date. Sans EIR, le compteur continue.
- **Bureau** : menu **Détention** avec badge, compteurs cliquables, liste triée par urgence, fiche complète de chaque conteneur (parcours, photo de l'EIR, historique), franchise négociée (motif obligatoire), facture réelle, responsable du retard, refacturation client, **retenue sur le compte du chauffeur** (crée une avance à rembourser), rapport par client / chauffeur / compagnie / mois, temps de déchargement par client, exports Excel.
- **Notifications** (bureau + agent qui a saisi la sortie) : 2 jours avant la fin de franchise, le dernier jour, puis chaque jour de détention ; résumé chaque matin à 7 h au bureau. Jamais la nuit (7 h – 20 h).
- **Règles automatiques** : ligne rejetée → suivi annulé (reprend si la ligne est remise en attente) ; ligne supprimée → suivi supprimé ; date de fiche corrigée → date de sortie corrigée ; changement de franchise d'une compagnie → conteneurs en cours recalculés (sauf franchise négociée).
- **Installation** : à la première mise en route, les sorties avec conteneur des 30 derniers jours sont mises en suivi. Le superadmin clôture celles déjà rendues avec « Clôture sans photo… » (motif obligatoire).
- **Photos EIR** : rangées dans `data/eir/`, à côté de la base, donc sur le volume persistant : elles survivent aux redéploiements. Elles ne s'affichent qu'aux utilisateurs connectés.
- **Assistant IA** : il connaît les tables `containers` et `shipping_lines` (« quels conteneurs expirent cette semaine ? »).

## Nouveautés v4.32 : application de l'agent au port

**Important : le site doit être servi en HTTPS** (c'est le cas avec Coolify et un nom de domaine). Sans HTTPS, les téléphones refusent l'installation et les notifications.

- **Installation obligatoire** : ouverte dans le navigateur, `/port` affiche seulement les étapes d'installation (bouton « Installer » sur Android/Chrome, instructions Safari sur iPhone). L'appli ne fonctionne qu'une fois ouverte depuis l'icône de l'écran d'accueil.
- **Notifications obligatoires** : après la connexion, l'agent doit autoriser les notifications. Tant qu'elles sont refusées, l'appli reste bloquée et lui explique comment les réactiver. Les iPhone doivent être sous iOS 16.4 ou plus récent.
- **Profil sur le compte** : dans Administration, un compte `agent_port` porte le nom complet, le téléphone et le port habituel. L'appli les reprend : l'agent ouvre sa journée d'un seul geste, sans rien ressaisir.
- **Frais de route au lieu du carburant** : l'agent note les frais de route et l'avance. Au bureau, les frais de route sont repris dans le voyage ; le carburant, la pesée et la recette sont saisis par le bureau.
- **Statut exact** : une fiche affiche « Validée », « Validée avec rejets (x enregistrées, y rejetées) », « Rejetée » ou « À corriger », jamais « Validée » si des lignes ont été rejetées.
- **Renvoyer pour correction** : sur chaque ligne, le bureau peut rejeter (définitif) ou renvoyer pour correction avec un motif. L'agent est notifié, corrige la ligne sur son téléphone (même si la fiche est déjà envoyée), et la ligne revient au bureau automatiquement. Le bureau peut aussi renvoyer toute la fiche avec un motif.
- **Notifications envoyées** :
  - à l'agent : fiche ou ligne à corriger, ligne rejetée, résultat de la fiche avec les chiffres exacts, rappel à 18 h si la fiche du jour n'est pas envoyée ;
  - au bureau (bouton « Activer les notifications » dans Sorties port) : nouvelle fiche reçue, ligne corrigée par l'agent.
- **Appli** : onglets Aujourd'hui, Historique et Profil ; camions en tuiles avec le chauffeur habituel choisi d'office ; recherche de chauffeur ; **scanner du numéro de conteneur** par l'appareil photo, avec contrôle ISO ; clients, destinations et montants récents proposés en un geste ; vibrations de confirmation ; fonctionnement hors ligne ; raccourci « Ajouter un camion » par appui long sur l'icône.

## Nouveautés v4.31

### 1. Sorties port : l'agent au port saisit sur son téléphone
- Application mobile à l'adresse **`/port`** (installable : menu du navigateur → « Ajouter à l'écran d'accueil »).
- Créer un compte au rôle **`agent_port`** dans Administration. Ce rôle ne voit QUE ses fiches de sortie port : aucune donnée comptable.
- Une ligne = un camion sorti : heure, camion (YM-TRANSIT ou externe), chauffeur au volant, conteneur (contrôle ISO 6346 du numéro), taille 20'/40', BL, client, destination, carburant, avance.
- **Sans réseau**, les saisies restent sur le téléphone et partent automatiquement au retour du réseau (sans doublon).
- Le soir, l'agent touche « Envoyer » : la fiche arrive au bureau (onglet **Sorties port**, avec un badge).
- Le bureau vérifie chaque ligne (alertes : conteneur douteux ou déjà en voyage, camion inconnu, échange…), saisit la recette, la pesée et les frais de route, puis **importe** :
  - camion YM-TRANSIT → un **voyage** au compte du chauffeur qui conduisait, avec l'**avance** enregistrée dans « Avances & Dettes » ;
  - transporteur externe → un **voyage sous-traité** (le sous-traitant est créé s'il n'existe pas).
- PDF / impression de chaque fiche (même présentation que la fiche papier). Bouton « Saisir une fiche papier » pour les fiches remplies à la main.
- Supprimer un voyage importé remet la ligne « à importer » ; le superadmin peut aussi annuler un import.

### 2. Échanges camion / chauffeur
- Onglet **Échanges camions** : qui conduit quel camion à une date donnée, déclaration d'un échange (maladie, panne, congé…) avec date de fin facultative, historique.
- Chaque voyage enregistre le **chauffeur habituel** du camion et le drapeau **échange**. Le formulaire voyage propose automatiquement le bon chauffeur et prévient en cas d'échange.
- **Comptabilité corrigée** : une dépense camion sans chauffeur (entretien, carburant station, péage…) est imputée au chauffeur qui conduisait réellement ce jour-là (échange déclaré → voyage du jour → chauffeur habituel). Avant, elle allait toujours au chauffeur habituel.
- Dossier chauffeur : bloc « Échanges de camion sur la période ». Fiche camion : tableau « Qui a conduit ce camion ».

### 3. Assistant IA (français / anglais)
- Bouton **Assistant** en bas à droite (raccourci **Ctrl K**), dictée vocale sur navigateur compatible.
- Exemples : « combien de voyages a fait Eric cette semaine ? », « quel camion a rapporté le plus ce mois ? », « how many containers last week? ».
- Fonctionne avec **Google Gemini (gratuit)** : le superadmin colle sa clé dans les réglages de l'assistant (ou variable `GEMINI_API_KEY`). Bouton « Enregistrer et tester » : si le modèle choisi est refusé par Google, l'assistant bascule tout seul sur un modèle autorisé.
- Sécurité : l'assistant ne fait que **lire**, sur une connexion SQLite ouverte en lecture seule ; les tables utilisateurs et journal lui sont interdites. Chaque réponse est calculée sur les vraies données (tableau et export Excel disponibles).

---

## 🚀 Architecture & Stack Technique

- **Backend** : Node.js (v22+) + Express
- **Stockage de données** : Fichier unique SQLite stocké dans le dossier `/data/flotte.db` via `better-sqlite3` (avec repli automatique sur le moteur natif `node:sqlite`). Aucun serveur de base de données externe requis !
- **Frontend** : Page HTML unique réactive avec JavaScript Vanilla pur (sans React, sans étape de build complexe), communiquant via une API REST JSON sécurisée.
- **Authentification** : Cookie de session signé `HttpOnly` avec écran de connexion sécurisé.
- **Déploiement** : Prêt pour **Coolify** (PaaS auto-hébergé) ou Docker standard grâce au `Dockerfile` inclus.

---

## 📋 Modèle de Données & Fonctionnalités

1. **Chauffeurs (Salariés & Sous-traitants)** :
   - Gestion de la liste avec **édition directement en ligne (inline)** sans dialogue intrusif `prompt()`.
   - Nom, camion assigné (TR-01 à TR-10), statut sous-traitant/salarié, indicateur actif/inactif, téléphone.
   - **Compte individuel détaillé** :
     - Nombre de voyages sur une plage de dates sélectionnable.
     - Total des recettes perçues (FCFA).
     - Total dépensé en carburant (FCFA et litres).
     - Total dépensé en réparations & entretiens sur le(s) camion(s) conduit(s).
     - Total des **autres dépenses** (péage, amende, assurance, parking, douane, etc.).
     - **Solde Net** mis en évidence : `Recettes - Carburant - Entretien - Autres Dépenses`.
     - Flux chronologique unifié de toutes les opérations.
     - **Analyse graphique** : évolution mensuelle recettes vs dépenses, et répartition des coûts par catégorie.
     - Export CSV individuel du relevé de compte.
     - **Export PDF** du relevé de compte (bouton "Exporter en PDF", utilise l'impression du navigateur — fonctionne sur ordinateur comme sur mobile, sans dépendance externe).

2. **Tableau de Bord Entreprise (Dashboard)** :
   - Indicateurs clés : Recettes totales, Carburant total, Entretien total, Autres Dépenses, Bénéfice Net de la flotte et Marge opérationnelle.
   - Graphique interactif mensuel (Recettes vs Charges vs Solde Net).
   - Tableau comparatif des 10 camions avec décomposition des coûts et bénéfice par véhicule.

3. **Camions & Entretien (10 Camions)** :
   - Ajout et modification de camions directement depuis l'interface (bouton "+ Ajouter un camion").
   - Fiche d'identité par camion (code, modèle, immatriculation, kilométrage compteur, chauffeur habituel, statut).
   - Coût total de possession (TCO) et historique complet de toutes les réparations par camion.
   - Répartition des coûts par type d'intervention (Vidange, Freins, Pneus, Révision, Panne, etc.).

4. **Voyages (Trips)** :
   - Enregistrement des trajets (chauffeur, camion, date, itinéraire, marchandise, N° BL, N° Conteneur, montant reçu en FCFA, notes).

5. **Carburant (Fuel)** :
   - Saisie des pleins (chauffeur, camion, date, litres, montant payé en FCFA, station/lieu, kilométrage).
   - Mise à jour automatique du kilométrage du camion.

6. **Entretien & Réparations** :
   - Enregistrement des interventions d'atelier (camion, chauffeur, date, type sélectionnable ou personnalisé, description des pièces et travaux, garage, montant en FCFA, kilométrage).

7. **Autres Dépenses** (péage, amende, assurance, parking, douane, chargement, ou catégorie personnalisée) :
   - Permet d'enregistrer toute dépense liée à un chauffeur ou un camion qui n'est ni carburant ni entretien atelier, avec date, description et montant.
   - Incluses automatiquement dans le solde net du chauffeur et dans le tableau de bord entreprise.

8. **Filtres de dates & Exports** :
   - Préréglages rapides : *Cette semaine*, *Ce mois-ci*, *7 derniers jours*, *30 derniers jours*, *Tout afficher*.
   - Sélecteurs personnalisés *Du / Au*.
   - Export CSV compatible Microsoft Excel (encodage UTF-8 BOM et séparateur point-virgule `;`).
   - Export PDF du relevé de compte chauffeur (via impression navigateur).

---

## ⚙️ Variables d'Environnement

Configurez les variables suivantes dans votre fichier `.env` ou dans l'interface de Coolify :

> ⚠️ **Changez `AUTH_PASSWORD` et `SESSION_SECRET` avant tout déploiement accessible publiquement.** Les valeurs par défaut ne sont là que pour un premier test local.

| Variable | Description | Valeur par défaut |
| :--- | :--- | :--- |
| `AUTH_USERNAME` | Nom d'utilisateur administrateur | `admin` |
| `AUTH_PASSWORD` | Mot de passe de connexion | `changeme123` |
| `SESSION_SECRET` | Clé secrète pour signer le cookie HttpOnly | `changez-ce-secret-en-production` |
| `DATABASE_PATH` | Emplacement du fichier SQLite | `./data/flotte.db` |
| `PORT` | Port d'écoute du serveur web | `3000` |

---

## 💻 Démarrage Local

### Prérequis
- Node.js version 18 ou plus récente

### Installation
```bash
# 1. Cloner le dépôt
git clone <url-du-repo>
cd gestion-flotte-chauffeurs

# 2. Installer les dépendances
npm install

# 3. Copier les variables d'environnement
cp .env.example .env

# 4. Lancer le serveur de développement
npm run dev
```

Ouvrez ensuite votre navigateur sur : **`http://localhost:3000`**  
Connectez-vous avec les identifiants par défaut : **`admin`** / **`changeme123`** (ou ceux que vous avez définis dans `.env`).

> La base de données démarre **complètement vide** — aucune donnée de démonstration. Ajoutez vos vrais camions et chauffeurs depuis l'application elle-même.

---

## 📤 Mettre le code sur GitHub

```bash
cd gestion-flotte-chauffeurs
git init
git add .
git commit -m "Version initiale"
git branch -M main
git remote add origin https://github.com/<votre-nom>/<votre-repo>.git
git push -u origin main
```

(Créez d'abord un dépôt vide sur GitHub — sans README ni .gitignore, puisque le projet en a déjà — puis lancez les commandes ci-dessus.)

---

## 🐳 Déploiement sur Coolify (PaaS Auto-hébergé)

Coolify permet de déployer l'application en quelques secondes directement depuis un dépôt GitHub.

### Étape 1 : Créer une nouvelle application dans Coolify
1. Dans votre instance Coolify, cliquez sur **+ New Resource** > **Application**.
2. Sélectionnez **Public Repository** ou **Private Repository (GitHub App)** et collez l'URL de votre dépôt.
3. Choisissez la branche (ex: `main`).

### Étape 2 : Configuration du Build
- **Build Pack** : Sélectionnez **Dockerfile**.
- **Port d'écoute** : Renseignez `3000`.

### Étape 3 : ⚠️ Montage d'un Volume Persistant (CRITIQUE pour SQLite)
> **Important :** Pour que votre base de données SQLite ne soit pas effacée lors des redéploiements ou mises à jour de code, vous **DEVEZ** attacher un volume persistant au dossier `/app/data`.

1. Dans l'onglet **Storages / Persistent Storage** de votre application Coolify :
2. Ajoutez un nouveau stockage :
   - **Name** : `flotte_data`
   - **Destination Path** : `/app/data`
3. Sauvegardez la configuration.

### Étape 4 : Variables d'Environnement
Dans l'onglet **Environment Variables**, définissez vos identifiants personnalisés :
```env
AUTH_USERNAME=votre_identifiant
AUTH_PASSWORD=votre_mot_de_passe_securise
SESSION_SECRET=cle_secrete_aleatoire_tres_longue_12345
DATABASE_PATH=/app/data/flotte.db
PORT=3000
```

### Étape 5 : Déploiement
Cliquez sur **Deploy**. Coolify construira l'image Docker avec `better-sqlite3`, montera le volume persistant `/app/data` et démarrera le conteneur.

---

## 💾 Sauvegarde de la Base de Données

La base de données étant un unique fichier SQLite (`flotte.db`), vous pouvez la sauvegarder à tout moment par simple copie de fichier :
```bash
# Sauvegarde manuelle
cp /chemin/vers/data/flotte.db /chemin/vers/backup/flotte_$(date +%F).db
```
Ou en téléchargeant le fichier depuis le volume persistant de Coolify.
