#import "StatusBarItems.h"
#import "StatusMenuBarWidgets.h"
#import "StatusMenuBarDrawing.h"

NSString *const TMBarCustomShape = @"custom";
const NSUInteger TMBarMaxItems = 8;

#pragma mark - Catalogue

NSArray<NSString *> *TMBarSources(void) {
    return @[@"cpu", @"gpu", @"load", @"memory", @"disk", @"diskio", @"network", @"temperature", @"battery", @"claudeWeek", @"codexWeek"];
}
NSString *TMBarSourceForWidget(NSString *widgetId) {
    return widgetId && [TMBarSources() containsObject:widgetId] ? widgetId : @"cpu";
}

NSArray<NSString *> *TMBarKinds(NSString *source) {
    static NSDictionary<NSString *, NSArray<NSString *> *> *kinds;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSArray *level = @[@"gauge", @"pie", @"ring", @"labelGauge", @"labelValue", @"value"];
        NSArray *(^with)(NSArray *, NSArray *) = ^(NSArray *head, NSArray *tail) { return [[head arrayByAddingObjectsFromArray:level] arrayByAddingObjectsFromArray:tail]; };
        kinds = @{
            @"cpu": with(@[@"label", @"icon", @"history", @"cores"], @[@"space"]),
            @"gpu": with(@[@"label", @"icon", @"history"], @[@"space"]),
            @"load": with(@[@"label", @"history"], @[@"space"]),
            @"memory": with(@[@"label", @"icon", @"history"], @[@"lines", @"dots", @"space"]),
            @"disk": with(@[@"label", @"icon"], @[@"lines", @"space"]),
            @"diskio": @[@"label", @"history", @"lines", @"dots", @"space"],
            @"network": @[@"icon", @"label", @"history", @"lines", @"dots", @"link", @"vpn", @"space"],
            @"temperature": with(@[@"label", @"icon", @"history"], @[@"lines", @"space"]),
            @"battery": with(@[@"label", @"icon"], @[@"lines", @"space"]),
            @"claudeWeek": with(@[@"label", @"icon"], @[@"space"]),
            @"codexWeek": with(@[@"label", @"icon"], @[@"space"]),
        };
    });
    return kinds[source ?: @""] ?: @[];
}

static BOOL TMKindIn(NSString *kind, NSArray *list) { return kind && [list containsObject:kind]; }
static BOOL TMKindStacks(NSString *kind) { return TMKindIn(kind, @[@"history", @"gauge", @"pie", @"ring", @"labelGauge"]); }

NSArray<NSString *> *TMBarModes(NSString *source, NSString *kind) {
    if (![TMBarKinds(source) containsObject:kind ?: @""]) return @[];
    BOOL value = TMKindIn(kind, @[@"value", @"labelValue"]);
    if ([source isEqual:@"cpu"] && TMKindStacks(kind)) return @[@"total", @"userSystem", @"clusters"];
    if ([source isEqual:@"memory"] && TMKindStacks(kind)) return @[@"total", @"parts", @"pressure"];
    if ([source isEqual:@"memory"] && value) return @[@"total", @"pressure"];
    if ([source isEqual:@"load"] && value) return @[@"load1", @"load5", @"load15"];
    if ([source isEqual:@"temperature"] && [kind isEqual:@"icon"]) return @[@"thermometer", @"fan"];
    if ([source isEqual:@"temperature"] && (value || TMKindStacks(kind))) return @[@"temp", @"power", @"fan"];
    if ([source isEqual:@"network"] && [kind isEqual:@"icon"]) return @[@"arrows", @"wifi"];
    return @[];
}

NSArray<NSString *> *TMBarOptions(NSDictionary *item) {
    NSString *kind = item[@"kind"], *source = item[@"src"];
    BOOL rates = [source isEqual:@"network"] || [source isEqual:@"diskio"];
    if ([kind isEqual:@"history"]) return @[@"width", @"style", @"border"];
    if ([kind isEqual:@"space"]) return @[@"width"];
    if (TMKindIn(kind, @[@"cores", @"gauge", @"pie", @"ring"])) return @[@"border"];
    if ([kind isEqual:@"labelGauge"]) return @[@"border", @"font"];
    if ([kind isEqual:@"lines"]) return rates ? @[@"font", @"arrows", @"units", @"decimals"] : @[@"font", @"arrows"];
    if (TMKindIn(kind, @[@"value", @"labelValue"])) return @[@"font", @"units"];
    return @[];
}

NSArray<NSString *> *TMBarRoles(NSDictionary *item, NSString *coreTypes) {
    NSString *kind = item[@"kind"], *source = item[@"src"], *mode = item[@"mode"];
    if ([kind isEqual:@"space"]) return @[];
    if (TMKindIn(kind, @[@"label", @"value", @"labelValue"])) return @[@"text"];
    if ([kind isEqual:@"link"]) return @[@"on", @"off"];
    NSArray *pair = [source isEqual:@"network"] ? @[@"up", @"down"] : [source isEqual:@"diskio"] ? @[@"read", @"write"] : @[@"in", @"out"];
    if ([kind isEqual:@"dots"]) return pair;
    BOOL rates = [source isEqual:@"network"] || [source isEqual:@"diskio"];
    if (rates && TMKindIn(kind, @[@"history", @"lines"])) return pair;
    if ([kind isEqual:@"lines"]) return @[@"text"];
    NSArray *series = @[@"main"];
    if ([kind isEqual:@"cores"] || [mode isEqual:@"clusters"]) {
        NSMutableArray *present = [NSMutableArray array];
        for (NSArray *one in @[@[@"super", @"S"], @[@"perf", @"P"], @[@"eff", @"E"]])
            if (!coreTypes.length || [coreTypes containsString:one[1]]) [present addObject:one[0]];
        series = present.count ? present : @[@"perf"];
    } else if ([mode isEqual:@"userSystem"]) series = @[@"user", @"system"];
    else if ([mode isEqual:@"parts"]) series = @[@"app", @"wired", @"compressed"];
    return [kind isEqual:@"labelGauge"] ? [@[@"text"] arrayByAddingObjectsFromArray:series] : series;
}

// Emplacement d'une série dans une palette (1re, 2e, 3e couleur) ; −1 : texte, toujours neutre par défaut.
static NSInteger TMRoleSlot(NSString *role) {
    static NSDictionary *slots;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        slots = @{ @"main": @0, @"super": @0, @"perf": @1, @"eff": @2, @"user": @0, @"system": @1, @"app": @0, @"wired": @1, @"compressed": @2,
                   @"down": @0, @"up": @1, @"write": @0, @"read": @1, @"out": @0, @"in": @1 };
    });
    return slots[role] ? [slots[role] integerValue] : -1;
}

static NSInteger TMBarWidth(id value, BOOL space) {
    NSInteger low = space ? 2 : 16, high = space ? 40 : 120, natural = space ? 8 : 40;
    if (![value isKindOfClass:NSNumber.class] || !isfinite([value doubleValue])) return natural;
    return MAX(low, MIN(high, (NSInteger)round([value doubleValue])));
}
static NSDictionary *TMCleanColors(id raw, NSArray *roles) {
    NSMutableDictionary *clean = [NSMutableDictionary dictionary];
    if ([raw isKindOfClass:NSDictionary.class]) for (NSString *role in roles) {
        NSString *color = TMWidgetNormalizedColor(raw[role], NO);
        if (color) clean[role] = color;
    }
    return clean;
}
static NSString *TMOneOf(id value, NSArray *allowed) { return [value isKindOfClass:NSString.class] && [allowed containsObject:value] ? value : allowed.firstObject; }

NSArray<NSDictionary *> *TMBarItemsNormalized(id raw) {
    if (![raw isKindOfClass:NSArray.class]) return @[];
    NSMutableArray *items = [NSMutableArray array];
    for (id one in raw) {
        if (items.count >= TMBarMaxItems) break;
        if (![one isKindOfClass:NSDictionary.class] || ![one[@"src"] isKindOfClass:NSString.class] || ![one[@"kind"] isKindOfClass:NSString.class]) continue;
        NSString *source = one[@"src"], *kind = one[@"kind"];
        if (![TMBarKinds(source) containsObject:kind]) continue;
        NSMutableDictionary *item = [@{ @"src": source, @"kind": kind } mutableCopy];
        NSArray *modes = TMBarModes(source, kind);
        if (modes.count) item[@"mode"] = TMOneOf(one[@"mode"], modes);
        NSArray *options = TMBarOptions(item);
        if ([options containsObject:@"width"]) item[@"width"] = @(TMBarWidth(one[@"width"], [kind isEqual:@"space"]));
        if ([options containsObject:@"style"]) item[@"style"] = TMOneOf(one[@"style"], @[@"fill", @"bars", @"line"]);
        if ([options containsObject:@"font"]) item[@"font"] = TMOneOf(one[@"font"], @[@"auto", @"bold", @"condensed", @"small"]);
        if ([options containsObject:@"decimals"]) item[@"decimals"] = TMOneOf(one[@"decimals"], @[@"auto", @"0", @"1"]);
        for (NSString *flag in @[@"arrows", @"units"])
            if ([options containsObject:flag]) item[flag] = @(![one[flag] isKindOfClass:NSNumber.class] || [one[flag] boolValue]);
        if ([options containsObject:@"border"]) {
            NSString *natural = [kind isEqual:@"cores"] ? @"none" : @"auto", *border = one[@"border"];
            item[@"border"] = [border isEqual:@"none"] || [border isEqual:@"auto"] ? border : (TMWidgetNormalizedColor(border, NO) ?: natural);
        }
        NSArray *roles = TMBarRoles(item, nil);
        for (NSString *key in @[@"colors", @"light"]) {
            NSDictionary *colors = TMCleanColors(one[key], roles);
            if (colors.count) item[key] = colors;
        }
        [items addObject:item];
    }
    return items;
}

BOOL TMBarItemsVisible(NSArray<NSDictionary *> *items) {
    for (NSDictionary *item in items) if (![item[@"kind"] isEqual:@"space"]) return YES;
    return NO;
}
BOOL TMBarItemsUseSource(NSArray<NSDictionary *> *items, NSString *source) {
    for (NSDictionary *item in items) if ([item[@"src"] isEqual:source] && ![item[@"kind"] isEqual:@"space"]) return YES;
    return NO;
}

#pragma mark - Palettes

static NSString *TMPalette = @"mono", *TMPaletteTheme = @"blueprint";
static BOOL TMAlertColors = YES;

// Trois couleurs par palette : 1re, 2e et 3e série.
static NSDictionary<NSString *, NSArray<NSString *> *> *TMPaletteTable(void) {
    return @{ @"istat": @[@"#3B7CF7", @"#E45F9D", @"#F9C945"], @"electric": @[@"#4FD8FF", @"#E83CF5", @"#FF3B6B"], @"ocean": @[@"#4C90FF", @"#2EC4B6", @"#7EEAC0"],
              @"sunset": @[@"#FF9933", @"#FF615A", @"#FFE14D"], @"forest": @[@"#4CD173", @"#2EC4B6", @"#B5E655"], @"candy": @[@"#FF73B3", @"#AD85FF", @"#66C2FF"],
              @"pastel": @[@"#A9C8FF", @"#F6B6D2", @"#FBE3A2"], @"graphite": @[@"#D5DAE1", @"#9EA9B8", @"#6B7A90"] };
}
// Couleurs --blue, --pink, --yellow de chaque thème des popups (popup.css, popup-themes.css ; un test les compare).
static NSDictionary<NSString *, NSArray<NSString *> *> *TMThemeTable(void) {
    return @{ @"modern": @[@"#3B7CF7", @"#E45F9D", @"#F9C945"], @"neon": @[@"#3FB0FF", @"#FF3D9A", @"#FFC93D"], @"phosphore": @[@"#59FFB0", @"#BFF562", @"#E6F27A"],
              @"synthwave": @[@"#3FE6FF", @"#FF5FC4", @"#FFD84A"], @"circuit": @[@"#4FE3B4", @"#EE9A62", @"#FFD23A"], @"holograme": @[@"#74D7FF", @"#FF9FD6", @"#FFE3A1"],
              @"ion": @[@"#3DA5FF", @"#C4E8FF", @"#FFB21F"], @"blueprint": @[@"#66CCFF", @"#FF9A4D", @"#FFC53D"], @"moderne": @[@"#5457E5", @"#13A3B8", @"#D4700A"],
              @"dark": @[@"#F6F6F6", @"#7A7A7A", @"#B4B4B4"], @"bento": @[@"#2F55FF", @"#FF7A45", @"#E0A100"], @"widget": @[@"#FFFFFF", @"#FFC2A3", @"#FFE38A"] };
}
static NSString *TMHexOf(NSColor *color) {
    NSColor *c = [color colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
    return c ? [NSString stringWithFormat:@"#%02X%02X%02X", (int)round(TMUnit(c.redComponent) * 255), (int)round(TMUnit(c.greenComponent) * 255), (int)round(TMUnit(c.blueComponent) * 255)] : @"#3B7CF7";
}

NSArray<NSString *> *TMBarPalettes(void) {
    return @[@"mono", @"theme", @"accent", @"istat", @"electric", @"ocean", @"sunset", @"forest", @"candy", @"pastel", @"graphite"];
}
NSString *TMBarPaletteFromValue(id value) { return TMOneOf(value, TMBarPalettes()); }
void TMSetBarPalette(id value) { TMPalette = TMBarPaletteFromValue(value); }
void TMSetBarTheme(NSString *theme) { TMPaletteTheme = theme && TMThemeTable()[theme] ? theme : @"blueprint"; }
void TMSetBarAlertColors(BOOL on) { TMAlertColors = on; }
BOOL TMBarAlertColors(void) { return TMAlertColors; }

NSArray<NSString *> *TMBarPaletteHexes(NSString *palette) {
    if ([palette isEqual:@"theme"]) return TMThemeTable()[TMPaletteTheme];
    if ([palette isEqual:@"accent"]) {
        NSColor *accent = NSColor.controlAccentColor;
        return @[TMHexOf(accent), TMHexOf([accent blendedColorWithFraction:0.45 ofColor:NSColor.whiteColor] ?: accent), TMHexOf([accent blendedColorWithFraction:0.4 ofColor:NSColor.blackColor] ?: accent)];
    }
    return TMPaletteTable()[palette];
}
NSString *TMBarAutoHex(NSString *role) {
    if ([role isEqual:@"on"]) return TMWidgetPaletteHex(@"green");
    if ([role isEqual:@"off"]) return TMWidgetPaletteHex(@"red");
    NSInteger slot = TMRoleSlot(role);
    NSArray *hexes = TMBarPaletteHexes(TMPalette);
    return slot >= 0 && (NSUInteger)slot < hexes.count ? hexes[(NSUInteger)slot] : nil;
}
NSString *TMBarPaletteMain(void) { return TMBarPaletteHexes(TMPalette).firstObject; }

#pragma mark - Mesures → valeurs à dessiner

static double TMQ(double v) { return round(TMUnit(v) * 100) / 100; }   // au centième : mêmes pixels, même signature
static NSNumber *TMShare(NSNumber *value, double full) { return @(value && full > 0 ? TMQ(value.doubleValue / full) : 0); }

// Dernières valeurs d'une série, une par point de large.
static NSArray<NSNumber *> *TMTail(NSArray<NSNumber *> *series, NSUInteger count) {
    return series.count > count ? [series subarrayWithRange:NSMakeRange(series.count - count, count)] : series;
}
static NSArray<NSNumber *> *TMScaled(NSArray<NSNumber *> *series, double low, double high, NSUInteger count) {
    NSMutableArray *out = [NSMutableArray array];
    for (NSNumber *v in TMTail(series, count)) [out addObject:@(high > low ? TMQ((v.doubleValue - low) / (high - low)) : 0)];
    return out;
}
static double TMPeak(NSArray<NSNumber *> *series, NSUInteger count) {
    double peak = 0;
    for (NSNumber *v in TMTail(series, count)) peak = MAX(peak, v.doubleValue);
    return peak;
}

static NSUInteger TMCoreCount(NSDictionary *cpu) {
    NSUInteger count = 0;
    while (count < 128 && TMNum(cpu[[NSString stringWithFormat:@"core%lu", (unsigned long)count]])) count++;
    return count;
}
static NSString *TMCoreRole(NSString *types, NSUInteger index) {
    unichar c = index < types.length ? [types characterAtIndex:index] : 'P';
    return c == 'E' ? @"eff" : c == 'S' ? @"super" : @"perf";
}

// Octets → « 2,4 » et « Go ».
static NSArray<NSString *> *TMSizeParts(double bytes) {
    NSArray *units = @[@"o", @"Ko", @"Mo", @"Go", @"To"];
    int unit = 0;
    while (bytes >= 1024 && unit < 4) { bytes /= 1024; unit++; }
    return @[TMLocalDecimal([NSString stringWithFormat:unit > 2 && bytes < 100 ? @"%.1f" : @"%.0f", bytes]), units[unit]];
}
// Débit → nombre et unité, avec le nombre de décimales demandé.
static NSArray<NSString *> *TMRateSplit(double bytesPerSec, NSString *decimals) {
    BOOL bits = TMNetworkRatesInBits();
    NSArray *units = bits ? @[@"b", @"Kb", @"Mb", @"Gb"] : @[@"o", @"Ko", @"Mo", @"Go"];
    double value = MAX(0, bytesPerSec) * (bits ? 8 : 1), step = bits ? 1000 : 1024;
    int unit = 0;
    while (value >= step && unit < 3) { value /= step; unit++; }
    BOOL one = unit && ([decimals isEqual:@"1"] || (![decimals isEqual:@"0"] && value < 10));
    return @[TMLocalDecimal([NSString stringWithFormat:one ? @"%.1f" : @"%.0f", value]), units[unit]];
}

static NSString *TMSourceLabel(NSString *source, NSString *mode) {
    if ([source isEqual:@"temperature"]) return [mode isEqual:@"power"] ? @"PWR" : [mode isEqual:@"fan"] ? @"FAN" : @"TMP";
    return @{ @"cpu": @"CPU", @"gpu": @"GPU", @"load": @"LOA", @"memory": @"MEM", @"disk": @"SSD", @"diskio": @"I/O", @"network": @"NET",
              @"battery": @"BAT", @"claudeWeek": @"CLA", @"codexWeek": @"GPT" }[source] ?: @"";
}

static NSDictionary *TMPart(NSString *role, NSNumber *value) { return @{ @"role": role, @"v": value ?: @0 }; }

static NSDictionary *TMResolveOne(NSDictionary *item, NSDictionary *snapshot) {
    NSString *source = item[@"src"], *kind = item[@"kind"], *mode = item[@"mode"] ?: @"";
    NSMutableDictionary *r = [item mutableCopy];
    r[@"label"] = TMSourceLabel(source, mode);
    if ([kind isEqual:@"space"] || [kind isEqual:@"label"]) return r;
    NSUInteger points = [item[@"width"] unsignedIntegerValue];
    BOOL history = [kind isEqual:@"history"], has = NO;
    NSInteger severity = TMAlertColors ? TMWidgetSeverity(source, snapshot) : 0;
    NSMutableArray *parts = [NSMutableArray array], *series = [NSMutableArray array], *lines = [NSMutableArray array];
    NSArray *value = nil;
    NSString *widest = @"88";

    if ([source isEqual:@"cpu"]) {
        NSDictionary *cpu = TMFamilyNow(snapshot, @"cpu");
        NSNumber *total = TMNum(cpu[@"total"]);
        NSString *types = [cpu[@"coreTypes"] isKindOfClass:NSString.class] ? cpu[@"coreTypes"] : @"";
        NSUInteger cores = TMCoreCount(cpu);
        has = total != nil;
        value = @[[NSString stringWithFormat:@"%.0f", total.doubleValue], @"%"];
        if ([kind isEqual:@"cores"]) {
            for (NSUInteger i = 0; i < cores; i++)
                [parts addObject:TMPart(TMCoreRole(types, i), TMShare(TMNum(cpu[[NSString stringWithFormat:@"core%lu", (unsigned long)i]]), 100))];
            has = cores > 0;
        } else if ([mode isEqual:@"clusters"]) {
            // Part de chaque type de cœur dans la charge totale : les bandes s'empilent jusqu'au total.
            for (NSString *role in @[@"eff", @"perf", @"super"]) {
                double sum = 0;
                NSMutableArray<NSArray *> *own = [NSMutableArray array];
                for (NSUInteger i = 0; i < cores; i++) if ([TMCoreRole(types, i) isEqual:role]) {
                    NSString *key = [NSString stringWithFormat:@"core%lu", (unsigned long)i];
                    sum += TMNum(cpu[key]).doubleValue;
                    if (history) [own addObject:TMTail(TMFamilySeries(snapshot, @"cpu", key), points)];
                }
                if (types.length ? ![types containsString:[role isEqual:@"eff"] ? @"E" : [role isEqual:@"super"] ? @"S" : @"P"] : ![role isEqual:@"perf"]) continue;
                [parts addObject:TMPart(role, @(TMQ(sum / MAX(1, cores) / 100)))];
                if (history) {
                    NSUInteger n = own.count ? own[0].count : 0;
                    for (NSArray *one in own) n = MIN(n, one.count);
                    NSMutableArray *band = [NSMutableArray array];
                    for (NSUInteger k = 0; k < n; k++) {
                        double at = 0;
                        for (NSArray *one in own) at += [one[one.count - n + k] doubleValue];
                        [band addObject:@(TMQ(at / MAX(1, cores) / 100))];
                    }
                    [series addObject:band];
                }
            }
        } else if ([mode isEqual:@"userSystem"]) {
            [parts addObject:TMPart(@"user", TMShare(TMNum(cpu[@"userPercent"]), 100))];
            [parts addObject:TMPart(@"system", TMShare(TMNum(cpu[@"systemPercent"]), 100))];
            if (history) for (NSString *key in @[@"userPercent", @"systemPercent"]) [series addObject:TMScaled(TMFamilySeries(snapshot, @"cpu", key), 0, 100, points)];
        } else {
            [parts addObject:TMPart(@"main", TMShare(total, 100))];
            if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, @"cpu", @"total"), 0, 100, points)];
        }
    } else if ([source isEqual:@"gpu"]) {
        NSNumber *usage = TMNum(TMFamilyNow(snapshot, @"gpu")[@"usage"]);
        has = usage != nil;
        value = @[[NSString stringWithFormat:@"%.0f", usage.doubleValue], @"%"];
        [parts addObject:TMPart(@"main", TMShare(usage, 100))];
        if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, @"gpu", @"usage"), 0, 100, points)];
    } else if ([source isEqual:@"load"]) {
        // Charge moyenne rapportée au nombre de cœurs : 100 % = autant de tâches prêtes que de cœurs.
        NSString *key = mode.length ? mode : @"load1";
        NSNumber *load = TMNum(TMFamilyNow(snapshot, @"system")[key]);
        double cores = MAX(1, TMCoreCount(TMFamilyNow(snapshot, @"cpu")));
        has = load != nil;
        value = @[TMLocalDecimal([NSString stringWithFormat:@"%.1f", load.doubleValue]), @""];
        widest = TMLocalDecimal(@"8.8");
        [parts addObject:TMPart(@"main", TMShare(load, cores))];
        if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, @"system", key), 0, cores, points)];
    } else if ([source isEqual:@"memory"]) {
        NSDictionary *ram = TMFamilyNow(snapshot, @"ram");
        BOOL pressure = [mode isEqual:@"pressure"];
        NSNumber *used = TMNum(ram[pressure ? @"pressurePercent" : @"usedPercent"]), *total = TMNum(ram[@"totalBytes"]);
        has = used != nil;
        value = @[[NSString stringWithFormat:@"%.0f", used.doubleValue], @"%"];
        if ([kind isEqual:@"dots"]) {
            [parts addObject:TMPart(@"in", @(TMNum(ram[@"pageInBytesPerSec"]).doubleValue > 0 ? 1 : 0))];
            [parts addObject:TMPart(@"out", @(TMNum(ram[@"pageOutBytesPerSec"]).doubleValue > 0 ? 1 : 0))];
        } else if ([mode isEqual:@"parts"]) {
            for (NSString *role in @[@"app", @"wired", @"compressed"]) {
                NSString *key = [role stringByAppendingString:@"Bytes"];
                [parts addObject:TMPart(role, TMShare(TMNum(ram[key]), total.doubleValue))];
                if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, @"ram", key), 0, total.doubleValue, points)];
            }
        } else {
            [parts addObject:TMPart(@"main", TMShare(used, 100))];
            if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, @"ram", pressure ? @"pressurePercent" : @"usedPercent"), 0, 100, points)];
        }
        NSNumber *bytes = TMNum(ram[@"usedBytes"]);
        if (bytes && total) {
            [lines addObject:[@[@"U"] arrayByAddingObjectsFromArray:TMSizeParts(bytes.doubleValue)]];
            [lines addObject:[@[@"F"] arrayByAddingObjectsFromArray:TMSizeParts(MAX(0, total.doubleValue - bytes.doubleValue))]];
        }
    } else if ([source isEqual:@"disk"]) {
        NSDictionary *disk = TMFamilyNow(snapshot, @"disk");
        NSNumber *used = TMNum(disk[@"usedPercent"]), *total = TMNum(disk[@"totalBytes"]), *available = TMNum(disk[@"freeBytes"]);
        has = used != nil;
        value = @[[NSString stringWithFormat:@"%.0f", used.doubleValue], @"%"];
        [parts addObject:TMPart(@"main", TMShare(used, 100))];
        if (total && available) {
            [lines addObject:[@[@"U"] arrayByAddingObjectsFromArray:TMSizeParts(MAX(0, total.doubleValue - available.doubleValue))]];
            [lines addObject:[@[@"F"] arrayByAddingObjectsFromArray:TMSizeParts(available.doubleValue)]];
        }
    } else if ([source isEqual:@"network"] || [source isEqual:@"diskio"]) {
        BOOL net = [source isEqual:@"network"];
        NSString *family = net ? @"network" : @"disk";
        NSArray *keys = net ? @[@"txBytesPerSec", @"rxBytesPerSec"] : @[@"readBytesPerSec", @"writeBytesPerSec"];
        NSDictionary *now = TMFamilyNow(snapshot, family);
        NSArray *roles = TMBarRoles(@{ @"src": source, @"kind": @"dots" }, nil), *marks = net ? @[@"↑", @"↓"] : @[@"R", @"W"];
        // Échelle commune aux deux sens, calée sur le pic visible (au moins 50 Ko/s : le bruit de fond reste plat).
        double peak = 50 * 1024;
        if (history) for (NSString *key in keys) peak = MAX(peak, TMPeak(TMFamilySeries(snapshot, family, key), points));
        for (int i = 0; i < 2; i++) {
            NSNumber *rate = TMNum(now[keys[i]]);
            if (rate) has = YES;
            BOOL active = rate.doubleValue > 1024;
            [parts addObject:TMPart(roles[i], @(active ? 1 : 0))];
            [lines addObject:[@[marks[i]] arrayByAddingObjectsFromArray:rate ? TMRateSplit(rate.doubleValue, item[@"decimals"]) : @[@"—", @""]]];
            if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, family, keys[i]), 0, peak, points)];
        }
        if ([kind isEqual:@"link"]) { NSNumber *up = TMNum(now[@"linkUp"]); r[@"on"] = @(up ? up.boolValue : has); }
        if ([kind isEqual:@"vpn"]) r[@"on"] = @(TMNum(now[@"vpn"]).boolValue);
        if (history) r[@"mirror"] = @YES;
    } else if ([source isEqual:@"temperature"]) {
        NSDictionary *sensors = TMFamilyNow(snapshot, @"sensors"), *battery = TMFamilyNow(snapshot, @"battery");
        NSNumber *temp = TMNum(sensors[@"tempC"]), *watts = TMNum(battery[@"powerWatts"]);
        NSString *fanKey = TMNum(sensors[@"fan0"]) ? @"fan0" : @"fan1";
        NSNumber *fan = TMNum(sensors[fanKey]);
        if ([mode isEqual:@"power"]) {
            has = watts != nil; severity = 0;
            value = @[[NSString stringWithFormat:@"%.0f", fabs(watts.doubleValue)], @"W"];
            [parts addObject:TMPart(@"main", TMShare(@(fabs(watts.doubleValue)), 100))];
            // Négative en décharge : c'est l'intensité de l'échange qui se dessine, comme la valeur.
            NSMutableArray *raw = [NSMutableArray array];
            for (NSNumber *v in TMFamilySeries(snapshot, @"battery", @"powerWatts")) [raw addObject:@(fabs(v.doubleValue))];
            if (history) [series addObject:TMScaled(raw, 0, MAX(20, TMPeak(raw, points)), points)];
        } else if ([mode isEqual:@"fan"]) {
            has = fan != nil; severity = 0; widest = @"8888";
            value = @[[NSString stringWithFormat:@"%.0f", fan.doubleValue], @""];
            [parts addObject:TMPart(@"main", TMShare(fan, 6000))];
            if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, @"sensors", fanKey), 0, 6000, points)];
        } else {
            has = temp != nil;
            value = @[[NSString stringWithFormat:@"%.0f", temp.doubleValue], @"°"];
            [parts addObject:TMPart(@"main", TMShare(temp, 100))];
            if (history) [series addObject:TMScaled(TMFamilySeries(snapshot, @"sensors", @"tempC"), 20, 105, points)];
        }
        if (temp) [lines addObject:@[@"", [NSString stringWithFormat:@"%.0f", temp.doubleValue], @"°"]];
        if (watts) [lines addObject:@[@"", [NSString stringWithFormat:@"%.0f", fabs(watts.doubleValue)], @"W"]];
        else if (fan) [lines addObject:@[@"", [NSString stringWithFormat:@"%.0f", fan.doubleValue], @""]];
    } else if ([source isEqual:@"battery"]) {
        NSDictionary *battery = TMFamilyNow(snapshot, @"battery");
        NSNumber *percent = TMNum(battery[@"percent"]);
        has = percent != nil;
        value = @[[NSString stringWithFormat:@"%.0f", percent.doubleValue], @"%"];
        [parts addObject:TMPart(@"main", TMShare(percent, 100))];
        NSString *left = TMFmtMinutes(TMNum(battery[@"minutesRemaining"]).longLongValue);
        if (percent) {
            if (left.length) [lines addObject:@[@"", left, @""]];
            [lines addObject:@[@"", value[0], @"%"]];
        }
    } else {  // quotas hebdomadaires : le restant, comme partout ailleurs dans la barre
        NSNumber *used = TMNum(TMFamilyNow(snapshot, source)[@"percent"]);
        double left = 100 - MIN(100, MAX(0, used.doubleValue));
        has = used != nil;
        value = @[[NSString stringWithFormat:@"%.0f", left], @"%"];
        [parts addObject:TMPart(@"main", @(TMQ(left / 100)))];
    }

    r[@"has"] = @(has);
    r[@"severity"] = @(severity);
    if (TMKindStacks(kind) || TMKindIn(kind, @[@"cores", @"dots"])) r[@"parts"] = parts;
    if (history) r[@"series"] = series;
    if ([kind isEqual:@"lines"]) r[@"lines"] = lines.count ? lines : @[@[@"", @"—", @""]];
    if (TMKindIn(kind, @[@"value", @"labelValue"])) { r[@"value"] = has && value ? value : @[@"—", @""]; r[@"widest"] = widest; }
    if ([kind isEqual:@"icon"]) r[@"readout"] = [TMWidgetReadout(source, snapshot) dictionaryWithValuesForKeys:@[@"widget", @"hasValue", @"fraction", @"dual", @"charging", @"rxFraction", @"txFraction"]];
    return r;
}

NSArray<NSDictionary *> *TMBarItemsResolve(NSArray<NSDictionary *> *items, NSDictionary *snapshot) {
    NSMutableArray *resolved = [NSMutableArray array];
    for (NSDictionary *item in items) {
        NSMutableDictionary *one = [TMResolveOne(item, snapshot) mutableCopy];
        // La palette et l'accent du système comptent dans la signature : en changer doit redessiner.
        one[@"palette"] = TMBarPaletteHexes(TMPalette) ?: @[];
        [resolved addObject:one];
    }
    return resolved;
}

#pragma mark - Dessin

// Couleur d'une série : choix explicite (barre claire, puis sombre), alerte, palette, sinon encre neutre.
static NSColor *TMRoleColor(NSDictionary *item, NSString *role, NSColor *ink) {
    NSString *own = (!TMDrawingAppearanceIsDark() ? item[@"light"][role] : nil) ?: item[@"colors"][role];
    NSInteger severity = [item[@"severity"] integerValue];
    if (severity && ([role isEqual:@"main"] || ([role isEqual:@"text"] && TMKindIn(item[@"kind"], @[@"value", @"labelValue"]))))
        return TMWidgetNamedColor(severity >= 2 ? @"red" : @"amber");
    if (own) return TMWidgetNamedColor(own);
    if ([role isEqual:@"on"]) return TMWidgetNamedColor(@"green");
    if ([role isEqual:@"off"]) return TMWidgetNamedColor(@"red");
    NSInteger slot = TMRoleSlot(role);
    if (slot < 0) return ink;
    NSArray *palette = item[@"palette"];
    if (palette.count > (NSUInteger)slot) return TMWidgetNamedColor(palette[slot]);
    BOOL text = [item[@"kind"] isEqual:@"lines"];
    return text ? ink : [ink colorWithAlphaComponent:ink.alphaComponent * (slot == 0 ? 1 : slot == 1 ? 0.62 : 0.36)];
}
static BOOL TMItemIsNeutral(NSDictionary *item) {
    if ([item[@"kind"] isEqual:@"space"]) return YES;
    if ([item[@"colors"] count] || [item[@"light"] count] || [item[@"severity"] integerValue] || [item[@"kind"] isEqual:@"link"]) return NO;
    if (item[@"border"] && ![item[@"border"] isEqual:@"auto"] && ![item[@"border"] isEqual:@"none"]) return NO;
    if (![item[@"palette"] count]) return YES;
    if ([item[@"kind"] isEqual:@"lines"] && ![item[@"arrows"] boolValue]) return YES;
    for (NSString *role in TMBarRoles(item, nil)) if (TMRoleSlot(role) >= 0) return NO;
    return YES;
}

// Police d'une brique : celle de la barre, ou une variante propre (gras, étroit, petit).
typedef struct { CGFloat factor; NSFontWeight bump; BOOL condensed; } TMItemFont;
static TMItemFont TMFontOf(NSDictionary *item) {
    NSString *font = item[@"font"];
    return (TMItemFont){ [font isEqual:@"small"] ? 0.85 : 1, [font isEqual:@"bold"] ? NSFontWeightBold : 0, [font isEqual:@"condensed"] };
}
// Largeur (et dessin) d'un bloc de texte avec cette police.
static CGFloat TMInFont(NSDictionary *item, CGFloat (^body)(CGFloat factor, NSFontWeight bump)) {
    TMItemFont font = TMFontOf(item);
    NSString *previous = TMCurrentBarFontStyle();
    if (font.condensed) TMSetMenuBarFontStyle(@"condensed");
    CGFloat width = body(font.factor, font.bump);
    if (font.condensed) TMSetMenuBarFontStyle(previous);
    return width;
}

static void TMFrame(NSDictionary *item, NSRect box, CGFloat radius, NSColor *ink) {
    NSString *border = item[@"border"];
    if ([border isEqual:@"none"]) return;
    NSColor *color = [border isEqual:@"auto"] || !border ? [ink colorWithAlphaComponent:ink.alphaComponent * 0.6] : TMWidgetNamedColor(border);
    TMStrokeRound(NSInsetRect(box, 0.5, 0.5), radius, 1, color);
}
static BOOL TMHasFrame(NSDictionary *item) { return ![item[@"border"] isEqual:@"none"]; }

// Bandes empilées dans un cadre arrondi, du bas vers le haut ou de la gauche vers la droite.
static void TMStack(NSDictionary *item, NSRect box, BOOL vertical, CGFloat radius, NSColor *ink) {
    if (!TMHasFrame(item)) TMFillRound(box, radius, [ink colorWithAlphaComponent:ink.alphaComponent * 0.24]);
    NSRect inside = TMHasFrame(item) ? NSInsetRect(box, 2, 2) : box;
    CGFloat inner = MAX(0.5, radius - (TMHasFrame(item) ? 2 : 0)), at = 0, length = vertical ? inside.size.height : inside.size.width;
    [NSGraphicsContext saveGraphicsState];
    [[NSBezierPath bezierPathWithRoundedRect:inside xRadius:inner yRadius:inner] addClip];
    for (NSDictionary *part in item[@"parts"]) {
        CGFloat step = MIN(length - at, length * [part[@"v"] doubleValue]);
        if (step <= 0) continue;
        [TMRoleColor(item, part[@"role"], ink) setFill];
        NSRectFillUsingOperation(vertical ? NSMakeRect(inside.origin.x, inside.origin.y + at, inside.size.width, step)
                                          : NSMakeRect(inside.origin.x + at, inside.origin.y, step, inside.size.height), NSCompositingOperationSourceOver);
        at += step;
    }
    [NSGraphicsContext restoreGraphicsState];
    TMFrame(item, box, radius, ink);
}

static void TMRound(NSDictionary *item, CGFloat x, BOOL ring, NSColor *ink) {
    NSPoint c = NSMakePoint(x + 8, 9);
    BOOL framed = TMHasFrame(item);
    CGFloat radius = framed ? 5.8 : 7.6, hole = framed ? 2.9 : 4.4, start = 90;
    if (!framed) TMFillCircle(c, radius, [ink colorWithAlphaComponent:ink.alphaComponent * 0.24]);
    for (NSDictionary *part in item[@"parts"]) {
        CGFloat sweep = 359.9 * [part[@"v"] doubleValue];
        if (sweep <= 0) continue;
        NSBezierPath *wedge = [NSBezierPath bezierPath];
        if (ring) {
            [wedge appendBezierPathWithArcWithCenter:c radius:radius startAngle:start endAngle:start - sweep clockwise:YES];
            [wedge appendBezierPathWithArcWithCenter:c radius:hole startAngle:start - sweep endAngle:start clockwise:NO];
        } else {
            [wedge moveToPoint:c];
            [wedge appendBezierPathWithArcWithCenter:c radius:radius startAngle:start endAngle:start - sweep clockwise:YES];
        }
        [wedge closePath];
        [TMRoleColor(item, part[@"role"], ink) setFill]; [wedge fill];
        start -= sweep;
    }
    if (framed) TMFrame(item, NSMakeRect(x, 1, 16, 16), 8, ink);
}

static void TMHistory(NSDictionary *item, CGFloat x, NSColor *ink) {
    CGFloat width = [item[@"width"] doubleValue];
    NSRect box = NSMakeRect(x, 0.5, width, 17), inside = TMHasFrame(item) ? NSInsetRect(box, 2, 2) : box;
    NSArray<NSArray<NSNumber *> *> *series = item[@"series"];
    NSArray<NSDictionary *> *parts = item[@"parts"];
    BOOL mirror = [item[@"mirror"] boolValue], bars = [item[@"style"] isEqual:@"bars"], line = [item[@"style"] isEqual:@"line"];
    if (!TMHasFrame(item)) TMFillRound(box, 3, [ink colorWithAlphaComponent:ink.alphaComponent * 0.14]);
    [NSGraphicsContext saveGraphicsState];
    [[NSBezierPath bezierPathWithRoundedRect:inside xRadius:1.5 yRadius:1.5] addClip];
    const CGFloat step = bars ? 3 : 1, bar = bars ? 2 : 1;
    NSInteger columns = (NSInteger)floor(inside.size.width / step);
    CGFloat middle = inside.origin.y + inside.size.height / 2, right = NSMaxX(inside);
    NSMutableArray<NSNumber *> *base = [NSMutableArray array];
    for (NSInteger i = 0; i < columns; i++) [base addObject:@0];
    for (NSUInteger s = 0; s < series.count && s < parts.count; s++) {
        NSColor *color = TMRoleColor(item, parts[s][@"role"], ink);
        NSBezierPath *path = [NSBezierPath bezierPath];
        path.lineWidth = 1.2; path.lineJoinStyle = NSLineJoinStyleRound;
        [color setFill]; [color setStroke];
        for (NSInteger i = 0; i < columns && i < (NSInteger)series[s].count; i++) {  // i = 0 : la mesure la plus récente
            double v = series[s][series[s].count - 1 - (NSUInteger)i].doubleValue;
            CGFloat left = right - (i + 1) * step + (step - bar);
            if (mirror) {
                CGFloat h = MAX(0.5, (inside.size.height / 2 - 0.5) * v);
                if (line) { NSPoint p = NSMakePoint(left, s == 0 ? middle + h : middle - h); if (path.isEmpty) [path moveToPoint:p]; else [path lineToPoint:p]; }
                else NSRectFillUsingOperation(NSMakeRect(left, s == 0 ? middle : middle - h, bar, h), NSCompositingOperationSourceOver);
            } else {
                CGFloat from = [base[(NSUInteger)i] doubleValue], h = MIN(inside.size.height - from, inside.size.height * v);
                if (line) { NSPoint p = NSMakePoint(left, inside.origin.y + MAX(0.6, from + h - 0.6)); if (path.isEmpty) [path moveToPoint:p]; else [path lineToPoint:p]; }
                else if (h > 0) NSRectFillUsingOperation(NSMakeRect(left, inside.origin.y + from, bar, h), NSCompositingOperationSourceOver);
                base[(NSUInteger)i] = @(from + h);
            }
        }
        if (line && !path.isEmpty) [path stroke];
    }
    [NSGraphicsContext restoreGraphicsState];
    TMFrame(item, box, 3.5, ink);
}

// Symbole système d'une seule teinte, centré dans une cellule de 18 pt de haut.
static NSImage *TMSymbol(NSString *name, CGFloat size, NSColor *color) {
    NSImageSymbolConfiguration *configuration = [[NSImageSymbolConfiguration configurationWithPointSize:size weight:NSFontWeightMedium]
        configurationByApplyingConfiguration:[NSImageSymbolConfiguration configurationWithPaletteColors:@[color]]];
    return [[NSImage imageWithSystemSymbolName:name accessibilityDescription:nil] imageWithSymbolConfiguration:configuration];
}
static NSString *TMSymbolName(NSDictionary *item) {
    if ([item[@"kind"] isEqual:@"vpn"]) return [item[@"on"] boolValue] ? @"lock.fill" : @"lock.open";
    if ([item[@"mode"] isEqual:@"wifi"]) return @"wifi";
    return [item[@"mode"] isEqual:@"fan"] ? @"fan.fill" : nil;
}

static CGFloat TMCoreBar(NSUInteger count) { return count <= 8 ? 3.5 : count <= 12 ? 3 : 2.5; }

// Mesure et dessin d'une brique au même endroit : la largeur annoncée est toujours celle qui est dessinée.
static CGFloat TMItem(NSDictionary *item, CGFloat x, NSColor *ink, BOOL draw) {
    NSString *kind = item[@"kind"], *label = item[@"label"] ?: @"";
    if ([kind isEqual:@"space"]) return [item[@"width"] doubleValue];
    if ([kind isEqual:@"history"]) { if (draw) TMHistory(item, x, ink); return [item[@"width"] doubleValue]; }
    if ([kind isEqual:@"gauge"]) { if (draw) TMStack(item, NSMakeRect(x, 0.5, 9, 17), YES, 3, ink); return 9; }
    if ([kind isEqual:@"pie"] || [kind isEqual:@"ring"]) { if (draw) TMRound(item, x, [kind isEqual:@"ring"], ink); return 16; }
    if ([kind isEqual:@"label"]) {  // trois lettres empilées
        NSFont *font = TMMenuBarFont(6.5, NSFontWeightBold);
        CGFloat width = 0;
        for (NSUInteger i = 0; i < label.length; i++) width = MAX(width, TMTextWidth([label substringWithRange:NSMakeRange(i, 1)], font, 0));
        width = ceil(width);
        if (draw) for (NSUInteger i = 0; i < label.length; i++)
            TMDrawTextAt([label substringWithRange:NSMakeRange(i, 1)], font, TMRoleColor(item, @"text", ink), x + width / 2, 12.6 - 5.9 * i, NSTextAlignmentCenter, 0);
        return width;
    }
    if ([kind isEqual:@"cores"]) {
        NSArray *parts = item[@"parts"];
        CGFloat bar = TMCoreBar(parts.count), pad = TMHasFrame(item) ? 3 : 0, width = MAX(8, parts.count * (bar + 1) - 1 + 2 * pad);
        if (draw) {
            CGFloat tall = TMHasFrame(item) ? 12 : 15, low = TMHasFrame(item) ? 3 : 1.5;
            for (NSUInteger i = 0; i < parts.count; i++) {
                [TMRoleColor(item, parts[i][@"role"], ink) setFill];
                NSRectFillUsingOperation(NSMakeRect(x + pad + i * (bar + 1), low, bar, MAX(1.5, tall * [parts[i][@"v"] doubleValue])), NSCompositingOperationSourceOver);
            }
            TMFrame(item, NSMakeRect(x, 0.5, width, 17), 3.5, ink);
        }
        return width;
    }
    if ([kind isEqual:@"dots"]) {
        NSArray *parts = item[@"parts"];
        if (draw) for (NSUInteger i = 0; i < parts.count; i++) {
            NSColor *color = TMRoleColor(item, parts[i][@"role"], ink);
            TMFillCircle(NSMakePoint(x + 3, i == 0 ? 13.2 : 4.8), 3, [parts[i][@"v"] doubleValue] > 0 ? color : [ink colorWithAlphaComponent:ink.alphaComponent * 0.24]);
        }
        return 6;
    }
    if ([kind isEqual:@"link"]) { if (draw) TMFillCircle(NSMakePoint(x + 4.5, 9), 4.5, TMRoleColor(item, [item[@"on"] boolValue] ? @"on" : @"off", ink)); return 9; }
    if ([kind isEqual:@"icon"] || [kind isEqual:@"vpn"]) {
        NSString *symbol = TMSymbolName(item);
        NSColor *color = [item[@"colors"] count] || [item[@"light"] count] || [item[@"palette"] count] || [item[@"severity"] integerValue] ? TMRoleColor(item, @"main", ink) : ink;
        if (symbol) {
            if ([kind isEqual:@"vpn"] && ![item[@"on"] boolValue]) color = [ink colorWithAlphaComponent:ink.alphaComponent * 0.45];
            NSImage *image = TMSymbol(symbol, [kind isEqual:@"vpn"] ? 12 : 13, color);
            NSSize size = image.size;
            CGFloat width = ceil(MAX(size.width, TMSymbol([kind isEqual:@"vpn"] ? @"lock.open" : symbol, [kind isEqual:@"vpn"] ? 12 : 13, ink).size.width));
            if (draw) [image drawInRect:NSMakeRect(x + (width - size.width) / 2, 9 - size.height / 2, size.width, size.height)];
            return width;
        }
        NSDictionary *readout = item[@"readout"];
        if (draw) {
            [NSGraphicsContext saveGraphicsState];
            NSAffineTransform *move = [NSAffineTransform transform];
            [move translateXBy:x yBy:0]; [move concat];
            TMDrawPicto(readout, ink, [color isEqual:ink] ? nil : color);
            [NSGraphicsContext restoreGraphicsState];
        }
        return TMPictoWidth(readout);
    }
    return TMInFont(item, ^CGFloat(CGFloat factor, NSFontWeight bump) {
        NSColor *text = TMRoleColor(item, @"text", ink);
        if ([kind isEqual:@"labelGauge"]) {
            NSFont *small = TMMenuBarFont(8 * factor, bump ?: NSFontWeightSemibold);
            CGFloat own = TMTextWidth(label, small, 0.2), width = ceil(MAX(22, own));
            if (draw) {
                TMDrawTextAt(label, small, text, x + width / 2, 10.8, NSTextAlignmentCenter, 0.2);
                TMStack(item, NSMakeRect(x, 1, width, 7), NO, 2.8, ink);
            }
            return width;
        }
        if ([kind isEqual:@"lines"]) {
            const CGFloat size = 9.5 * factor;
            NSFontWeight weight = bump ?: NSFontWeightSemibold;
            NSArray<NSArray *> *lines = item[@"lines"];
            BOOL marks = [item[@"arrows"] boolValue], units = !item[@"units"] || [item[@"units"] boolValue];
            NSArray *roles = TMBarRoles(item, nil);
            CGFloat mark = 0, body = 0;
            NSString *template = TMKindIn(item[@"src"], @[@"network", @"diskio"]) ? @"888" : @"";
            for (NSArray *line in lines) {
                if (marks && [line[0] length]) mark = MAX(mark, TMTextWidth(line[0], TMMenuBarFont(size, weight), 0) + 3);
                body = MAX(body, TMValueRun(@[line[1], units ? line[2] : @""], size, weight, 0, 0, ink, NO));
                if (template.length) body = MAX(body, TMValueRun(@[template, units ? @"Mo" : @""], size, weight, 0, 0, ink, NO));
            }
            CGFloat width = ceil(mark + body);
            if (draw) for (NSUInteger i = 0; i < lines.count && i < 2; i++) {
                // La palette ne colore que la flèche : un débit coloré se lit mal. Un choix explicite colore les deux.
                NSColor *tint = roles.count > 1 ? TMRoleColor(item, roles[i], ink) : text;
                BOOL chosen = roles.count > 1 && (item[@"colors"][roles[i]] || item[@"light"][roles[i]]);
                NSColor *color = chosen || roles.count < 2 ? tint : ink;
                NSArray *parts = @[lines[i][1], units ? lines[i][2] : @""];
                CGFloat middle = lines.count == 1 ? 9 : i == 0 ? 13.7 : 4.3, base = middle - TMMenuBarFont(size, weight).capHeight / 2;
                if (mark > 0) TMDrawTextAt(lines[i][0], TMMenuBarFont(size, weight), [tint isEqual:ink] ? [ink colorWithAlphaComponent:ink.alphaComponent * 0.7] : tint, x, base, NSTextAlignmentLeft, 0);
                TMValueRun(parts, size, weight, x + width - TMValueRun(parts, size, weight, 0, 0, color, NO), base, color, YES);
            }
            return width;
        }
        // value, labelValue
        BOOL stacked = [kind isEqual:@"labelValue"], units = !item[@"units"] || [item[@"units"] boolValue];
        CGFloat size = (stacked ? 11.5 : 13) * factor;
        NSFontWeight weight = bump ?: stacked ? NSFontWeightSemibold : NSFontWeightMedium;
        NSArray *raw = item[@"value"], *value = @[raw[0], units || [raw[1] isEqual:@"°"] ? raw[1] : @""];
        CGFloat width = MAX(TMValueRun(value, size, weight, 0, 0, ink, NO), TMValueRun(@[item[@"widest"] ?: @"", value[1]], size, weight, 0, 0, ink, NO));
        NSFont *small = TMMenuBarFont(7.5 * factor, NSFontWeightSemibold);
        if (stacked) width = MAX(width, TMTextWidth(label, small, 0.2));
        width = ceil(width);
        if (draw) {
            if (stacked) TMDrawTextAt(label, small, [text colorWithAlphaComponent:text.alphaComponent * 0.78], x, 12.2, NSTextAlignmentLeft, 0.2);
            TMValueRun(value, size, weight, x, stacked ? 1.2 : 9 - TMMenuBarFont(size, weight).capHeight / 2, text, YES);
        }
        return width;
    });
}

static const CGFloat TMItemGap = 4;

NSImage *TMBarItemsImage(NSArray<NSDictionary *> *resolved) {
    BOOL neutral = YES;
    CGFloat total = 0;
    NSMutableArray<NSNumber *> *offsets = [NSMutableArray array];
    for (NSUInteger i = 0; i < resolved.count; i++) {
        NSDictionary *item = resolved[i];
        if (!TMItemIsNeutral(item)) neutral = NO;
        // Un espacement remplace l'écart naturel au lieu de s'y ajouter des deux côtés.
        BOOL space = [item[@"kind"] isEqual:@"space"], after = i && [resolved[i - 1][@"kind"] isEqual:@"space"];
        if (i && !space && !after) total += TMItemGap;
        [offsets addObject:@(total)];
        total += TMItem(item, 0, NSColor.blackColor, NO);
    }
    NSString *style = TMCurrentBarFontStyle();
    return TMVectorImage(NSMakeSize(MAX(1, ceil(total)), 18), neutral, ^{
        // L'image se redessine quand la barre change d'aspect : elle garde la police avec laquelle elle a été mesurée.
        NSString *previous = TMCurrentBarFontStyle();
        TMSetMenuBarFontStyle(style);
        NSColor *ink = neutral ? NSColor.blackColor : TMMenuBarNeutralInk();
        for (NSUInteger i = 0; i < resolved.count; i++) TMItem(resolved[i], offsets[i].doubleValue, ink, YES);
        TMSetMenuBarFontStyle(previous);
    });
}

#pragma mark - Compositions et aperçus

NSArray<NSString *> *TMBarPresets(void) { return @[@"istat", @"curves", @"rings", @"labels", @"gauges"]; }

NSArray<NSDictionary *> *TMBarPresetItems(NSString *preset, NSString *widgetId) {
    if (![TMBarPresets() containsObject:preset] || ![TMBarSources() containsObject:widgetId]) return @[];
    NSString *w = widgetId;
    NSDictionary *(^b)(NSString *, NSString *, NSDictionary *) = ^(NSString *source, NSString *kind, NSDictionary *extra) {
        NSMutableDictionary *item = [@{ @"src": source, @"kind": kind } mutableCopy];
        [item addEntriesFromDictionary:extra ?: @{}];
        return item;
    };
    BOOL net = [w isEqual:@"network"], cpu = [w isEqual:@"cpu"], ram = [w isEqual:@"memory"], sensors = [w isEqual:@"temperature"];
    NSArray *items;
    if ([preset isEqual:@"istat"]) {
        items = cpu ? @[b(w, @"cores", nil), b(@"gpu", @"gauge", nil), b(w, @"history", @{ @"mode": @"clusters" })]
              : ram ? @[b(w, @"gauge", @{ @"mode": @"pressure" })] : net ? @[b(w, @"lines", @{ @"arrows": @NO, @"font": @"condensed" })]
              : sensors ? @[b(w, @"lines", nil)] : [w isEqual:@"gpu"] ? @[b(w, @"label", nil), b(w, @"history", nil)] : @[b(w, @"label", nil), b(w, @"gauge", nil)];
    } else if ([preset isEqual:@"curves"]) {
        items = [TMBarKinds(w) containsObject:@"history"] ? @[b(w, @"label", nil), b(w, @"history", cpu ? @{ @"mode": @"userSystem" } : ram ? @{ @"mode": @"parts" } : nil)]
                                                          : @[b(w, @"label", nil), b(w, @"gauge", nil), b(w, @"value", nil)];
    } else if ([preset isEqual:@"rings"]) {
        items = net ? @[b(w, @"dots", nil), b(w, @"lines", @{ @"arrows": @NO })] : @[b(w, @"ring", ram ? @{ @"mode": @"parts" } : cpu ? @{ @"mode": @"userSystem" } : nil), b(w, @"value", nil)];
    } else if ([preset isEqual:@"labels"]) {
        items = net ? @[b(w, @"lines", nil)] : @[b(w, @"labelValue", nil)];
    } else {
        items = net ? @[b(w, @"label", nil), b(w, @"dots", nil)] : @[b(w, @"labelGauge", nil)];
    }
    return TMBarItemsNormalized(items);
}

NSDictionary *TMBarSampleSnapshot(NSString *coreTypes) {
    NSString *types = coreTypes.length ? coreTypes : @"EEEEPPPPPP";
    const NSUInteger count = 120;
    // Courbes d'exemple lissées et déterministes : deux aperçus identiques sont égaux octet pour octet.
    NSArray *(^wave)(double, double, double) = ^(double mean, double swing, double phase) {
        NSMutableArray *series = [NSMutableArray array];
        for (NSUInteger i = 0; i < count; i++) {
            double t = i + phase;
            [series addObject:@(MAX(0, mean + swing * (0.5 * sin(t / 6.0) + 0.35 * sin(t / 2.3 + 1) + 0.25 * sin(t * 1.1 + 2))))];
        }
        return series;
    };
    NSMutableDictionary *cpu = [@{ @"total": @42, @"userPercent": @28, @"systemPercent": @14, @"coreTypes": types } mutableCopy];
    NSMutableDictionary *cpuSeries = [@{ @"total": wave(44, 26, 0), @"userPercent": wave(30, 18, 0), @"systemPercent": wave(15, 8, 9) } mutableCopy];
    for (NSUInteger i = 0; i < types.length; i++) {
        NSString *key = [NSString stringWithFormat:@"core%lu", (unsigned long)i];
        cpuSeries[key] = wave(i < 4 ? 62 : 44, 40, i % 3);
        cpu[key] = @(22 + (i * 37 + 11) % 64);
    }
    const double gib = 1024.0 * 1024 * 1024, mib = 1024.0 * 1024;
    NSDictionary *ram = @{ @"usedPercent": @61, @"pressurePercent": @44, @"pressureLevel": @1, @"totalBytes": @(24 * gib), @"usedBytes": @(14.6 * gib), @"appBytes": @(7.4 * gib),
                           @"wiredBytes": @(4.1 * gib), @"compressedBytes": @(3.1 * gib), @"pageInBytesPerSec": @4096, @"pageOutBytesPerSec": @0 };
    return @{ @"families": @[
        @{ @"id": @"cpu", @"now": cpu, @"series": cpuSeries },
        @{ @"id": @"gpu", @"now": @{ @"usage": @36 }, @"series": @{ @"usage": wave(34, 26, 20) } },
        @{ @"id": @"ram", @"now": ram, @"series": @{ @"usedPercent": wave(60, 6, 0), @"pressurePercent": wave(42, 10, 5), @"appBytes": wave(7.4 * gib, 1.2 * gib, 0),
                                                     @"wiredBytes": wave(4.1 * gib, 0.4 * gib, 4), @"compressedBytes": wave(3.1 * gib, 0.8 * gib, 9) } },
        @{ @"id": @"network", @"now": @{ @"rxBytesPerSec": @(2.3 * mib), @"txBytesPerSec": @75776, @"linkUp": @1, @"vpn": @1 },
           @"series": @{ @"rxBytesPerSec": wave(1.4 * mib, 1.6 * mib, 0), @"txBytesPerSec": wave(0.9 * mib, 1.1 * mib, 30) } },
        @{ @"id": @"disk", @"now": @{ @"usedPercent": @68, @"totalBytes": @(994 * gib), @"freeBytes": @(318 * gib), @"readBytesPerSec": @(22 * mib), @"writeBytesPerSec": @(4.4 * mib) },
           @"series": @{ @"readBytesPerSec": wave(14 * mib, 16 * mib, 3), @"writeBytesPerSec": wave(9 * mib, 12 * mib, 17) } },
        @{ @"id": @"battery", @"now": @{ @"percent": @76, @"minutesRemaining": @142, @"powerWatts": @12 }, @"series": @{ @"powerWatts": wave(12, 9, 0) } },
        @{ @"id": @"sensors", @"now": @{ @"tempC": @61, @"fan0": @2222 }, @"series": @{ @"tempC": wave(61, 14, 0), @"fan0": wave(2300, 900, 0) } },
        @{ @"id": @"system", @"now": @{ @"load1": @4.4, @"load5": @3.8, @"load15": @3.1 }, @"series": @{ @"load1": wave(4.4, 2.6, 0) } },
        @{ @"id": @"claudeWeek", @"now": @{ @"percent": @38 } }, @{ @"id": @"codexWeek", @"now": @{ @"percent": @22 } },
        @{ @"id": @"anthropicApi", @"now": @{ @"fraction": @0.64, @"text": @"$32", @"template": @"$99", @"severity": @0 } },
        @{ @"id": @"openaiApi", @"now": @{ @"fraction": @0.48, @"text": @"$24", @"template": @"$99", @"severity": @0 } },
    ] };
}

NSData *TMBarPreviewPNG(NSImage *image, BOOL darkBar) {
    if (!image) return nil;
    const NSInteger scale = 2;
    NSInteger w = MAX(1, (NSInteger)ceil(image.size.width)) * scale, h = MAX(1, (NSInteger)ceil(image.size.height)) * scale;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:w pixelsHigh:h bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
        isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    rep.size = NSMakeSize((CGFloat)w / scale, (CGFloat)h / scale);
    NSRect all = NSMakeRect(0, 0, rep.size.width, rep.size.height);
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
    [[NSAppearance appearanceNamed:darkBar ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua] performAsCurrentDrawingAppearance:^{
        [image drawInRect:all];
        if (image.isTemplate) { [[NSColor colorWithWhite:darkBar ? 1 : 0 alpha:1] set]; NSRectFillUsingOperation(all, NSCompositingOperationSourceIn); }
    }];
    [NSGraphicsContext restoreGraphicsState];
    return [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
}
