// StatusPanelInfo — données propres aux popups façon iStat Menus : fréquences et puissance (IOReport),
// températures par cœur (SMC), processus regroupés par app avec leur icône, GPU et réseau par app,
// adresses IP. Rien ici ne tourne popup fermé : tout est relevé à la demande, sur une file dédiée,
// entre -startForNeeds: et -stop.
//
// Comme le reste du moniteur : une source muette fait disparaître sa clé, jamais de valeur inventée.

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

#pragma mark - Logique pure (testable)

// Fréquence moyenne pondérée par le temps passé à chaque palier. `states` : [{ name, residency }],
// paliers au repos compris (IDLE, OFF, DOWN), ignorés. `table` : fréquences en GHz, dans l'ordre des
// paliers actifs. 0 si rien n'a tourné ou si la table ne couvre pas les paliers utilisés.
double TMWeightedGHz(NSArray<NSDictionary *> *states, NSArray<NSNumber *> *table);

// Table « voltage-statesN-sram » (paires fréquence/tension) → GHz. Les puces récentes donnent des kHz,
// les anciennes des Hz ; les paliers nuls sont écartés.
NSArray<NSNumber *> *TMFrequencyTable(NSData * _Nullable data);

// « 554:52.58 », « 1:02:03 », « 2-03:04:05 » → secondes. -1 si illisible.
double TMParsePSTime(NSString *text);

// Chemin de l'app à laquelle rattacher un exécutable : le premier paquet « .app » du chemin (les
// « Claude Helper » rejoignent « Claude »), ou nil hors d'une app.
NSString * _Nullable TMOwnerAppPath(NSString * _Nullable path);

// Regroupe des processus [{ pid, path, name, … }] par app et additionne la clé `key` ; trie par
// valeur décroissante et garde les `limit` premiers. Chaque ligne : { name, path, value }.
NSArray<NSDictionary *> *TMGroupByApp(NSArray<NSDictionary *> *processes, NSString *key, NSUInteger limit);

// Ligne de nettop en CSV (« nom.pid,entrants,sortants, ») → { pid, name, rx, tx }, ou nil (en-tête).
NSDictionary * _Nullable TMParseNettopLine(NSString *line);

// Réponse « /cdn-cgi/trace » de Cloudflare → { ip, country }. nil si l'IP n'y est pas ou est invalide.
NSDictionary * _Nullable TMParseTrace(NSString *text);

// Moyennes d'un historique horodaté [{ t, clé: valeur }] sur `buckets` tranches égales, la dernière
// finissant à `now`. { clé: [valeurs] } ; -1 pour une tranche sans mesure (Mac éteint, app fermée).
NSDictionary<NSString *, NSArray<NSNumber *> *> *TMHistoryBuckets(NSArray<NSDictionary *> *rows, NSArray<NSString *> *keys,
                                                                  NSUInteger buckets, NSTimeInterval now, NSTimeInterval span);

// Adresse IPv4 ou IPv6 bien formée : seule chose que « copier » accepte de la page.
BOOL TMIsIPAddress(NSString * _Nullable text);

#pragma mark - Relevé

// Ce qu'un popup doit relever : les widgets montrés, plus « widget.section » pour les relevés coûteux ou qui
// sortent du Mac (processus, IP publique), seulement si la section est affichée à ce niveau de détail.
NSSet<NSString *> *TMPanelNeeds(NSArray<NSString *> *widgetIds, NSInteger level, NSDictionary *_Nullable panels);

@interface TMPanelInfo : NSObject
// Dernier relevé (sérialisable en JSON). Lu et écrit sur le fil principal.
@property (nonatomic, readonly, copy) NSDictionary *latest;
// Appelé sur le fil principal à chaque relevé.
@property (nonatomic, copy, nullable) void (^onUpdate)(void);

// Démarre (ou réoriente) le relevé de ce que le popup montre vraiment (voir TMPanelNeeds).
- (void)startForNeeds:(NSSet<NSString *> *)needs;
- (void)stop;
// À la fermeture de l'app : attend que les processus auxiliaires soient arrêtés.
- (void)stopAndWait;

// Icônes PNG (data URI) des chemins cités par `latest`, sauf celles déjà données. `all` : tout redonner.
- (NSDictionary<NSString *, NSString *> *)iconsIncludingSent:(BOOL)all;
@end

// Raccourcis du pied des popups : id → chemin de l'app (Moniteur d'activité, Console, Terminal, Infos système).
NSDictionary<NSString *, NSString *> *TMPanelApps(void);

// Volume local, autre que le disque de démarrage, externe ou amovible.
BOOL TMVolumeCanEject(NSURL *url);

NS_ASSUME_NONNULL_END
