#import "StatusPanelInfo.h"
#import "StatusSystemMonitor.h"
#import <AppKit/AppKit.h>
#import <CoreWLAN/CoreWLAN.h>
#import <IOKit/IOKitLib.h>
#import <SystemConfiguration/SystemConfiguration.h>
#import <arpa/inet.h>
#import <dlfcn.h>
#import <ifaddrs.h>
#import <libproc.h>
#import <mach/mach.h>
#import <net/if.h>
#import <sys/sysctl.h>
#import <termios.h>
#import <util.h>

#pragma mark - Logique pure

double TMWeightedGHz(NSArray<NSDictionary *> *states, NSArray<NSNumber *> *table) {
    double weighted = 0, active = 0;
    NSUInteger index = 0;
    for (NSDictionary *state in states) {
        NSString *name = state[@"name"];
        if ([name isEqualToString:@"IDLE"] || [name isEqualToString:@"OFF"] || [name isEqualToString:@"DOWN"]) continue;
        double residency = MAX(0, [state[@"residency"] doubleValue]);
        // Un palier utilisé sans fréquence connue : la moyenne serait fausse, autant ne rien dire.
        if (index >= table.count) { if (residency > 0) return 0; index++; continue; }
        weighted += residency * table[index].doubleValue;
        active += residency;
        index++;
    }
    return active > 0 ? weighted / active : 0;
}

NSArray<NSNumber *> *TMFrequencyTable(NSData *data) {
    NSMutableArray *table = [NSMutableArray array];
    const uint32_t *words = data.bytes;
    for (NSUInteger i = 0; i + 1 < data.length / 4; i += 2) {
        double raw = words[i];
        if (raw <= 0) continue;
        [table addObject:@(raw >= 1e8 ? raw / 1e9 : raw / 1e6)];
    }
    return table;
}

double TMParsePSTime(NSString *text) {
    double days = 0;
    NSRange dash = [text rangeOfString:@"-"];
    if (dash.location != NSNotFound) {
        days = [text substringToIndex:dash.location].doubleValue;
        text = [text substringFromIndex:dash.location + 1];
    }
    NSArray<NSString *> *parts = [text componentsSeparatedByString:@":"];
    if (parts.count < 2 || parts.count > 3) return -1;
    double seconds = 0;
    for (NSString *part in parts) seconds = seconds * 60 + part.doubleValue;
    return seconds + days * 86400;
}

NSString *TMOwnerAppPath(NSString *path) {
    NSRange range = [path rangeOfString:@".app/"];
    if (!path.length || range.location == NSNotFound) return nil;
    return [path substringToIndex:range.location + 4];
}

NSArray<NSDictionary *> *TMGroupByApp(NSArray<NSDictionary *> *processes, NSString *key, NSUInteger limit) {
    NSMutableDictionary<NSString *, NSMutableDictionary *> *groups = [NSMutableDictionary dictionary];
    for (NSDictionary *process in processes) {
        double value = [process[key] doubleValue];
        if (!(value > 0)) continue;
        NSString *path = process[@"path"], *app = TMOwnerAppPath(path);
        NSString *name = app ? app.lastPathComponent.stringByDeletingPathExtension : (process[@"name"] ?: path.lastPathComponent);
        if (!name.length) continue;
        NSString *identity = app ?: name;
        NSMutableDictionary *group = groups[identity];
        if (!group) groups[identity] = group = [@{ @"name": name, @"path": app ?: @"", @"value": @0 } mutableCopy];
        group[@"value"] = @([group[@"value"] doubleValue] + value);
    }
    NSArray *sorted = [groups.allValues sortedArrayUsingComparator:^(NSDictionary *a, NSDictionary *b) {
        NSComparisonResult order = [b[@"value"] compare:a[@"value"]];
        return order != NSOrderedSame ? order : [a[@"name"] compare:b[@"name"]];
    }];
    return sorted.count > limit ? [sorted subarrayWithRange:NSMakeRange(0, limit)] : sorted;
}

NSDictionary *TMParseNettopLine(NSString *line) {
    NSArray<NSString *> *cells = [line componentsSeparatedByString:@","];
    if (cells.count < 3 || !cells[0].length) return nil;
    NSRange dot = [cells[0] rangeOfString:@"." options:NSBackwardsSearch];
    if (dot.location == NSNotFound || dot.location + 1 >= cells[0].length) return nil;
    NSInteger pid = [cells[0] substringFromIndex:dot.location + 1].integerValue;
    if (pid <= 0) return nil;
    return @{ @"pid": @(pid), @"name": [cells[0] substringToIndex:dot.location],
              @"rx": @(cells[1].longLongValue), @"tx": @(cells[2].longLongValue) };
}

NSDictionary *TMParseTrace(NSString *text) {
    NSString *ip = nil, *country = @"";
    for (NSString *line in [text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet]) {
        if ([line hasPrefix:@"ip="]) ip = [line substringFromIndex:3];
        if ([line hasPrefix:@"loc="]) country = [line substringFromIndex:4];
    }
    struct in6_addr buffer;
    if (!ip.length || (inet_pton(AF_INET, ip.UTF8String, &buffer) != 1 && inet_pton(AF_INET6, ip.UTF8String, &buffer) != 1)) return nil;
    BOOL letters = country.length == 2 && [country rangeOfCharacterFromSet:
        [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZ"].invertedSet].location == NSNotFound;
    return @{ @"ip": ip, @"country": letters ? country : @"" };
}

NSDictionary<NSString *, NSArray<NSNumber *> *> *TMHistoryBuckets(NSArray<NSDictionary *> *rows, NSArray<NSString *> *keys,
                                                                  NSUInteger buckets, NSTimeInterval now, NSTimeInterval span) {
    NSMutableDictionary *result = [NSMutableDictionary dictionary];
    if (!buckets || span <= 0) return result;
    double *sums = calloc(buckets, sizeof(double));
    NSUInteger *counts = calloc(buckets, sizeof(NSUInteger));
    for (NSString *key in keys) {
        memset(sums, 0, buckets * sizeof(double));
        memset(counts, 0, buckets * sizeof(NSUInteger));
        BOOL any = NO;
        for (NSDictionary *row in rows) {
            NSNumber *stamp = row[@"t"], *value = row[key];
            if (![stamp isKindOfClass:NSNumber.class] || ![value isKindOfClass:NSNumber.class]) continue;
            double position = (stamp.doubleValue - (now - span)) / span * buckets;
            if (position < 0 || position >= buckets + 1e-6) continue;
            NSUInteger index = MIN((NSUInteger)position, buckets - 1);
            sums[index] += value.doubleValue;
            counts[index]++;
            any = YES;
        }
        if (!any) continue;
        NSMutableArray *values = [NSMutableArray arrayWithCapacity:buckets];
        for (NSUInteger i = 0; i < buckets; i++) [values addObject:counts[i] ? @(round(sums[i] / counts[i] * 10) / 10) : @-1];
        result[key] = values;
    }
    free(sums);
    free(counts);
    return result;
}

BOOL TMIsIPAddress(NSString *text) {
    struct in6_addr buffer;
    if (![text isKindOfClass:NSString.class] || !text.length || text.length > INET6_ADDRSTRLEN) return NO;
    return inet_pton(AF_INET, text.UTF8String, &buffer) == 1 || inet_pton(AF_INET6, text.UTF8String, &buffer) == 1;
}

NSDictionary<NSString *, NSString *> *TMPanelApps(void) {
    return @{ @"activity": @"/System/Applications/Utilities/Activity Monitor.app",
              @"console": @"/System/Applications/Utilities/Console.app",
              @"terminal": @"/System/Applications/Utilities/Terminal.app",
              @"sysinfo": @"/System/Applications/Utilities/System Information.app" };
}

#pragma mark - IOReport (bibliothèque système sans en-tête public)

// Chargée à l'exécution : absente ou modifiée par Apple, les fréquences et la puissance GPU
// disparaissent du popup et le reste continue.
static struct {
    CFMutableDictionaryRef (*copyGroup)(CFStringRef, CFStringRef, uint64_t, uint64_t, uint64_t);
    void (*merge)(CFMutableDictionaryRef, CFMutableDictionaryRef, CFTypeRef);
    CFTypeRef (*subscribe)(void *, CFMutableDictionaryRef, CFMutableDictionaryRef *, uint64_t, CFTypeRef);
    CFDictionaryRef (*samples)(CFTypeRef, CFMutableDictionaryRef, CFTypeRef);
    CFDictionaryRef (*delta)(CFDictionaryRef, CFDictionaryRef, CFTypeRef);
    CFStringRef (*group)(CFDictionaryRef);
    CFStringRef (*subgroup)(CFDictionaryRef);
    CFStringRef (*channel)(CFDictionaryRef);
    CFStringRef (*unit)(CFDictionaryRef);
    int32_t (*stateCount)(CFDictionaryRef);
    CFStringRef (*stateName)(CFDictionaryRef, int32_t);
    int64_t (*stateResidency)(CFDictionaryRef, int32_t);
    int64_t (*integer)(CFDictionaryRef, int32_t);
} IOR;

static BOOL TMLoadIOReport(void) {
    static BOOL ready;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        void *lib = dlopen("/usr/lib/libIOReport.dylib", RTLD_NOW);
        if (!lib) return;
        IOR.copyGroup = dlsym(lib, "IOReportCopyChannelsInGroup");
        IOR.merge = dlsym(lib, "IOReportMergeChannels");
        IOR.subscribe = dlsym(lib, "IOReportCreateSubscription");
        IOR.samples = dlsym(lib, "IOReportCreateSamples");
        IOR.delta = dlsym(lib, "IOReportCreateSamplesDelta");
        IOR.group = dlsym(lib, "IOReportChannelGetGroup");
        IOR.subgroup = dlsym(lib, "IOReportChannelGetSubGroup");
        IOR.channel = dlsym(lib, "IOReportChannelGetChannelName");
        IOR.unit = dlsym(lib, "IOReportChannelGetUnitLabel");
        IOR.stateCount = dlsym(lib, "IOReportStateGetCount");
        IOR.stateName = dlsym(lib, "IOReportStateGetNameForIndex");
        IOR.stateResidency = dlsym(lib, "IOReportStateGetResidency");
        IOR.integer = dlsym(lib, "IOReportSimpleGetIntegerValue");
        ready = IOR.copyGroup && IOR.merge && IOR.subscribe && IOR.samples && IOR.delta && IOR.group && IOR.subgroup
            && IOR.channel && IOR.unit && IOR.stateCount && IOR.stateName && IOR.stateResidency && IOR.integer;
    });
    return ready;
}

// Fréquences par palier, lues au registre : cœurs efficaces, performants, GPU.
static NSDictionary<NSString *, NSArray<NSNumber *> *> *TMFrequencyTables(void) {
    static NSDictionary *tables;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSMutableDictionary *found = [NSMutableDictionary dictionary];
        io_iterator_t iterator = IO_OBJECT_NULL;
        if (IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("AppleARMIODevice"), &iterator) == KERN_SUCCESS) {
            io_object_t device;
            while ((device = IOIteratorNext(iterator))) {
                NSDictionary *keys = @{ @"eff": @"voltage-states1-sram", @"perf": @"voltage-states5-sram", @"gpu": @"voltage-states9-sram" };
                for (NSString *kind in keys) {
                    if (found[kind]) continue;
                    id data = CFBridgingRelease(IORegistryEntryCreateCFProperty(device, (__bridge CFStringRef)keys[kind], kCFAllocatorDefault, 0));
                    NSArray *table = [data isKindOfClass:NSData.class] ? TMFrequencyTable(data) : @[];
                    if (table.count) found[kind] = table;
                }
                IOObjectRelease(device);
                if (found.count == keys.count) break;
            }
            IOObjectRelease(iterator);
        }
        tables = found;
    });
    return tables;
}

#pragma mark - Capteurs par cœur

// Clés SMC par type de cœur. Elles changent à chaque puce et rien ne les documente : seules figurent
// ici celles vérifiées en comparant les valeurs à un autre outil au même instant. Les trois
// derniers cœurs efficaces du M6 se tiennent à moins d'un demi-degré : leur ordre reste indicatif.
static NSArray<NSArray *> *TMCoreSensorKeys(void) {
    char brand[64] = "";
    size_t size = sizeof(brand);
    sysctlbyname("machdep.cpu.brand_string", brand, &size, NULL, 0);
    if (strcmp(brand, "Apple M6") == 0) return @[
        @[@"super", @[@"Tp0g", @"Tp0j"]],
        @[@"perf", @[@"Tp05", @"Tp07", @"Tp09", @"Tp0b"]],
        @[@"eff", @[@"Te07", @"Te08", @"Te09", @"Te0e", @"Te0g", @"Te0h"]],
        @[@"gpu", @[@"Tg08", @"Tg07"]],
        @[@"thunderbolt", @[@"TT0P"]],
        @[@"wifi", @[@"TW0P"]],
        @[@"supply", @[@"TPSD"]],
    ];
    return @[];
}

#pragma mark - Relevé

// Regroupe des transferts par app en gardant les deux sens ; trié par total.
static NSArray *TMGroupTransfers(NSArray *processes, NSUInteger limit) {
    NSMutableDictionary *down = [NSMutableDictionary dictionary], *up = [NSMutableDictionary dictionary];
    for (NSDictionary *row in TMGroupByApp(processes, @"rx", NSUIntegerMax)) down[[row[@"path"] stringByAppendingString:row[@"name"]]] = row[@"value"];
    for (NSDictionary *row in TMGroupByApp(processes, @"tx", NSUIntegerMax)) up[[row[@"path"] stringByAppendingString:row[@"name"]]] = row[@"value"];
    NSMutableArray *rows = [NSMutableArray array];
    for (NSDictionary *row in TMGroupByApp(processes, @"sum", limit)) {
        NSString *key = [row[@"path"] stringByAppendingString:row[@"name"]];
        [rows addObject:@{ @"name": row[@"name"], @"path": row[@"path"], @"rx": down[key] ?: @0, @"tx": up[key] ?: @0 }];
    }
    return rows;
}

BOOL TMVolumeCanEject(NSURL *url) {
    NSDictionary *values = [url resourceValuesForKeys:@[NSURLVolumeIsEjectableKey, NSURLVolumeIsRemovableKey, NSURLVolumeIsInternalKey,
                                                        NSURLVolumeIsRootFileSystemKey, NSURLVolumeIsLocalKey] error:nil];
    if (!values || [values[NSURLVolumeIsRootFileSystemKey] boolValue] || ![values[NSURLVolumeIsLocalKey] boolValue]) return NO;
    BOOL external = values[NSURLVolumeIsInternalKey] && ![values[NSURLVolumeIsInternalKey] boolValue];
    return external || [values[NSURLVolumeIsEjectableKey] boolValue] || [values[NSURLVolumeIsRemovableKey] boolValue];
}

NSSet<NSString *> *TMPanelNeeds(NSArray<NSString *> *widgetIds, NSInteger level, NSDictionary *panels) {
    NSMutableSet *needs = [NSMutableSet setWithArray:widgetIds];
    if (level < 1) return needs;  // résumé : ni processus ni IP publique à l'écran
    for (NSString *wid in widgetIds) {
        NSDictionary *own = [panels isKindOfClass:NSDictionary.class] && [panels[wid] isKindOfClass:NSDictionary.class] ? panels[wid] : @{};
        for (NSString *section in @[@"processes", @"publicip"]) {
            id on = own[section];  // absent ou illisible : affiché, comme dans la page
            if (![on isKindOfClass:NSNumber.class] || [on boolValue]) [needs addObject:[NSString stringWithFormat:@"%@.%@", wid, section]];
        }
    }
    return needs;
}

@interface TMPanelInfo ()
@property (nonatomic, readwrite, copy) NSDictionary *latest;
@end

@implementation TMPanelInfo {
    dispatch_queue_t _queue;
    dispatch_source_t _timer;
    // Fil principal seulement.
    NSUInteger _generation;
    NSMutableSet<NSString *> *_sentIcons;
    NSMutableDictionary<NSString *, NSString *> *_iconCache;
    // File dédiée seulement.
    NSSet<NSString *> *_wanted;
    CFTypeRef _subscription;
    CFMutableDictionaryRef _channels;
    CFDictionaryRef _previousReport;
    NSTimeInterval _previousReportAt;
    NSDictionary<NSNumber *, NSNumber *> *_previousCPU, *_previousGPU;
    NSTimeInterval _previousCPUAt, _previousGPUAt, _previousDiskAt;
    NSDictionary<NSNumber *, NSArray<NSNumber *> *> *_previousDisk;
    NSTask *_nettop;
    NSFileHandle *_nettopOutput;
    NSMutableData *_nettopBuffer;
    NSMutableDictionary<NSNumber *, NSDictionary *> *_netCurrent, *_netPrevious;
    NSTimeInterval _netPreviousAt;
    NSArray *_netRows;
    NSDictionary *_public4, *_public6;
    NSTimeInterval _publicAt;
    NSString *_publicFor;
    NSTimeInterval _nettopStartedAt;
    NSUInteger _nettopFailures;
}

- (instancetype)init {
    if ((self = [super init])) {
        _queue = dispatch_queue_create("com.raphael.status.panel-info", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));
        _latest = @{};
        _sentIcons = [NSMutableSet set];
        _iconCache = [NSMutableDictionary dictionary];
    }
    return self;
}

- (void)startForNeeds:(NSSet<NSString *> *)needs {
    NSUInteger generation = ++_generation;
    NSSet *wanted = [needs copy];
    if (_timer) dispatch_source_cancel(_timer);
    _timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _queue);
    dispatch_source_set_timer(_timer, DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC, NSEC_PER_SEC / 5);
    __weak typeof(self) weakSelf = self;
    __block NSUInteger ticks = 0;
    void (^tick)(void) = ^{
        typeof(self) self = weakSelf; if (!self) return;
        if (!ticks++) {
            self->_wanted = wanted;
            self->_nettopFailures = 0;
            [self updateNettop];
            // Deuxième point rapproché : les débits et pourcentages arrivent en une demi-seconde.
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC / 2), self->_queue, ^{ [weakSelf publishForGeneration:generation]; });
        }
        [self publishForGeneration:generation];
    };
    dispatch_source_set_event_handler(_timer, tick);
    dispatch_resume(_timer);
}

- (void)stop {
    _generation++;
    if (!_timer) return;
    dispatch_source_cancel(_timer);
    _timer = nil;
    dispatch_async(_queue, ^{
        self->_wanted = nil;
        [self updateNettop];
        self->_previousCPU = self->_previousGPU = nil;
        self->_previousDisk = nil;
        if (self->_previousReport) { CFRelease(self->_previousReport); self->_previousReport = NULL; }
    });
}

- (void)stopAndWait {
    [self stop];
    dispatch_sync(_queue, ^{});
}

- (void)publishForGeneration:(NSUInteger)generation {
    if (!_wanted) return;
    NSDictionary *info = [self collect];
    dispatch_async(dispatch_get_main_queue(), ^{
        if (generation != self->_generation) return;  // popup fermé ou réorienté entre-temps
        // Les valeurs par différence manquent au premier relevé : l'ancienne reste une demi-seconde de plus,
        // plutôt qu'un trou qui ferait changer le popup de hauteur sous le curseur.
        NSMutableDictionary *merged = [self.latest mutableCopy];
        [merged addEntriesFromDictionary:info];
        if (info[@"perf"]) {
            NSMutableDictionary *perf = [(self.latest[@"perf"] ?: @{}) mutableCopy];
            [perf addEntriesFromDictionary:info[@"perf"]];
            merged[@"perf"] = perf;
        }
        self.latest = merged;
        if (self.onUpdate) self.onUpdate();
    });
}

- (NSDictionary *)collect {
    NSMutableDictionary *info = [NSMutableDictionary dictionary];
    BOOL cpu = [_wanted containsObject:@"cpu"];
    BOOL gpu = [_wanted containsObject:@"gpu"], sensors = [_wanted containsObject:@"temperature"];
    if (cpu || gpu || sensors) {
        NSMutableDictionary *perf = [[self perfValues] mutableCopy];
        [perf addEntriesFromDictionary:[self thermalValuesInto:info detailed:sensors]];
        info[@"perf"] = perf;
    }
    if ([_wanted containsObject:@"cpu.processes"] || [_wanted containsObject:@"memory.processes"]) [self addProcessesTo:info];
    if (cpu || gpu) {
        NSArray *rows = [self gpuProcesses];
        if (rows) info[@"gpuProcs"] = rows;
    }
    if (sensors || [_wanted containsObject:@"battery"]) {
        info[@"devices"] = [self wirelessDevices] ?: @[];  // vide compris : un accessoire déconnecté doit disparaître
    }
    if ([_wanted containsObject:@"disk"]) {
        NSArray *rows = [self diskProcesses];
        if (rows) info[@"diskProcs"] = rows;
        info[@"ejectable"] = [self ejectableVolumes];
    }
    if ([_wanted containsObject:@"network"]) {
        info[@"net"] = [self networkIdentity];
        if (_netRows) info[@"netProcs"] = _netRows;
    }
    return info;
}

#pragma mark Fréquences et puissance

- (NSDictionary *)perfValues {
    NSMutableDictionary *values = [NSMutableDictionary dictionary];
    double total = TMSMCReadNumber("PSTR");
    if (total > 0 && total < 1000) values[@"totalW"] = @(total);
    if (!TMLoadIOReport()) return values;
    if (!_subscription) {
        CFMutableDictionaryRef channels = NULL;
        NSArray *groups = @[@[@"CPU Stats", @"CPU Core Performance States"], @[@"GPU Stats", @"GPU Performance States"], @[@"Energy Model"]];
        for (NSArray *names in groups) {
            CFMutableDictionaryRef found = IOR.copyGroup((__bridge CFStringRef)names[0], names.count > 1 ? (__bridge CFStringRef)names[1] : NULL, 0, 0, 0);
            if (!found) continue;
            if (!channels) channels = CFDictionaryCreateMutableCopy(kCFAllocatorDefault, 0, found);
            else IOR.merge(channels, found, NULL);
            CFRelease(found);
        }
        if (!channels) return values;
        _subscription = IOR.subscribe(NULL, channels, &_channels, 0, NULL);
        CFRelease(channels);
        if (!_subscription || !_channels) return values;
    }
    CFDictionaryRef current = IOR.samples(_subscription, _channels, NULL);
    if (!current) return values;
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime, elapsed = now - _previousReportAt;
    CFDictionaryRef previous = _previousReport;
    _previousReport = current;
    _previousReportAt = now;
    if (!previous) return values;
    NSDictionary *delta = CFBridgingRelease(IOR.delta(previous, current, NULL));
    CFRelease(previous);
    if (elapsed <= 0) return values;

    NSDictionary *tables = TMFrequencyTables();
    NSMutableDictionary<NSString *, NSMutableArray<NSNumber *> *> *clocks = [NSMutableDictionary dictionary];
    NSMutableArray<NSArray *> *cores = [NSMutableArray array];
    BOOL hasMiddle = NO;
    for (id item in delta[@"IOReportChannels"]) {
        CFDictionaryRef channel = (__bridge CFDictionaryRef)item;
        NSString *group = (__bridge NSString *)IOR.group(channel), *name = (__bridge NSString *)IOR.channel(channel);
        if ([group isEqualToString:@"Energy Model"]) {
            NSString *unit = [(__bridge NSString *)IOR.unit(channel) stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
            double scale = [unit isEqualToString:@"nJ"] ? 1e-9 : [unit isEqualToString:@"uJ"] ? 1e-6 : [unit isEqualToString:@"mJ"] ? 1e-3 : 0;
            NSString *key = [name isEqualToString:@"GPU Energy"] ? @"gpuW" : [name isEqualToString:@"CPU Energy"] ? @"cpuW" : [name hasPrefix:@"ANE"] ? @"aneW" : nil;
            if (!key || !scale) continue;
            double watts = IOR.integer(channel, 0) * scale / elapsed;
            if (watts >= 0 && watts < 1000) values[key] = @([values[key] doubleValue] + watts);
            continue;
        }
        BOOL isGPU = [name isEqualToString:@"GPUPH"], isCore = [name containsString:@"CPU"] && [group isEqualToString:@"CPU Stats"];
        if (!isGPU && !isCore) continue;
        NSMutableArray *states = [NSMutableArray array];
        int32_t count = IOR.stateCount(channel);
        for (int32_t i = 0; i < count && i < 128; i++)
            [states addObject:@{ @"name": (__bridge NSString *)IOR.stateName(channel, i) ?: @"", @"residency": @(IOR.stateResidency(channel, i)) }];
        if (isGPU) {
            double ghz = TMWeightedGHz(states, tables[@"gpu"] ?: @[]);
            if (ghz > 0) values[@"gpuGHz"] = @(ghz);
            continue;
        }
        // Lettre qui précède « CPU » : E(fficace), P(erformant), M (intermédiaire). Sur une puce à trois
        // types, les P sont les « super cœurs » et les M les cœurs performants.
        NSRange cpu = [name rangeOfString:@"CPU" options:NSBackwardsSearch];
        NSString *letter = cpu.location ? [name substringWithRange:NSMakeRange(cpu.location - 1, 1)] : @"P";
        if ([letter isEqualToString:@"M"]) hasMiddle = YES;
        double ghz = TMWeightedGHz(states, tables[[letter isEqualToString:@"E"] ? @"eff" : @"perf"] ?: @[]);
        if (ghz > 0) [cores addObject:@[letter, @(ghz)]];
    }
    for (NSArray *core in cores) {
        NSString *kind = [core[0] isEqualToString:@"E"] ? @"effGHz" : ([core[0] isEqualToString:@"P"] && hasMiddle) ? @"superGHz" : @"perfGHz";
        if (!clocks[kind]) clocks[kind] = [NSMutableArray array];
        [clocks[kind] addObject:core[1]];
    }
    for (NSString *kind in clocks) values[kind] = [clocks[kind] valueForKeyPath:@"@avg.self"];
    NSNumber *gpuMax = [tables[@"gpu"] lastObject];
    if (gpuMax) values[@"gpuMaxGHz"] = gpuMax;
    return values;
}

#pragma mark Températures

- (NSDictionary *)thermalValuesInto:(NSMutableDictionary *)info detailed:(BOOL)detailed {
    NSMutableArray *rows = [NSMutableArray array];
    double cpuSum = 0, gpuSum = 0;
    NSUInteger cpuCount = 0, gpuCount = 0;
    for (NSArray *family in TMCoreSensorKeys()) {
        NSString *kind = family[0];
        NSUInteger number = 0;
        for (NSString *key in family[1]) {
            number++;
            double celsius = TMSMCReadNumber(key.UTF8String);
            if (!(celsius > 10 && celsius < 130)) continue;
            [rows addObject:@{ @"kind": kind, @"n": @(number), @"c": @(celsius) }];
            if ([kind isEqualToString:@"super"] || [kind isEqualToString:@"perf"]) { cpuSum += celsius; cpuCount++; }
            if ([kind isEqualToString:@"gpu"]) { gpuSum += celsius; gpuCount++; }
        }
    }
    if (detailed) {
        double ssd = TMSensorCelsiusNamed(@"NAND");
        if (ssd > 0) [rows addObject:@{ @"kind": @"ssd", @"n": @1, @"c": @(ssd) }];
        if (rows.count) info[@"temps"] = rows;
        NSMutableArray *fans = [NSMutableArray array];
        double count = TMSMCReadNumber("FNum");
        for (NSUInteger i = 0; count >= 1 && i < MIN((NSUInteger)count, 8); i++) {
            double (^read)(const char *) = ^double(const char *suffix) {
                return TMSMCReadNumber([NSString stringWithFormat:@"F%lu%s", (unsigned long)i, suffix].UTF8String);
            };
            double rpm = read("Ac"), low = read("Mn"), high = read("Mx");
            if (isnan(rpm)) continue;
            NSMutableDictionary *fan = [@{ @"rpm": @(round(rpm)) } mutableCopy];
            if (high > low) fan[@"percent"] = @(round(100 * MIN(1, MAX(0, (rpm - low) / (high - low)))));
            [fans addObject:fan];
        }
        if (fans.count) info[@"fans"] = fans;
    }
    NSMutableDictionary *values = [NSMutableDictionary dictionary];
    if (cpuCount) values[@"cpuC"] = @(cpuSum / cpuCount);
    if (gpuCount) values[@"gpuC"] = @(gpuSum / gpuCount);
    return values;
}

#pragma mark Processus

static NSString *TMPathForPid(pid_t pid) {
    char buffer[PROC_PIDPATHINFO_MAXSIZE];
    return proc_pidpath(pid, buffer, sizeof(buffer)) > 0 ? @(buffer) : nil;
}

// /bin/ps et non libproc : un processus d'un autre utilisateur (WindowServer, démons) n'est lisible que
// par root, et ps l'est. La mémoire de nos propres processus vient de libproc, plus juste que la RSS.
- (void)addProcessesTo:(NSMutableDictionary *)info {
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/bin/ps"];
    task.arguments = @[@"-axo", @"pid=,time=,rss=,comm="];
    task.environment = @{ @"LC_ALL": @"C" };
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:nil]) return;
    NSData *data = [pipe.fileHandleForReading readDataToEndOfFile];
    [task waitUntilExit];
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime, elapsed = now - _previousCPUAt;
    NSMutableDictionary<NSNumber *, NSNumber *> *times = [NSMutableDictionary dictionary];
    NSMutableArray *processes = [NSMutableArray array];
    double cores = MAX(1, (double)NSProcessInfo.processInfo.processorCount);
    for (NSString *line in [text componentsSeparatedByString:@"\n"]) {
        NSScanner *scanner = [NSScanner scannerWithString:line];
        int pid = 0;
        NSString *time = nil;
        long long rss = 0;
        if (![scanner scanInt:&pid] || ![scanner scanUpToCharactersFromSet:NSCharacterSet.whitespaceCharacterSet intoString:&time]
            || ![scanner scanLongLong:&rss]) continue;
        NSString *path = [[line substringFromIndex:scanner.scanLocation] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
        double seconds = TMParsePSTime(time);
        if (seconds < 0 || !path.length || pid == task.processIdentifier) continue;
        times[@(pid)] = @(seconds);
        struct rusage_info_v2 usage;
        double bytes = proc_pid_rusage(pid, RUSAGE_INFO_V2, (rusage_info_t *)&usage) == 0 ? (double)usage.ri_phys_footprint : rss * 1024.0;
        NSNumber *before = _previousCPU[@(pid)];
        double percent = before && elapsed > 0 ? MAX(0, seconds - before.doubleValue) / elapsed / cores * 100 : 0;
        [processes addObject:@{ @"path": path, @"name": path.lastPathComponent, @"cpu": @(percent), @"mem": @(bytes) }];
    }
    BOOL measured = _previousCPU != nil;
    // Horloge de ps au centième de seconde : en dessous d'une seconde d'écart, on garde l'ancien point.
    if (!measured || elapsed >= 1) { _previousCPU = times; _previousCPUAt = now; }
    if (measured) info[@"cpuProcs"] = TMGroupByApp(processes, @"cpu", 12);
    info[@"memProcs"] = TMGroupByApp(processes, @"mem", 12);
}

// Temps GPU cumulé de chaque client de l'accélérateur, tel que le pilote le publie au registre.
- (NSArray *)gpuProcesses {
    io_iterator_t accelerators = IO_OBJECT_NULL;
    if (IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("IOAccelerator"), &accelerators) != KERN_SUCCESS) return nil;
    NSMutableDictionary<NSNumber *, NSNumber *> *times = [NSMutableDictionary dictionary];
    io_object_t accelerator;
    while ((accelerator = IOIteratorNext(accelerators))) {
        io_iterator_t clients = IO_OBJECT_NULL;
        if (IORegistryEntryGetChildIterator(accelerator, kIOServicePlane, &clients) == KERN_SUCCESS) {
            io_object_t client;
            while ((client = IOIteratorNext(clients))) {
                id creator = CFBridgingRelease(IORegistryEntryCreateCFProperty(client, CFSTR("IOUserClientCreator"), kCFAllocatorDefault, 0));
                id usage = CFBridgingRelease(IORegistryEntryCreateCFProperty(client, CFSTR("AppUsage"), kCFAllocatorDefault, 0));
                IOObjectRelease(client);
                if (![creator isKindOfClass:NSString.class] || ![usage isKindOfClass:NSArray.class] || ![creator hasPrefix:@"pid "]) continue;
                int pid = [creator substringFromIndex:4].intValue;
                double total = [times[@(pid)] doubleValue];
                for (NSDictionary *queue in usage)
                    if ([queue isKindOfClass:NSDictionary.class]) total += [queue[@"accumulatedGPUTime"] doubleValue];
                times[@(pid)] = @(total);
            }
            IOObjectRelease(clients);
        }
        IOObjectRelease(accelerator);
    }
    IOObjectRelease(accelerators);
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime, elapsed = now - _previousGPUAt;
    NSDictionary *previous = _previousGPU;
    _previousGPU = times;
    _previousGPUAt = now;
    if (!previous || elapsed <= 0) return nil;
    NSMutableArray *processes = [NSMutableArray array];
    [times enumerateKeysAndObjectsUsingBlock:^(NSNumber *pid, NSNumber *total, BOOL *stop) {
        NSNumber *before = previous[pid];
        double nanoseconds = before ? total.doubleValue - before.doubleValue : 0;
        NSString *path = nanoseconds > 0 ? TMPathForPid(pid.intValue) : nil;
        if (path) [processes addObject:@{ @"path": path, @"name": path.lastPathComponent, @"gpu": @(MIN(100, nanoseconds / 1e9 / elapsed * 100)) }];
    }];
    return TMGroupByApp(processes, @"gpu", 10);
}

// Lectures et écritures par app. Limité aux processus de l'utilisateur : le noyau refuse les autres.
- (NSArray *)diskProcesses {
    int capacity = proc_listallpids(NULL, 0) + 64;
    pid_t *pids = calloc((size_t)MAX(capacity, 64), sizeof(pid_t));
    int filled = proc_listallpids(pids, MAX(capacity, 64) * (int)sizeof(pid_t));
    NSMutableDictionary<NSNumber *, NSArray<NSNumber *> *> *totals = [NSMutableDictionary dictionary];
    for (int i = 0; i < filled; i++) {
        struct rusage_info_v2 usage;
        if (!pids[i] || proc_pid_rusage(pids[i], RUSAGE_INFO_V2, (rusage_info_t *)&usage) != 0) continue;
        totals[@(pids[i])] = @[@(usage.ri_diskio_bytesread), @(usage.ri_diskio_byteswritten)];
    }
    free(pids);
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime, elapsed = now - _previousDiskAt;
    NSDictionary *previous = _previousDisk;
    _previousDisk = totals;
    _previousDiskAt = now;
    if (!previous || elapsed <= 0) return nil;
    NSMutableArray *processes = [NSMutableArray array];
    for (NSNumber *pid in totals) {
        NSArray<NSNumber *> *before = previous[pid], *after = totals[pid];
        if (!before) continue;
        double read = MAX(0, after[0].doubleValue - before[0].doubleValue) / elapsed;
        double write = MAX(0, after[1].doubleValue - before[1].doubleValue) / elapsed;
        NSString *path = read + write > 0 ? TMPathForPid(pid.intValue) : nil;
        if (path) [processes addObject:@{ @"path": path, @"name": path.lastPathComponent, @"rx": @(read), @"tx": @(write), @"sum": @(read + write) }];
    }
    return TMGroupTransfers(processes, 10);
}

// Volumes que l'utilisateur peut éjecter (SSD externes, clés, images disque).
- (NSArray *)ejectableVolumes {
    NSArray *keys = @[NSURLVolumeIsEjectableKey, NSURLVolumeIsRemovableKey, NSURLVolumeIsInternalKey, NSURLVolumeIsRootFileSystemKey, NSURLVolumeIsLocalKey];
    NSMutableArray *paths = [NSMutableArray array];
    for (NSURL *url in [NSFileManager.defaultManager mountedVolumeURLsIncludingResourceValuesForKeys:keys options:NSVolumeEnumerationSkipHiddenVolumes])
        if (TMVolumeCanEject(url)) [paths addObject:url.path];
    return paths;
}

#pragma mark Périphériques sans fil

// Souris, clavier et trackpad Apple : leur pilote publie la charge au registre.
- (NSArray *)wirelessDevices {
    NSMutableArray *devices = [NSMutableArray array];
    io_iterator_t iterator = IO_OBJECT_NULL;
    if (IOServiceGetMatchingServices(kIOMainPortDefault, IOServiceMatching("AppleDeviceManagementHIDEventService"), &iterator) != KERN_SUCCESS) return devices;
    io_object_t service;
    while ((service = IOIteratorNext(iterator))) {
        id percent = CFBridgingRelease(IORegistryEntryCreateCFProperty(service, CFSTR("BatteryPercent"), kCFAllocatorDefault, 0));
        id name = CFBridgingRelease(IORegistryEntryCreateCFProperty(service, CFSTR("Product"), kCFAllocatorDefault, 0));
        IOObjectRelease(service);
        if (![percent isKindOfClass:NSNumber.class] || [percent intValue] <= 0 || [percent intValue] > 100) continue;
        [devices addObject:@{ @"name": [name isKindOfClass:NSString.class] && [name length] ? name : @"Bluetooth", @"percent": percent }];
    }
    IOObjectRelease(iterator);
    return devices;
}

#pragma mark Réseau

// nettop tourne en continu tant que le popup Réseau est ouvert : un lancement par relevé coûterait
// plusieurs secondes à chaque fois. Durée bornée (30 relevés, une minute) puis relancé : si Status
// disparaît sans l'arrêter, un nettop sans limite resterait seul à occuper un cœur.
- (void)updateNettop {
    BOOL needed = [_wanted containsObject:@"network.processes"];
    if (needed == (_nettop != nil) || (needed && _nettopFailures >= 3)) return;
    if (!needed) {
        _nettop.terminationHandler = nil;
        _nettopOutput.readabilityHandler = nil;
        [_nettop terminate];
        _nettop = nil;
        _nettopOutput = nil;
        _netRows = nil;
        return;
    }
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/nettop"];
    task.arguments = @[@"-P", @"-L", @"30", @"-s", @"2", @"-x", @"-J", @"bytes_in,bytes_out"];
    // Pseudo-terminal en sortie : vers un tube, nettop retient ses lignes par blocs de 16 Ko, soit
    // plusieurs relevés de retard.
    int master = -1, slave = -1;
    if (openpty(&master, &slave, NULL, NULL, NULL) != 0) return;
    struct termios mode;
    if (tcgetattr(slave, &mode) == 0) { cfmakeraw(&mode); tcsetattr(slave, TCSANOW, &mode); }
    NSFileHandle *output = [[NSFileHandle alloc] initWithFileDescriptor:master closeOnDealloc:YES];
    task.standardOutput = [[NSFileHandle alloc] initWithFileDescriptor:slave closeOnDealloc:YES];
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    // Entrée laissée ouverte et muette : sur /dev/null, nettop relit la fin de fichier en boucle et
    // occupe un cœur entier (mesuré).
    task.standardInput = [NSPipe pipe];
    _nettopBuffer = [NSMutableData data];
    _netCurrent = [NSMutableDictionary dictionary];
    _netPrevious = nil;
    __weak typeof(self) weakOwner = self;
    dispatch_queue_t owner = _queue;
    task.terminationHandler = ^(NSTask *ended) {
        dispatch_async(owner, ^{
            typeof(self) self = weakOwner;
            if (!self || self->_nettop != ended) return;
            self->_nettop = nil;
            self->_nettopOutput.readabilityHandler = nil;
            self->_nettopOutput = nil;
            // Fin normale (une minute) : la relève part tout de suite. Arrêt précoce : on espace, puis on renonce
            // jusqu'à la prochaine ouverture du popup, plutôt que de le relancer en boucle.
            if (NSProcessInfo.processInfo.systemUptime - self->_nettopStartedAt > 10) { self->_nettopFailures = 0; [self updateNettop]; return; }
            self->_nettopFailures++;
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * self->_nettopFailures) * NSEC_PER_SEC), owner, ^{ [weakOwner updateNettop]; });
        });
    };
    if (![task launchAndReturnError:nil]) return;
    _nettop = task;
    _nettopStartedAt = NSProcessInfo.processInfo.systemUptime;
    _nettopOutput = output;
    __weak typeof(self) weakSelf = self;
    dispatch_queue_t queue = _queue;
    output.readabilityHandler = ^(NSFileHandle *handle) {
        // read() et non availableData : la fin d'un pseudo-terminal est une erreur EIO, qui lèverait
        // une exception.
        char bytes[16384];
        ssize_t count = read(handle.fileDescriptor, bytes, sizeof(bytes));
        if (count <= 0) { handle.readabilityHandler = nil; return; }
        NSData *chunk = [NSData dataWithBytes:bytes length:(NSUInteger)count];
        dispatch_async(queue, ^{ [weakSelf consumeNettop:chunk]; });
    };
}

- (void)consumeNettop:(NSData *)chunk {
    if (!_nettop) return;
    [_nettopBuffer appendData:chunk];
    NSRange end;
    while ((end = [_nettopBuffer rangeOfData:[NSData dataWithBytes:"\n" length:1] options:0 range:NSMakeRange(0, _nettopBuffer.length)]).location != NSNotFound) {
        NSString *line = [[NSString alloc] initWithData:[_nettopBuffer subdataWithRange:NSMakeRange(0, end.location)] encoding:NSUTF8StringEncoding];
        [_nettopBuffer replaceBytesInRange:NSMakeRange(0, end.location + 1) withBytes:NULL length:0];
        if ([line hasPrefix:@",bytes_in"]) { [self closeNettopSample]; continue; }  // l'en-tête ouvre un relevé
        NSDictionary *row = line ? TMParseNettopLine(line) : nil;
        if (row) _netCurrent[row[@"pid"]] = row;
    }
}

- (void)closeNettopSample {
    if (!_netCurrent.count) return;
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime, elapsed = now - _netPreviousAt;
    if (_netPrevious && elapsed > 0.2) {
        NSMutableArray *processes = [NSMutableArray array];
        for (NSNumber *pid in _netCurrent) {
            NSDictionary *row = _netCurrent[pid], *before = _netPrevious[pid];
            if (!before) continue;
            double rx = MAX(0, [row[@"rx"] doubleValue] - [before[@"rx"] doubleValue]) / elapsed;
            double tx = MAX(0, [row[@"tx"] doubleValue] - [before[@"tx"] doubleValue]) / elapsed;
            if (rx + tx <= 0) continue;
            NSString *path = TMPathForPid(pid.intValue);
            [processes addObject:@{ @"path": path ?: @"", @"name": path.lastPathComponent ?: row[@"name"], @"rx": @(rx), @"tx": @(tx), @"sum": @(rx + tx) }];
        }
        _netRows = TMGroupTransfers(processes, 10);
    }
    _netPrevious = _netCurrent;
    _netPreviousAt = now;
    _netCurrent = [NSMutableDictionary dictionary];
}

- (NSDictionary *)networkIdentity {
    NSMutableDictionary *net = [NSMutableDictionary dictionary];
    SCDynamicStoreRef store = SCDynamicStoreCreate(NULL, CFSTR("com.raphael.status"), NULL, NULL);
    NSString *primary = nil, *router = @"";
    if (store) {
        for (NSString *key in @[@"State:/Network/Global/IPv4", @"State:/Network/Global/IPv6"]) {
            NSDictionary *global = CFBridgingRelease(SCDynamicStoreCopyValue(store, (__bridge CFStringRef)key));
            if (!primary) primary = global[@"PrimaryInterface"];
            if ([global[@"Router"] isKindOfClass:NSString.class]) router = [router stringByAppendingFormat:@"|%@", global[@"Router"]];
        }
        CFRelease(store);
    }
    // Nom lisible et type de l'interface principale (« Wi-Fi », « Ethernet »).
    if (primary) {
        NSString *label = primary, *kind = @"other";
        for (id item in (NSArray *)CFBridgingRelease(SCNetworkInterfaceCopyAll())) {
            SCNetworkInterfaceRef interface = (__bridge SCNetworkInterfaceRef)item;
            if (![(__bridge NSString *)SCNetworkInterfaceGetBSDName(interface) isEqualToString:primary]) continue;
            label = (__bridge NSString *)SCNetworkInterfaceGetLocalizedDisplayName(interface) ?: primary;
            CFStringRef type = SCNetworkInterfaceGetInterfaceType(interface);
            if (type && CFEqual(type, kSCNetworkInterfaceTypeIEEE80211)) kind = @"wifi";
            else if (type && CFEqual(type, kSCNetworkInterfaceTypeEthernet)) kind = @"ethernet";
        }
        NSMutableDictionary *link = [@{ @"id": primary, @"name": label, @"kind": kind } mutableCopy];
        if ([kind isEqualToString:@"wifi"]) {
            // Signal, débit et bande : lisibles sans autorisation. Le nom du réseau, lui, exigerait la
            // localisation : Status ne la demande pas.
            CWInterface *wifi = [CWWiFiClient.sharedWiFiClient interfaceWithName:primary];
            if (wifi.rssiValue < 0) link[@"rssi"] = @(wifi.rssiValue);
            if (wifi.transmitRate > 0) link[@"rate"] = @(wifi.transmitRate);
            CWChannelBand band = wifi.wlanChannel.channelBand;
            if (band == kCWChannelBand2GHz) link[@"band"] = @"2.4";
            else if (band == kCWChannelBand5GHz) link[@"band"] = @"5";
            else if (band == kCWChannelBand6GHz) link[@"band"] = @"6";
        }
        net[@"primary"] = link;
    }
    // Adresses de l'interface principale : l'IPv4, puis une IPv6 stable et routable.
    NSString *v4 = nil, *v6 = nil;
    struct ifaddrs *addresses = NULL;
    if (primary && getifaddrs(&addresses) == 0) {
        for (struct ifaddrs *entry = addresses; entry; entry = entry->ifa_next) {
            if (!entry->ifa_addr || ![primary isEqualToString:@(entry->ifa_name)]) continue;
            char text[INET6_ADDRSTRLEN];
            if (entry->ifa_addr->sa_family == AF_INET && !v4) {
                if (inet_ntop(AF_INET, &((struct sockaddr_in *)entry->ifa_addr)->sin_addr, text, sizeof(text))) v4 = @(text);
            } else if (entry->ifa_addr->sa_family == AF_INET6 && !v6) {
                struct in6_addr *address = &((struct sockaddr_in6 *)entry->ifa_addr)->sin6_addr;
                if (IN6_IS_ADDR_LINKLOCAL(address) || IN6_IS_ADDR_LOOPBACK(address)) continue;
                if (inet_ntop(AF_INET6, address, text, sizeof(text))) v6 = @(text);
            }
        }
        freeifaddrs(addresses);
    }
    NSMutableArray *local = [NSMutableArray array];
    if (v4) [local addObject:v4];
    if (v6) [local addObject:v6];
    if (local.count) net[@"ips"] = local;
    NSArray *vpns = [self connectedVPNs];
    if (vpns.count) net[@"vpns"] = vpns;

    // Interface, passerelle et adresses : deux réseaux qui donnent la même adresse privée ne se confondent pas.
    [self refreshPublicAddressForInterface:primary signature:[NSString stringWithFormat:@"%@%@|%@", primary, router, [local componentsJoinedByString:@"|"]]];
    NSMutableArray *remote = [NSMutableArray array];
    for (NSDictionary *found in @[_public4 ?: @{}, _public6 ?: @{}]) if (found[@"ip"]) [remote addObject:found[@"ip"]];
    if ([_wanted containsObject:@"network.publicip"] && remote.count) {
        net[@"publicIPs"] = remote;
        NSString *country = _public4[@"country"] ?: _public6[@"country"];
        if (country.length) net[@"country"] = country;
    }
    return net;
}

- (NSArray *)connectedVPNs {
    NSMutableArray *vpns = [NSMutableArray array];
    SCPreferencesRef preferences = SCPreferencesCreate(NULL, CFSTR("com.raphael.status"), NULL);
    if (!preferences) return vpns;
    for (id item in (NSArray *)CFBridgingRelease(SCNetworkServiceCopyAll(preferences))) {
        SCNetworkServiceRef service = (__bridge SCNetworkServiceRef)item;
        SCNetworkInterfaceRef interface = SCNetworkServiceGetInterface(service);
        NSString *type = interface ? (__bridge NSString *)SCNetworkInterfaceGetInterfaceType(interface) : nil;
        if (![@[@"VPN", @"PPP", @"IPSec"] containsObject:type ?: @""]) continue;
        SCNetworkConnectionRef connection = SCNetworkConnectionCreateWithServiceID(NULL, SCNetworkServiceGetServiceID(service), NULL, NULL);
        if (!connection) continue;
        if (SCNetworkConnectionGetStatus(connection) == kSCNetworkConnectionConnected) {
            NSMutableDictionary *vpn = [@{ @"name": (__bridge NSString *)SCNetworkServiceGetName(service) ?: @"VPN" } mutableCopy];
            NSDictionary *status = CFBridgingRelease(SCNetworkConnectionCopyExtendedStatus(connection));
            id changed = status[@"LastStatusChangeTime"];
            if ([changed isKindOfClass:NSDate.class]) vpn[@"seconds"] = @(MAX(0, -[changed timeIntervalSinceNow]));
            [vpns addObject:vpn];
        }
        CFRelease(connection);
    }
    CFRelease(preferences);
    return vpns;
}

// Au plus une demande toutes les dix minutes, ou dès que le réseau change. La requête ne porte aucune
// donnée : le serveur renvoie l'adresse d'où elle vient et le pays correspondant.
- (void)refreshPublicAddressForInterface:(NSString *)primary signature:(NSString *)signature {
    if (!primary) { _public4 = _public6 = nil; _publicFor = nil; return; }  // hors ligne : l'ancienne adresse ne vaut plus rien
    if (![_wanted containsObject:@"network.publicip"]) return;
    NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
    BOOL moved = ![signature isEqualToString:_publicFor ?: @""];
    if (!moved && _publicAt && now - _publicAt < 600) return;
    if (moved) _public4 = _public6 = nil;
    _publicFor = [signature copy];
    _publicAt = now;
    static NSURLSession *session;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSURLSessionConfiguration *configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration;
        configuration.timeoutIntervalForRequest = 6;
        configuration.HTTPAdditionalHeaders = @{ @"User-Agent": @"curl/8" };
        session = [NSURLSession sessionWithConfiguration:configuration];
    });
    __weak typeof(self) weakSelf = self;
    dispatch_queue_t queue = _queue;
    for (NSString *host in @[@"1.1.1.1", @"[2606:4700:4700::1111]"]) {
        NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"https://%@/cdn-cgi/trace", host]];
        [[session dataTaskWithURL:url completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            NSString *text = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
            NSDictionary *found = text ? TMParseTrace(text) : nil;
            dispatch_async(queue, ^{
                typeof(self) self = weakSelf;
                if (!self || ![(self->_publicFor ?: @"") isEqualToString:signature]) return;  // réseau changé entre-temps
                if ([host hasPrefix:@"["]) self->_public6 = found; else self->_public4 = found;
            });
        }] resume];
    }
}

#pragma mark Icônes

- (NSDictionary<NSString *, NSString *> *)iconsIncludingSent:(BOOL)all {
    if (all) [_sentIcons removeAllObjects];
    NSMutableOrderedSet<NSString *> *paths = [NSMutableOrderedSet orderedSetWithArray:TMPanelApps().allValues];
    for (NSString *list in @[@"cpuProcs", @"memProcs", @"gpuProcs", @"netProcs", @"diskProcs"])
        for (NSDictionary *row in self.latest[list]) if ([row[@"path"] length]) [paths addObject:row[@"path"]];
    NSMutableDictionary *icons = [NSMutableDictionary dictionary];
    for (NSString *path in paths) {
        if ([_sentIcons containsObject:path]) continue;
        if (!_iconCache[path]) _iconCache[path] = TMIconDataURI(path) ?: @"";
        if (_iconCache[path].length) icons[path] = _iconCache[path];
        [_sentIcons addObject:path];
    }
    return icons;
}

static NSString *TMIconDataURI(NSString *path) {
    NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:path];
    if (!icon) return nil;
    NSInteger side = 36;
    NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:side pixelsHigh:side bitsPerSample:8
        samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSCalibratedRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext.currentContext = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
    NSGraphicsContext.currentContext.imageInterpolation = NSImageInterpolationHigh;
    [icon drawInRect:NSMakeRect(0, 0, side, side) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1];
    [NSGraphicsContext restoreGraphicsState];
    NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    return png ? [@"data:image/png;base64," stringByAppendingString:[png base64EncodedStringWithOptions:0]] : nil;
}

@end
