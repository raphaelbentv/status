// StatusCost — coût équivalent API des usages terminal (feature 16).
//
// Voir docs/superpowers/specs/2026-07-19-cout-equivalent-api-design.md.
//
// Deux couches, comme les autres modules :
//   — la logique pure ci-dessous (prix, parsing d'une ligne, filtrage temporel), testable ;
//   — le balayage incrémental des ~2900 fichiers de logs (voir .m), vérifié en exécutant.
//
// LE point de correctness : les deux fournisseurs comptent le cache à l'opposé. Claude sépare les
// compartiments (input hors cache + cache_read + cache_creation, disjoints). OpenAI inclut le
// cache dans input (cached_input est un sous-ensemble facturé au rabais). S'y tromper surcompte
// d'un facteur ~8 côté Claude.

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

typedef NS_ENUM(NSInteger, TMCostProvider) { TMCostProviderClaude, TMCostProviderOpenAI };

// Compteurs de tokens d'un message. La sémantique de `input`/`cacheRead` dépend du fournisseur :
//   — Claude  : `input` = entrée HORS cache ; `cacheRead`/`cacheWrite`/`cacheWrite1h` = compartiments
//               séparés. `cacheWrite` = écritures de cache 5 min ; `cacheWrite1h` = écritures 1 h,
//               facturées 2× l'input (contre 1,25× pour le 5 min) — distinction indispensable, ~70 %
//               des écritures réelles étant en 1 h.
//   — OpenAI  : `input` = entrée TOTALE (cache inclus) ; `cacheRead` = sous-ensemble mis en cache ;
//               `cacheWrite`/`cacheWrite1h` inutilisés (pas de notion côté OpenAI).
typedef struct { double input, output, cacheRead, cacheWrite, cacheWrite1h; } TMTokens;

// Prix par million de tokens, un par compartiment. `cacheWrite` = écriture 5 min ; `cacheWrite1h`
// = écriture 1 h (2× l'input).
typedef struct { double input, output, cacheRead, cacheWrite, cacheWrite1h; } TMPrices;

// Coût en dollars. Applique la bonne sémantique de cache selon `provider` — c'est ici que se joue
// la correctness. Claude somme les trois compartiments disjoints ; OpenAI facture (input − cache)
// au tarif plein puis le cache au tarif réduit, et ignore cacheWrite.
double TMCostForTokens(TMTokens tokens, TMPrices prices, TMCostProvider provider);

// Extrait les tokens d'un objet `usage` de Claude Code (~/.claude/projects/**/*.jsonl). nil si la
// ligne n'est pas un message chiffrable. `outModel` reçoit le modèle. Compartiments disjoints.
// Seulement l'exécutant : les itérations du conseiller passent par TMParseClaudeExtraIterations.
BOOL TMParseClaudeUsageLine(NSDictionary *line, TMTokens *outTokens, NSString * _Nullable * _Nullable outModel);

// Itérations d'une réponse Claude facturées à part (outil conseiller : `usage.iterations` de type
// autre que `message`, avec leur propre modèle). Les totaux haut niveau ne les comptent pas.
// Retourne @[ @{ @"model": nom (vide si absent), @"tokens": NSValue(TMTokens) } ].
NSArray<NSDictionary *> *TMParseClaudeExtraIterations(NSDictionary *line);

// Extrait les tokens d'un événement `token_count` de Codex (~/.codex/sessions/**/*.jsonl).
// Sémantique OpenAI : input total avec cached_input en sous-ensemble, reasoning compté en sortie.
BOOL TMParseCodexTokenCount(NSDictionary *info, TMTokens *outTokens, NSString * _Nullable * _Nullable outModel);

// Table de prix de référence, datée (tarif standard). Seul un suffixe de date est toléré après un
// identifiant connu : une version inconnue n'hérite jamais du tarif d'une autre. NO si le modèle n'a pas de tarif connu — l'appelant compte
// alors ses tokens à part sans jamais fabriquer un prix. `outHasPrice` distingue « prix nul »
// (impossible) de « modèle inconnu ».
BOOL TMPricesForModel(NSString *model, TMPrices *outPrices);

// Palier de service d'une requête : standard, rapide (usage.speed = "fast" côté Claude,
// service_tier "priority"/"fast" côté Codex) ou ultrarapide (service_tier "ultrafast", Codex).
typedef NS_ENUM(NSInteger, TMServiceTier) { TMServiceTierStandard, TMServiceTierFast, TMServiceTierUltrafast };
TMServiceTier TMServiceTierFromCodex(NSString *serviceTier);

// Tarif réellement applicable à UNE requête : le tarif de base du modèle, majoré selon la taille
// de la requête (Haiku 5.5 au-delà de 100 000 tokens de prompt, OpenAI au-delà de 272 000 tokens
// d'entrée) et selon le palier de service. `epoch` (instant de la requête) sert aux tarifs datés
// (promotion Ultrafast de GPT-6.2). `tokens` suit la sémantique du fournisseur. NO si le modèle est
// inconnu, ou s'il n'a pas de tarif publié pour ce palier.
BOOL TMPricesForRequest(NSString *model, TMCostProvider provider, TMTokens tokens, TMServiceTier tier,
                        NSTimeInterval epoch, TMPrices *outPrices);

// Tranches horaires d'un journal Claude Code / Codex (I/O). Une réponse Claude répétée sur
// plusieurs lignes n'est comptée qu'une fois ; Codex est chiffré requête par requête.
NSDictionary *TMScanClaudeLogFile(NSString *path);
NSDictionary *TMScanCodexLogFile(NSString *path);

// Même balayage Claude, mais une réponse déjà comptée par un autre journal est écartée. `owners`
// (empreinte de réponse → clé du journal qui la compte) est lu et complété. Retourne
// @{ @"buckets", @"ids": empreintes comptées ici, @"empty": aucune réponse, même recopiée }.
NSDictionary *TMScanClaudeLogData(NSData * _Nullable data, NSString *logKey, NSMutableDictionary<NSString *, NSString *> *owners);

// Somme des coûts des tranches horaires postérieures à `startEpoch`. Pure. Chaque tranche est un
// nid heure_epoch(chaîne) → modèle → @{ @"cost": prix, @"tokens": total } ; un modèle sans clé
// `cost` est non tarifé et ne contribue pas au total. Le coût d'une fenêtre = ce total depuis son
// début.
double TMCostSince(NSDictionary *buckets, NSTimeInterval startEpoch);

// Ventilation par modèle sur la fenêtre [startEpoch, ∞). Pure. Retourne une liste
// @[ @{ @"model": nom, @"cost": prix (absent si non tarifé), @"tokens": total,
//       @"unpricedTokens": tokens des requêtes sans tarif (absent si nul) } ], triée par coût
// décroissant, les modèles non tarifés (sans `cost`) en fin de liste.
NSArray<NSDictionary *> *TMModelBreakdownSince(NSDictionary *buckets, NSTimeInterval startEpoch);

// Balaye les logs terminal (Claude + Codex), de façon incrémentale : un cache token-usage.json
// (versionné) retient l'empreinte (taille+date) de chaque fichier déjà lu et ses tranches, seuls
// les fichiers nouveaux ou modifiés sont relus. I/O — vérifié en exécutant, pas en testant.
// Retourne @{ @"claude": @{ @"buckets": {...} }, @"codex": {...} } au format nid ci-dessus.
NSDictionary *TMScanTerminalCosts(void);

// Contenu brut d'un journal : .jsonl lu directement, .jsonl.zst (sessions Codex compressées)
// décompressé par l'outil `zstd` s'il est installé. nil si illisible.
NSData * _Nullable TMReadLogData(NSString *path);

// Clé stable d'un journal dans le cache : le chemin pour Claude ; pour Codex, le nom de la session
// sans .zst, pour qu'une session déplacée vers archived_sessions ou compressée reste la même.
NSString *TMLogKey(NSString *path, NSString *provider);

// Ajoute aux journaux lus (`scanned`, clé stable → entrée) ceux du cache qu'on n'a pas pu relire
// (disparus, compressés sans outil), tant qu'une de leurs heures tombe dans les 31 derniers jours.
// Pure. Un journal relu remplace toujours sa version mémorisée.
NSDictionary *TMRetainUnreadLogs(NSDictionary *scanned, NSDictionary *cached, NSTimeInterval now);

// Export CSV (lecture seule). `sources` : liste de @{ provider, account, source, buckets } (tranches
// horaires, comme ci-dessus) ou @{ …, daily } (jour UTC → dollars, comptes API). Retourne une ligne
// par source et par semaine ISO (UTC) entre sa première et sa dernière semaine chiffrées — les
// semaines sans coût y figurent à 0 —, triées par fournisseur, compte, semaine. Une source sans
// aucun coût ne produit rien. Ligne : @{ provider, account, week "2026-W44", cost, source }.
NSArray<NSDictionary *> *TMCostWeeklyRows(NSArray<NSDictionary *> *sources);

// CSV Numbers/Excel FR : séparateur « ; », décimales en point, fin de ligne \r\n, valeurs
// échappées entre guillemets si besoin, BOM UTF-8 en tête. `headers` : 6 libellés (fournisseur,
// compte, semaine, coût, devise, source). La devise est toujours USD.
NSData *TMCostRowsToCSV(NSArray<NSDictionary *> *rows, NSArray<NSString *> *headers);

// Taux de change indicatif, daté comme la table de prix — pas d'appel réseau. Sert à afficher
// l'équivalent en euros à côté du dollar. Approximatif et surchargeable, jamais présenté comme
// un taux de facturation exact.
extern const double TMEurPerUsd;
extern NSString *const TMFxAsOfDate;

// Date de relevé des tarifs, pour l'afficher dans les Réglages.
extern NSString *const TMPricesAsOfDate;

NS_ASSUME_NONNULL_END
