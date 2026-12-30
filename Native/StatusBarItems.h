// Icônes « sur mesure » : un widget de la barre des menus composé de briques, à la façon d'iStat Menus.
// Une brique = une source (cpu, memory…), un dessin (historique, jauge, valeur…) et ses réglages : couleurs par
// série, séparées pour barre sombre et barre claire, bordure, largeur, police. Tout ici est pur et testé ;
// Status.m ne fait que ranger le résultat dans la barre.
#import <AppKit/AppKit.h>

NS_ASSUME_NONNULL_BEGIN

extern NSString *const TMBarCustomShape;          // « custom », la forme qui dessine les briques du widget
extern const NSUInteger TMBarMaxItems;            // 8 briques par widget

#pragma mark - Catalogue (listes blanches)

NSArray<NSString *> *TMBarSources(void);
NSString *TMBarSourceForWidget(NSString *_Nullable widgetId);             // source propre du widget, « cpu » à défaut
NSArray<NSString *> *TMBarKinds(NSString *_Nullable source);              // dessins possibles pour cette source
NSArray<NSString *> *TMBarModes(NSString *_Nullable source, NSString *_Nullable kind);   // [] = pas de choix
NSArray<NSString *> *TMBarOptions(NSDictionary *item);                    // width, border, style, font, arrows, units, decimals
// Séries colorables d'une brique ; `coreTypes` (« EEEEPPPP ») retire les cœurs que ce Mac n'a pas.
NSArray<NSString *> *TMBarRoles(NSDictionary *item, NSString *_Nullable coreTypes);

// Briques relues d'une préférence ou d'un message de page : tout ce qui n'est pas dans le catalogue tombe.
NSArray<NSDictionary *> *TMBarItemsNormalized(id _Nullable raw);
NSString *_Nullable TMBarAutoHex(NSString *role);                        // couleur d'une série en « Auto », nil = encre de la barre
BOOL TMBarItemsVisible(NSArray<NSDictionary *> *items);                   // au moins une brique qui se dessine
BOOL TMBarItemsUseSource(NSArray<NSDictionary *> *items, NSString *source);

#pragma mark - Palettes et alertes

NSArray<NSString *> *TMBarPalettes(void);                                 // mono (défaut), theme, accent, istat…
NSString *TMBarPaletteFromValue(id _Nullable value);
void TMSetBarPalette(id _Nullable value);
void TMSetBarTheme(NSString *_Nullable theme);                            // palette « theme »
NSArray<NSString *> *_Nullable TMBarPaletteHexes(NSString *palette);      // trois « #RRGGBB », nil pour mono
NSString *_Nullable TMBarPaletteMain(void);                               // teinte des formes toutes faites en « auto »
void TMSetBarAlertColors(BOOL on);                                        // ambre et rouge en alerte (défaut : oui)
BOOL TMBarAlertColors(void);

#pragma mark - Rendu

// Briques + mesures → valeurs prêtes à dessiner. Deux résultats égaux donnent les mêmes pixels.
NSArray<NSDictionary *> *TMBarItemsResolve(NSArray<NSDictionary *> *items, NSDictionary *snapshot);
NSImage *TMBarItemsImage(NSArray<NSDictionary *> *resolved);

#pragma mark - Compositions et aperçus

NSArray<NSString *> *TMBarPresets(void);                                  // istat, curves, rings, labels, gauges
NSArray<NSDictionary *> *TMBarPresetItems(NSString *preset, NSString *widgetId);
NSDictionary *TMBarSampleSnapshot(NSString *_Nullable coreTypes);         // valeurs d'exemple, toujours les mêmes
NSData *_Nullable TMBarPreviewPNG(NSImage *image, BOOL darkBar);          // PNG 2×, encre de la barre demandée

NS_ASSUME_NONNULL_END
