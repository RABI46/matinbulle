# Matinbulle Android Implementation Plan

> Use Superpowers executing-plans, TDD and verification-before-completion.

- [x] Tester le format de réponse du réveil et la validation des sauvegardes avec Node, constater l'échec, puis intégrer le module JS au build Android.
- [x] Tester la limite d'origine locale, puis fermer la navigation et servir uniquement les ressources embarquées. Rediriger l'accès volontaire à GitHub vers le navigateur normal.
- [x] Brancher la réponse réelle du service Android et les sélecteurs de documents ; vérifier les annulations et la restauration avant remplacement.
- [x] Relancer les checks, assembler sans signer avec la clé publique, pousser une branche de correctifs seulement.
