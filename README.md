# Magichands CI – point journalier des ventes

Site pour les vendeuses et la gestionnaire de Magichands CI. Chaque vendeuse entre avec son code et saisit ses ventes ; la gestionnaire voit tout.

## Mettre en ligne (Cloudflare)

1. Sur dash.cloudflare.com, ouvrir **Workers & Pages**, puis **Create** et **Import a repository**.
2. Connecter GitHub et choisir `mon-premier-depot-`.
3. Comme branche de production, choisir `claude/sharp-brown-8rdvlq` (tant que le site n'est pas sur `main`). Garder les autres réglages proposés (commande de déploiement : `npx wrangler deploy`), puis lancer le déploiement. La base de données est créée automatiquement.
4. **Ouvrir tout de suite l'adresse du site** et créer l'accès gestionnaire : la première personne qui l'ouvre peut le créer.
5. Dans l'onglet **Équipe**, créer le code de chaque vendeuse.

## Installer sur les téléphones

Ouvrir l'adresse du site dans Chrome (Android) ou Safari (iPhone), puis appuyer sur **Installer l'application** en bas de la page d'accueil.

## Règles

- Une vendeuse voit seulement ses ventes. Elle les modifie le jour même ; ensuite elle change seulement la livraison et encaisse les restes.
- La gestionnaire voit et corrige tout. Les ventes supprimées restent visibles, barrées, hors des totaux.
- Un reste payé plus tard compte dans l'argent reçu du jour où il est payé.
- Cinq mauvais codes bloquent l'accès 15 minutes. Donner un nouveau code débloque.
- Code gestionnaire oublié : une autre personne avec l'accès gestion peut le changer. Il vaut mieux en créer deux.

## Développement

`npm install`, puis `npm run dev` (site local) ou `npm test` (règles d'accès et calculs).
