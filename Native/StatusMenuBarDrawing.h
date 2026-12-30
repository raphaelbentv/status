// Outils de lecture et de dessin partagés par les deux moteurs d'icônes de la barre des menus
// (formes toutes faites : StatusMenuBarWidgets.m ; briques sur mesure : StatusBarItems.m).
#import <AppKit/AppKit.h>

NSDictionary *TMFamilyNow(NSDictionary *snapshot, NSString *familyId);
NSArray<NSNumber *> *TMFamilySeries(NSDictionary *snapshot, NSString *familyId, NSString *key);
NSNumber *TMNum(id value);
NSString *TMLocalDecimal(NSString *text);
NSString *TMNetworkRate(double bytesPerSec);
NSString *TMFmtRate(double bytesPerSec);
NSString *TMFmtMinutes(long long minutes);
NSInteger TMWidgetSeverity(NSString *widgetId, NSDictionary *snapshot);
NSImage *TMVectorImage(NSSize size, BOOL isTemplate, void (^draw)(void));
CGFloat TMUnit(double v);
void TMFillCircle(NSPoint c, CGFloat radius, NSColor *color);
void TMStrokeCircle(NSPoint c, CGFloat radius, CGFloat lineWidth, NSColor *color);
void TMDrawTextAt(NSString *text, NSFont *font, NSColor *color, CGFloat x, CGFloat baseline, NSTextAlignment alignment, CGFloat kern);
CGFloat TMTextWidth(NSString *text, NSFont *font, CGFloat kern);
void TMStrokeRound(NSRect rect, CGFloat radius, CGFloat width, NSColor *color);
void TMFillRound(NSRect rect, CGFloat radius, NSColor *color);
void TMFlowArrow(CGFloat cx, CGFloat cy, CGFloat half, BOOL up, CGFloat width, NSColor *color);
CGFloat TMBarKern(CGFloat size);
CGFloat TMValueRun(NSArray<NSString *> *parts, CGFloat size, NSFontWeight weight, CGFloat x, CGFloat baseline, NSColor *ink, BOOL draw);
void TMDrawPicto(NSDictionary *readout, NSColor *ink, NSColor *level);
CGFloat TMPictoWidth(NSDictionary *readout);
void TMDrawDash(NSColor *ink, CGFloat cx, CGFloat cy);
BOOL TMNetworkRatesInBits(void);
NSString *TMCurrentBarFontStyle(void);
