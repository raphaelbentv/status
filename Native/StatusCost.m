#import "StatusCost.h"
#import "StatusQuota.h"  // TMNumber

NSString *const TMPricesAsOfDate = @"24 décembre 2026";
const double TMEurPerUsd = 0.92;            // 1 $ ≈ 0,92 € — taux indicatif du 19 juillet 2026
NSString *const TMFxAsOfDate = @"19 juillet 2026";

double TMCostForTokens(TMTokens t, TMPrices p, TMCostProvider provider) {
    if (provider == TMCostProviderOpenAI) {
        // OpenAI : cached_input est un SOUS-ENSEMBLE d'input_tokens. On facture la part non cachée
        // au tarif plein, la part cachée au tarif réduit. cacheWrite n'existe pas côté OpenAI.
        double fullInput = MAX(t.input - t.cacheRead, 0);
        return (fullInput * p.input + t.cacheRead * p.cacheRead + t.output * p.output) / 1e6;
    }
    // Claude : compartiments DISJOINTS, on somme chacun à son tarif. Les écritures de cache 5 min
    // (1,25× input) et 1 h (2× input) sont facturées séparément.
    return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead
          + t.cacheWrite * p.cacheWrite + t.cacheWrite1h * p.cacheWrite1h) / 1e6;
}

BOOL TMParseClaudeUsageLine(NSDictionary *line, TMTokens *outTokens, NSString **outModel) {
    if (![line isKindOfClass:NSDictionary.class]) return NO;
    NSDictionary *message = [line[@"message"] isKindOfClass:NSDictionary.class] ? line[@"message"] : nil;
    NSDictionary *usage = [message[@"usage"] isKindOfClass:NSDictionary.class] ? message[@"usage"] : nil;
    if (!usage) return NO;
    // Les écritures de cache se répartissent 5 min / 1 h dans `cache_creation`. Une réponse en
    // plusieurs itérations (outil conseiller) ne détaille au niveau haut que la PREMIÈRE itération,
    // alors que cache_creation_input_tokens les somme toutes : on somme alors le détail de chaque
    // itération `message`. Tout reliquat non détaillé (anciens journaux) est rangé en 5 min —
    // prudent, c'est le tarif le plus bas —, jamais ignoré.
    NSDictionary *cc = [usage[@"cache_creation"] isKindOfClass:NSDictionary.class] ? usage[@"cache_creation"] : nil;
    NSArray *iterations = [usage[@"iterations"] isKindOfClass:NSArray.class] ? usage[@"iterations"] : nil;
    double write5m = 0, write1h = 0;
    BOOL detailed = iterations.count > 0;  // chaque itération `message` porte-t-elle son détail ?
    for (NSDictionary *it in iterations) {
        if (![it isKindOfClass:NSDictionary.class] || ![it[@"type"] isEqual:@"message"]) continue;
        NSDictionary *icc = [it[@"cache_creation"] isKindOfClass:NSDictionary.class] ? it[@"cache_creation"] : nil;
        if (!icc && TMNumber(it[@"cache_creation_input_tokens"]) > 0) { detailed = NO; break; }
        write5m += TMNumber(icc[@"ephemeral_5m_input_tokens"]);
        write1h += TMNumber(icc[@"ephemeral_1h_input_tokens"]);
    }
    if (!detailed) write5m = write1h = 0;
    if (!detailed && cc) {
        write5m = TMNumber(cc[@"ephemeral_5m_input_tokens"]);
        write1h = TMNumber(cc[@"ephemeral_1h_input_tokens"]);
    }
    write5m += MAX(TMNumber(usage[@"cache_creation_input_tokens"]) - write5m - write1h, 0);
    if (outTokens) *outTokens = (TMTokens){
        .input = TMNumber(usage[@"input_tokens"]),
        .output = TMNumber(usage[@"output_tokens"]),
        .cacheRead = TMNumber(usage[@"cache_read_input_tokens"]),
        .cacheWrite = write5m,
        .cacheWrite1h = write1h,
    };
    if (outModel) *outModel = [message[@"model"] isKindOfClass:NSString.class] ? message[@"model"] : nil;
    return YES;
}

NSArray<NSDictionary *> *TMParseClaudeExtraIterations(NSDictionary *line) {
    NSMutableArray *out = [NSMutableArray array];
    NSDictionary *message = [line isKindOfClass:NSDictionary.class] && [line[@"message"] isKindOfClass:NSDictionary.class] ? line[@"message"] : nil;
    NSDictionary *usage = [message[@"usage"] isKindOfClass:NSDictionary.class] ? message[@"usage"] : nil;
    NSArray *iterations = [usage[@"iterations"] isKindOfClass:NSArray.class] ? usage[@"iterations"] : nil;
    for (NSDictionary *it in iterations) {
        if (![it isKindOfClass:NSDictionary.class] || [it[@"type"] isEqual:@"message"]) continue;
        NSDictionary *icc = [it[@"cache_creation"] isKindOfClass:NSDictionary.class] ? it[@"cache_creation"] : nil;
        double w5 = TMNumber(icc[@"ephemeral_5m_input_tokens"]), w1h = TMNumber(icc[@"ephemeral_1h_input_tokens"]);
        w5 += MAX(TMNumber(it[@"cache_creation_input_tokens"]) - w5 - w1h, 0);
        TMTokens t = { .input = TMNumber(it[@"input_tokens"]), .output = TMNumber(it[@"output_tokens"]),
                       .cacheRead = TMNumber(it[@"cache_read_input_tokens"]), .cacheWrite = w5, .cacheWrite1h = w1h };
        NSString *model = [it[@"model"] isKindOfClass:NSString.class] ? it[@"model"] : @"";
        [out addObject:@{ @"model": model, @"tokens": [NSValue valueWithBytes:&t objCType:@encode(TMTokens)] }];
    }
    return out;
}

static TMTokens TMCodexTokens(NSDictionary *usage);

BOOL TMParseCodexTokenCount(NSDictionary *info, TMTokens *outTokens, NSString **outModel) {
    if (![info isKindOfClass:NSDictionary.class]) return NO;
    NSDictionary *total = [info[@"total_token_usage"] isKindOfClass:NSDictionary.class] ? info[@"total_token_usage"] : nil;
    if (!total) return NO;
    if (outTokens) *outTokens = TMCodexTokens(total);
    if (outModel) *outModel = [info[@"model"] isKindOfClass:NSString.class] ? info[@"model"] : nil;
    return YES;
}

// Un identifiant porte parfois une date en suffixe (claude-haiku-4-5-20251001, gpt-…-2026-10-01).
static BOOL TMIsDateSuffix(NSString *suffix) {
    static NSRegularExpression *re; static dispatch_once_t once;
    dispatch_once(&once, ^{ re = [NSRegularExpression regularExpressionWithPattern:@"^-(\\d{8}|\\d{4}-\\d{2}-\\d{2})$" options:0 error:nil]; });
    return [re numberOfMatchesInString:suffix options:0 range:NSMakeRange(0, suffix.length)] == 1;
}

BOOL TMPricesForModel(NSString *model, TMPrices *outPrices) {
    if (![model isKindOfClass:NSString.class] || !model.length) return NO;
    // Tarifs standard par 1M de tokens, relevés le 24 décembre 2026 sur les pages officielles :
    //   https://platform.claude.com/docs/en/about-claude/pricing
    //   https://developers.openai.com/api/docs/pricing
    // Modèle inconnu → NO, jamais un prix fabriqué : ses tokens seront comptés à part.
    static NSDictionary<NSString *, NSArray<NSNumber *> *> *table;  // [input, output, cacheRead, write5m, write1h]
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        // Claude : écriture de cache 5 min à 1,25× l'input, 1 h à 2×. La lecture de cache n'est plus
        // un multiple fixe : 0,1× en général, 0,05× sur Opus et Sonnet 5.5 et 5.6, 0,025× sur Fable
        // 5.1 et 5.2 — d'où une ligne par version, jamais un tarif hérité de la version précédente.
        // OpenAI : pas d'écriture de cache facturée (colonnes inutilisées, laissées à 0).
        table = @{
            @"claude-fable-5-2":  @[@8.0,  @40.0, @0.20,  @10.0,   @16.0],
            @"claude-fable-5-1":  @[@10.0, @50.0, @0.25,  @12.50,  @20.0],
            @"claude-fable-5":    @[@10.0, @50.0, @1.0,   @12.50,  @20.0],
            // Mythos : mêmes tarifs que la Fable de même version (accès restreint).
            @"claude-mythos-5-2": @[@8.0,  @40.0, @0.20,  @10.0,   @16.0],
            @"claude-mythos-5-1": @[@10.0, @50.0, @0.25,  @12.50,  @20.0],
            @"claude-mythos-5":   @[@10.0, @50.0, @1.0,   @12.50,  @20.0],
            @"claude-opus-5-6":   @[@4.0,  @20.0, @0.20,  @5.0,    @8.0],
            @"claude-opus-5-5":   @[@4.0,  @20.0, @0.20,  @5.0,    @8.0],
            @"claude-opus-5":     @[@5.0,  @25.0, @0.5,   @6.25,   @10.0],
            @"claude-opus-4-8":   @[@5.0,  @25.0, @0.5,   @6.25,   @10.0],
            @"claude-opus-4-7":   @[@5.0,  @25.0, @0.5,   @6.25,   @10.0],
            @"claude-opus-4-6":   @[@5.0,  @25.0, @0.5,   @6.25,   @10.0],
            @"claude-opus-4-5":   @[@5.0,  @25.0, @0.5,   @6.25,   @10.0],
            @"claude-sonnet-5-6": @[@2.0,  @10.0, @0.10,  @2.50,   @4.0],
            @"claude-sonnet-5-5": @[@2.0,  @10.0, @0.10,  @2.50,   @4.0],
            @"claude-sonnet-5":   @[@2.0,  @10.0, @0.2,   @2.50,   @4.0],    // le tarif d'introduction est devenu le tarif normal
            @"claude-sonnet-4-6": @[@3.0,  @15.0, @0.3,   @3.75,   @6.0],
            @"claude-sonnet-4-5": @[@3.0,  @15.0, @0.3,   @3.75,   @6.0],
            // Haiku 5.5 : tarif des prompts jusqu'à 100 000 tokens ; au-delà, voir TMPricesForRequest.
            @"claude-haiku-5-5":  @[@0.10, @0.50, @0.01,  @0.125,  @0.20],
            @"claude-haiku-4-5":  @[@1.0,  @5.0,  @0.1,   @1.25,   @2.0],
            // OpenAI, contexte court (≤ 272 000 tokens d'entrée) ; au-delà, voir TMPricesForRequest.
            @"gpt-6.3-astra":     @[@8.0,  @40.0, @0.40,  @0, @0],
            @"gpt-6.2-astra":     @[@8.0,  @40.0, @0.40,  @0, @0],
            @"gpt-6.2-sol":       @[@2.0,  @10.0, @0.10,  @0, @0],
            @"gpt-6.1-sol":       @[@2.0,  @10.0, @0.10,  @0, @0],
            @"gpt-6.1-terra":     @[@1.0,  @5.0,  @0.05,  @0, @0],
            @"gpt-6-astra":       @[@10.0, @50.0, @1.0,   @0, @0],
            @"gpt-6-sol":         @[@2.0,  @10.0, @0.20,  @0, @0],
            @"gpt-6-luna":        @[@0.10, @0.50, @0.01,  @0, @0],
            @"gpt-5.6-sol":       @[@5.0,  @30.0, @0.5,   @0, @0],
            @"gpt-5.6-terra":     @[@2.0,  @12.0, @0.2,   @0, @0],
            @"gpt-5.6-luna":      @[@0.2,  @1.2,  @0.02,  @0, @0],
            @"gpt-5.5":           @[@5.0,  @30.0, @0.5,   @0, @0],
            @"gpt-5.4":           @[@2.5,  @15.0, @0.25,  @0, @0],
            @"gpt-5.3-codex-spark": @[@1.75, @14.0, @0.175, @0, @0],         // relevé de juillet 2026, absent de la page depuis
        };
    });
    // Seul un suffixe de date est toléré. Un simple préfixe ferait hériter « claude-opus-5-5 » du
    // tarif de « claude-opus-5 » : c'est ainsi que Fable 5.2 et Sonnet 5.5 ont été chiffrés au
    // tarif de leur prédécesseur. Une version inconnue reste « non tarifée », donc visible.
    NSArray<NSNumber *> *prices = table[model];
    if (!prices) {
        for (NSString *known in table) {
            if ([model hasPrefix:known] && TMIsDateSuffix([model substringFromIndex:known.length])) { prices = table[known]; break; }
        }
    }
    if (!prices) return NO;
    if (outPrices) *outPrices = (TMPrices){ prices[0].doubleValue, prices[1].doubleValue,
                                            prices[2].doubleValue, prices[3].doubleValue,
                                            prices[4].doubleValue };
    return YES;
}

// `model` est `known`, éventuellement suivi d'un suffixe de date.
static BOOL TMModelIs(NSString *model, NSString *known) {
    return [model isEqual:known] || ([model hasPrefix:known] && TMIsDateSuffix([model substringFromIndex:known.length]));
}

static TMPrices TMScalePrices(TMPrices p, double input, double output) {
    return (TMPrices){ p.input * input, p.output * output, p.cacheRead * input, p.cacheWrite * input, p.cacheWrite1h * input };
}

// Multiplicateur du palier Ultrafast, par modèle et date de la requête. 0 = pas de tarif publié :
// la requête reste alors non tarifée plutôt que chiffrée au mauvais prix.
static double TMUltrafastFactor(NSString *model, NSTimeInterval epoch) {
    // GPT-6.2 Astra et Sol : 3× en promotion jusqu'au 28 février 2027 (heure du Pacifique), 6× ensuite.
    if ([model hasPrefix:@"gpt-6.2-astra"] || [model hasPrefix:@"gpt-6.2-sol"])
        return epoch < 1803888000 /* 2027-03-01T00:00:00-08:00 */ ? 3 : 6;
    if ([model hasPrefix:@"gpt-6-astra"] || [model hasPrefix:@"gpt-6.1-sol"]) return 6;
    return 0;
}

BOOL TMPricesForRequest(NSString *model, TMCostProvider provider, TMTokens t, TMServiceTier tier,
                        NSTimeInterval epoch, TMPrices *outPrices) {
    TMPrices p;
    if (!TMPricesForModel(model, &p)) return NO;
    if (provider == TMCostProviderClaude) {
        // Haiku 5.5 : une requête dont le prompt (entrée + lectures + écritures de cache) dépasse
        // 100 000 tokens paie cinq fois le tarif, sur tous les compartiments.
        if ([model hasPrefix:@"claude-haiku-5-5"] && t.input + t.cacheRead + t.cacheWrite + t.cacheWrite1h > 100000)
            p = TMScalePrices(p, 5, 5);
        // Mode rapide (usage.speed = "fast") : 2× le tarif standard, cache compris, sur les seuls
        // modèles dont le tarif rapide est publié ; ailleurs, la requête reste non tarifée.
        if (tier != TMServiceTierStandard) {
            BOOL published = NO;
            for (NSString *known in @[@"claude-fable-5-2", @"claude-mythos-5-2", @"claude-opus-5-6", @"claude-opus-5-5", @"claude-opus-5"])
                if (TMModelIs(model, known)) published = YES;
            if (!published) return NO;
            p = TMScalePrices(p, 2, 2);
        }
    } else {
        // Contexte long : plus de 272 000 tokens d'entrée → entrée et cache à 2×, sortie à 1,5×.
        if (t.input > 272000) p = TMScalePrices(p, 2, 1.5);
        // Palier « Fast » (service_tier priority) : 2× le standard, 2,5× sur gpt-5.5. Les tarifs Fast
        // et Ultrafast en contexte long publiés valent bien le multiplicateur appliqué au tarif long ;
        // gpt-5.5 n'a pas de tarif Fast long publié : non tarifé.
        if (tier == TMServiceTierFast) {
            BOOL gpt55 = TMModelIs(model, @"gpt-5.5");
            if (gpt55 && t.input > 272000) return NO;
            double k = gpt55 ? 2.5 : 2;
            p = TMScalePrices(p, k, k);
        }
        if (tier == TMServiceTierUltrafast) {
            double k = TMUltrafastFactor(model, epoch);
            if (k == 0) return NO;
            p = TMScalePrices(p, k, k);
        }
    }
    if (outPrices) *outPrices = p;
    return YES;
}


#pragma mark - Somme et ventilation par fenêtre (pures)

// Chaque tranche est heure → modèle → @{ @"cost": prix?, @"tokens": total }. Somme les `cost`
// (les modèles non tarifés, sans clé `cost`, ne contribuent pas) sur les heures ≥ startEpoch.
double TMCostSince(NSDictionary *buckets, NSTimeInterval startEpoch) {
    if (![buckets isKindOfClass:NSDictionary.class]) return 0;
    double total = 0;
    for (NSString *hourKey in buckets) {
        if (hourKey.doubleValue < startEpoch) continue;
        NSDictionary *models = buckets[hourKey];
        if (![models isKindOfClass:NSDictionary.class]) continue;
        for (NSString *model in models) {
            NSNumber *cost = models[model][@"cost"];
            if ([cost isKindOfClass:NSNumber.class]) total += cost.doubleValue;
        }
    }
    return total;
}

NSArray<NSDictionary *> *TMModelBreakdownSince(NSDictionary *buckets, NSTimeInterval startEpoch) {
    if (![buckets isKindOfClass:NSDictionary.class]) return @[];
    NSMutableDictionary<NSString *, NSMutableDictionary *> *agg = [NSMutableDictionary dictionary];
    for (NSString *hourKey in buckets) {
        if (hourKey.doubleValue < startEpoch) continue;
        NSDictionary *models = buckets[hourKey];
        if (![models isKindOfClass:NSDictionary.class]) continue;
        for (NSString *model in models) {
            NSDictionary *entry = models[model];
            if (![entry isKindOfClass:NSDictionary.class]) continue;
            NSMutableDictionary *row = agg[model];
            if (!row) { row = [@{ @"tokens": @0.0, @"priced": @NO, @"cost": @0.0, @"unpricedTokens": @0.0 } mutableCopy]; agg[model] = row; }
            row[@"tokens"] = @([row[@"tokens"] doubleValue] + [entry[@"tokens"] doubleValue]);
            // Une tranche sans `cost` est entièrement non tarifée, qu'elle porte ou non `unpricedTokens`.
            double unpriced = [entry[@"cost"] isKindOfClass:NSNumber.class] ? [entry[@"unpricedTokens"] doubleValue] : [entry[@"tokens"] doubleValue];
            row[@"unpricedTokens"] = @([row[@"unpricedTokens"] doubleValue] + unpriced);
            NSNumber *cost = entry[@"cost"];
            if ([cost isKindOfClass:NSNumber.class]) {
                row[@"priced"] = @YES;
                row[@"cost"] = @([row[@"cost"] doubleValue] + cost.doubleValue);
            }
        }
    }
    NSMutableArray<NSDictionary *> *out = [NSMutableArray array];
    for (NSString *model in agg) {
        NSMutableDictionary *row = agg[model];
        NSMutableDictionary *item = [@{ @"model": model, @"tokens": row[@"tokens"] } mutableCopy];
        if ([row[@"priced"] boolValue]) item[@"cost"] = row[@"cost"];
        if ([row[@"unpricedTokens"] doubleValue] > 0) item[@"unpricedTokens"] = row[@"unpricedTokens"];
        [out addObject:item];
    }
    // Tri par coût décroissant ; les non tarifés (sans clé `cost`, traités comme -1) en fin.
    [out sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        double ca = a[@"cost"] ? [a[@"cost"] doubleValue] : -1;
        double cb = b[@"cost"] ? [b[@"cost"] doubleValue] : -1;
        if (ca > cb) return NSOrderedAscending;
        if (ca < cb) return NSOrderedDescending;
        return [a[@"model"] compare:b[@"model"]];  // stable et déterministe à coût égal
    }];
    return out;
}

#pragma mark - Balayage incrémental (I/O)

static void TMEnumerateMatchingLinesInData(NSData *data, const char *marker, void (^block)(NSDictionary *line));
static NSTimeInterval TMParseISO(NSString *ts);

static NSString *TMCostCachePath(void) {
    NSString *dir = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
    dir = [dir stringByAppendingPathComponent:@"Status"];
    [NSFileManager.defaultManager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    return [dir stringByAppendingPathComponent:@"token-usage.json"];
}

static NSString *TMFileFingerprint(NSString *path) {
    NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:path error:nil];
    return [NSString stringWithFormat:@"%llu:%.0f", (unsigned long long)[attrs fileSize],
            [attrs.fileModificationDate timeIntervalSince1970]];
}

static NSTimeInterval TMParseISO(NSString *ts) {
    if (![ts isKindOfClass:NSString.class]) return 0;
    static NSDateFormatter *fmt; static dispatch_once_t once;
    dispatch_once(&once, ^{ fmt = [NSDateFormatter new]; fmt.dateFormat = @"yyyy-MM-dd'T'HH:mm:ss.SSS'Z'";
        fmt.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:0]; fmt.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"]; });
    NSDate *d = [fmt dateFromString:ts];
    return d ? d.timeIntervalSince1970 : 0;
}

static NSString *TMHourKey(NSTimeInterval epoch) {
    return [NSString stringWithFormat:@"%lld", (long long)(epoch - fmod(epoch, 3600))];
}

// Accumule les tokens d'UNE requête dans la tranche heure → modèle → {cost?, tokens}. Le tarif se
// décide par requête (palier de taille, mode rapide). Un modèle sans tarif connu garde ses tokens
// et son nom, mais aucune clé `cost` (distingue « pas de prix » de « nul »).
static void TMAccumulate(NSMutableDictionary *buckets, TMTokens t, NSString *model,
                         TMCostProvider provider, NSTimeInterval epoch, TMServiceTier tier) {
    NSString *hour = TMHourKey(epoch);
    NSString *modelKey = (model.length ? model : @"(inconnu)");
    // OpenAI : cacheRead est un sous-ensemble d'input, il ne s'ajoute pas au volume.
    double tokens = provider == TMCostProviderOpenAI ? t.input + t.output
                                                     : t.input + t.output + t.cacheRead + t.cacheWrite + t.cacheWrite1h;

    NSMutableDictionary *models = buckets[hour];
    if (!models) { models = [NSMutableDictionary dictionary]; buckets[hour] = models; }
    NSMutableDictionary *entry = models[modelKey];
    if (!entry) { entry = [@{ @"tokens": @0.0 } mutableCopy]; models[modelKey] = entry; }
    entry[@"tokens"] = @([entry[@"tokens"] doubleValue] + tokens);

    TMPrices prices;
    if (model && TMPricesForRequest(model, provider, t, tier, epoch, &prices)) {
        double cost = TMCostForTokens(t, prices, provider);
        entry[@"cost"] = @([entry[@"cost"] doubleValue] + cost);  // absent → 0 → présent : devient tarifé
    } else {
        // Requête sans tarif (modèle inconnu, ou palier sans tarif publié) : ses tokens restent
        // comptés à part, même si d'autres requêtes du même modèle sont tarifées.
        entry[@"unpricedTokens"] = @([entry[@"unpricedTokens"] doubleValue] + tokens);
    }
}

// Empreinte courte (FNV-1a, 64 bits) d'une réponse, pour garder le cache léger.
static NSString *TMResponseHash(NSString *key) {
    uint64_t h = 14695981039346656037ULL;
    for (const char *c = key.UTF8String; *c; c++) h = (h ^ (uint8_t)*c) * 1099511628211ULL;
    return [NSString stringWithFormat:@"%016llx", h];
}

// Un fichier Claude. Claude Code écrit une ligne par bloc de contenu (réflexion, texte, appel
// d'outil) et répète sur chacune l'usage de la réponse entière : une même réponse (message.id +
// requestId) apparaît donc deux fois ou plus. Chaque réponse n'est comptée qu'une fois, avec son
// relevé le plus complet (la sortie grossit pendant le flux).
// Une session reprise ou dupliquée recopie aussi ses réponses passées, à l'identique, dans un autre
// journal : `owners` (empreinte de réponse → clé du journal qui la compte) les écarte.
NSDictionary *TMScanClaudeLogData(NSData *data, NSString *logKey, NSMutableDictionary<NSString *, NSString *> *owners) {
    NSMutableDictionary *buckets = [NSMutableDictionary dictionary];
    // clé → [tokens, modèle, instant, rapide, itérations annexes]
    NSMutableDictionary<NSString *, NSArray *> *responses = [NSMutableDictionary dictionary];
    void (^accumulateExtras)(NSArray *, NSTimeInterval) = ^(NSArray *extras, NSTimeInterval epoch) {
        // Itérations annexes (conseiller) : facturées au tarif de leur propre modèle.
        for (NSDictionary *extra in extras) {
            TMTokens et; [extra[@"tokens"] getValue:&et];
            TMAccumulate(buckets, et, [extra[@"model"] length] ? extra[@"model"] : nil, TMCostProviderClaude, epoch, TMServiceTierStandard);
        }
    };
    TMEnumerateMatchingLinesInData(data, "\"usage\"", ^(NSDictionary *line) {
        TMTokens t; NSString *model = nil;
        if (!TMParseClaudeUsageLine(line, &t, &model)) return;
        NSString *ts = [line[@"timestamp"] isKindOfClass:NSString.class] ? line[@"timestamp"] : nil;
        NSDictionary *message = line[@"message"];
        BOOL fast = [message[@"usage"][@"speed"] isEqual:@"fast"];
        NSArray *extras = TMParseClaudeExtraIterations(line);
        NSString *messageId = [message[@"id"] isKindOfClass:NSString.class] ? message[@"id"] : nil;
        if (!messageId.length) {
            TMAccumulate(buckets, t, model, TMCostProviderClaude, TMParseISO(ts), fast ? TMServiceTierFast : TMServiceTierStandard);
            accumulateExtras(extras, TMParseISO(ts));
            return;
        }
        NSString *requestId = [line[@"requestId"] isKindOfClass:NSString.class] ? line[@"requestId"] : @"";
        NSString *key = [NSString stringWithFormat:@"%@|%@", messageId, requestId];
        NSArray *seen = responses[key];
        // Une même réponse : le mode rapide vaut s'il apparaît sur l'un de ses relevés, et l'on garde
        // le relevé le plus complet de la sortie comme des itérations annexes.
        BOOL anyFast = fast || [seen[3] boolValue];
        double (^volume)(NSArray *) = ^double(NSArray *list) {
            double v = 0;
            for (NSDictionary *e in list) { TMTokens et; [e[@"tokens"] getValue:&et]; v += et.input + et.output + et.cacheRead + et.cacheWrite + et.cacheWrite1h; }
            return v;
        };
        NSArray *keptExtras = volume(extras) >= volume(seen[4]) ? extras : seen[4];
        TMTokens previous; [seen[0] getValue:&previous];
        BOOL keepPrevious = seen && previous.output >= t.output;
        responses[key] = @[keepPrevious ? seen[0] : [NSValue valueWithBytes:&t objCType:@encode(TMTokens)],
                           keepPrevious ? seen[1] : (model ?: @""), seen ? seen[2] : @(TMParseISO(ts)), @(anyFast), keptExtras];
    });
    NSMutableArray<NSString *> *ids = [NSMutableArray array];
    for (NSString *key in responses) {
        NSString *hash = TMResponseHash(key), *owner = owners[hash];
        if (owner && ![owner isEqualToString:logKey]) continue;
        owners[hash] = logKey;
        [ids addObject:hash];
        NSArray *response = responses[key];
        TMTokens t; [response[0] getValue:&t];
        TMAccumulate(buckets, t, [response[1] length] ? response[1] : nil, TMCostProviderClaude,
                     [response[2] doubleValue], [response[3] boolValue] ? TMServiceTierFast : TMServiceTierStandard);
        accumulateExtras(response[4], [response[2] doubleValue]);
    }
    return @{ @"buckets": buckets, @"ids": ids, @"empty": @(responses.count == 0 && buckets.count == 0) };
}

NSDictionary *TMScanClaudeLogFile(NSString *path) {
    return TMScanClaudeLogData(TMReadLogData(path), path, [NSMutableDictionary dictionary]);
}

TMServiceTier TMServiceTierFromCodex(NSString *serviceTier) {
    if ([serviceTier isEqual:@"ultrafast"]) return TMServiceTierUltrafast;
    if ([serviceTier isEqual:@"priority"] || [serviceTier isEqual:@"fast"]) return TMServiceTierFast;
    return TMServiceTierStandard;
}

static TMTokens TMCodexTokens(NSDictionary *usage) {
    return (TMTokens){
        .input = TMNumber(usage[@"input_tokens"]),                                  // total, cache inclus
        // output_tokens INCLUT déjà reasoning_output_tokens (vérifié : input+output == total_tokens).
        // Le réadditionner double-compterait le raisonnement (sur-facturation).
        .output = TMNumber(usage[@"output_tokens"]),
        .cacheRead = TMNumber(usage[@"cached_input_tokens"]),                        // sous-ensemble
        .cacheWrite = 0,
        .cacheWrite1h = 0,
    };
}

// Un fichier Codex. Chaque événement token_count porte le total CUMULÉ de la session et l'usage de
// la dernière requête (last_token_usage). Chaque requête est chiffrée à son heure, avec le modèle
// et le palier de service en vigueur à ce moment-là : une session peut changer de modèle en route,
// et le tarif dépend de la taille de chaque requête. Vérifié sur les journaux réels : la somme des
// last_token_usage est égale au dernier total. Un événement répété (même total) n'est pas recompté.
// Balayage octets à deux marqueurs, pour ne parser que les lignes portant un modèle ou un total.
static NSDictionary *TMScanCodexLogData(NSData *data) {
    NSMutableDictionary *buckets = [NSMutableDictionary dictionary];
    if (!data.length) return @{ @"buckets": buckets };
    const char *bytes = data.bytes; NSUInteger len = data.length, start = 0;
    NSString *model = nil; NSDictionary *previousTotal = nil; TMServiceTier tier = TMServiceTierStandard;
    for (NSUInteger i = 0; i <= len; i++) {
        if (i != len && bytes[i] != '\n') continue;
        NSUInteger lineLen = i - start;
        BOOL hasModel = memmem(bytes + start, lineLen, "\"model\"", 7) != NULL;
        BOOL hasTotal = memmem(bytes + start, lineLen, "total_token_usage", 17) != NULL;
        BOOL hasTier = memmem(bytes + start, lineLen, "\"service_tier\"", 14) != NULL;
        if (hasModel || hasTotal || hasTier) {
            NSData *lineData = [NSData dataWithBytesNoCopy:(void *)(bytes + start) length:lineLen freeWhenDone:NO];
            NSDictionary *line = [NSJSONSerialization JSONObjectWithData:lineData options:0 error:nil];
            if ([line isKindOfClass:NSDictionary.class]) {
                NSDictionary *payload = [line[@"payload"] isKindOfClass:NSDictionary.class] ? line[@"payload"] : nil;
                // Réglages du fil (thread_settings_applied) : modèle et palier de service.
                NSDictionary *settings = [payload[@"thread_settings"] isKindOfClass:NSDictionary.class] ? payload[@"thread_settings"] : nil;
                NSString *m = settings ? settings[@"model"] : [line[@"model"] isKindOfClass:NSString.class] ? line[@"model"] : payload[@"model"];
                if ([m isKindOfClass:NSString.class] && m.length) model = m;
                if ([settings[@"service_tier"] isKindOfClass:NSString.class])
                    tier = TMServiceTierFromCodex(settings[@"service_tier"]);
                NSDictionary *info = [payload[@"info"] isKindOfClass:NSDictionary.class] ? payload[@"info"] : nil;
                NSDictionary *total = [info[@"total_token_usage"] isKindOfClass:NSDictionary.class] ? info[@"total_token_usage"] : nil;
                if (total && ![total isEqual:previousTotal]) {
                    NSDictionary *last = [info[@"last_token_usage"] isKindOfClass:NSDictionary.class] ? info[@"last_token_usage"] : nil;
                    TMTokens t = TMCodexTokens(last ?: total);
                    if (!last && previousTotal) {  // anciens journaux sans last_token_usage : écart entre deux totaux
                        TMTokens before = TMCodexTokens(previousTotal);
                        t = (TMTokens){ MAX(t.input - before.input, 0), MAX(t.output - before.output, 0), MAX(t.cacheRead - before.cacheRead, 0), 0, 0 };
                    }
                    previousTotal = total;
                    NSString *ts = [line[@"timestamp"] isKindOfClass:NSString.class] ? line[@"timestamp"] : nil;
                    NSString *tokenModel = [info[@"model"] isKindOfClass:NSString.class] ? info[@"model"] : model;
                    TMAccumulate(buckets, t, tokenModel, TMCostProviderOpenAI, TMParseISO(ts), tier);
                }
            }
        }
        start = i + 1;
    }
    return @{ @"buckets": buckets };
}

NSDictionary *TMScanCodexLogFile(NSString *path) { return TMScanCodexLogData(TMReadLogData(path)); }

// La fenêtre la plus longue affichée est de 30 jours (totaux 8 j et 30 j de la vue Volumes) : les
// sessions plus anciennes ne peuvent contribuer à aucun coût affiché. On les ignore — c'est ce qui
// garde le balayage à froid tenable. Un jour de marge couvre les journaux écrits en fin de fenêtre.
static const NSTimeInterval TMCostMaxAge = 31 * 86400;
static NSArray<NSString *> *TMLogFiles(NSString *root) {
    NSMutableArray *files = [NSMutableArray array];
    NSDate *cutoff = [NSDate dateWithTimeIntervalSinceNow:-TMCostMaxAge];
    NSDirectoryEnumerator *e = [NSFileManager.defaultManager enumeratorAtURL:[NSURL fileURLWithPath:root]
        includingPropertiesForKeys:@[NSURLContentModificationDateKey, NSURLIsRegularFileKey] options:0 errorHandler:nil];
    for (NSURL *url in e) {
        if (![url.path hasSuffix:@".jsonl"] && ![url.path hasSuffix:@".jsonl.zst"]) continue;
        NSNumber *regular = nil;
        [url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil];
        if (!regular.boolValue) continue;
        NSDate *mtime = nil;
        [url getResourceValue:&mtime forKey:NSURLContentModificationDateKey error:nil];
        if (mtime && [mtime compare:cutoff] == NSOrderedAscending) continue;  // trop vieux
        [files addObject:url.path];
    }
    return files;
}

// Itère les lignes d'un fichier au niveau des octets, sans allouer une NSString par ligne. Seules
// les lignes dont les octets bruts contiennent `marker` sont converties et remises au bloc — le
// reste (l'écrasante majorité) ne coûte qu'un balayage mémoire.
// Contenu d'un journal. Codex compresse en .jsonl.zst les sessions de plus d'une semaine environ ;
// macOS n'a pas de décodeur zstd, on passe donc par l'outil `zstd` s'il est installé. nil si le
// fichier est illisible (zst sans outil, décompression en échec) : l'appelant garde alors ce qu'il
// en avait déjà tiré plutôt que de le remplacer par du vide.
NSData *TMReadLogData(NSString *path) {
    if (![path hasSuffix:@".zst"]) return [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:nil];
    NSString *tool = nil;
    for (NSString *candidate in @[@"/opt/homebrew/bin/zstd", @"/usr/local/bin/zstd", @"/usr/bin/zstd"])
        if ([NSFileManager.defaultManager isExecutableFileAtPath:candidate]) { tool = candidate; break; }
    if (!tool) return nil;
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:tool];
    task.arguments = @[@"-dcq", @"--", path];
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    if (![task launchAndReturnError:nil]) return nil;
    // Garde-fou : une décompression bloquée ne doit jamais figer le balayage des coûts.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        if (task.isRunning) [task terminate];
    });
    NSData *out = [pipe.fileHandleForReading readDataToEndOfFile];  // avant l'attente : pas de blocage sur un tube plein
    [task waitUntilExit];
    [pipe.fileHandleForReading closeFile];  // la temporisation retient la tâche 60 s : sans cela, un descripteur par archive
    return task.terminationStatus == 0 ? out : nil;
}

static void TMEnumerateMatchingLinesInData(NSData *data, const char *marker, void (^block)(NSDictionary *line)) {
    if (!data.length) return;
    const char *bytes = data.bytes;
    NSUInteger len = data.length, markerLen = strlen(marker), start = 0;
    for (NSUInteger i = 0; i <= len; i++) {
        if (i == len || bytes[i] == '\n') {
            NSUInteger lineLen = i - start;
            if (lineLen > markerLen && memmem(bytes + start, lineLen, marker, markerLen)) {
                NSData *lineData = [NSData dataWithBytesNoCopy:(void *)(bytes + start) length:lineLen freeWhenDone:NO];
                NSDictionary *line = [NSJSONSerialization JSONObjectWithData:lineData options:0 error:nil];
                if ([line isKindOfClass:NSDictionary.class]) block(line);
            }
            start = i + 1;
        }
    }
}

// Fusionne un nid heure→modèle→{cost?,tokens} source dans une destination mutable (deep merge).
static void TMMergeBuckets(NSMutableDictionary *dst, NSDictionary *src) {
    if (![src isKindOfClass:NSDictionary.class]) return;
    for (NSString *hour in src) {
        NSDictionary *models = src[hour];
        if (![models isKindOfClass:NSDictionary.class]) continue;
        NSMutableDictionary *dstModels = dst[hour];
        if (!dstModels) { dstModels = [NSMutableDictionary dictionary]; dst[hour] = dstModels; }
        for (NSString *model in models) {
            NSDictionary *entry = models[model];
            if (![entry isKindOfClass:NSDictionary.class]) continue;
            NSMutableDictionary *dstEntry = dstModels[model];
            if (!dstEntry) { dstEntry = [@{ @"tokens": @0.0 } mutableCopy]; dstModels[model] = dstEntry; }
            dstEntry[@"tokens"] = @([dstEntry[@"tokens"] doubleValue] + [entry[@"tokens"] doubleValue]);
            NSNumber *cost = entry[@"cost"];
            if ([cost isKindOfClass:NSNumber.class])
                dstEntry[@"cost"] = @([dstEntry[@"cost"] doubleValue] + cost.doubleValue);
            NSNumber *unpriced = entry[@"unpricedTokens"];
            if ([unpriced isKindOfClass:NSNumber.class])
                dstEntry[@"unpricedTokens"] = @([dstEntry[@"unpricedTokens"] doubleValue] + unpriced.doubleValue);
        }
    }
}

// Version du format de token-usage.json. v3 : coûts recalculés avec le cache 1 h à 2× et sans
// double-comptage du reasoning Codex. Un cache d'une autre version est rescanné, pas migré — les
// coûts mémorisés d'une version antérieure seraient faux. Seuls les journaux disparus ou devenus
// illisibles gardent leurs coûts mémorisés, faute de pouvoir être relus.
// v4 : rescanner aussi les anciens fichiers pour valoriser les tokens Astra déjà enregistrés.
// v5 : réponses Claude dédoublonnées, Codex chiffré requête par requête, tarifs de novembre 2026.
// v6 : tarifs du 20/12/2026, palier Ultrafast, conseiller. v7 : clé stable par session.
// v8 : version portée par chaque entrée ; purge des copies créées par la v7.
// v9 : tarifs d'Opus et Sonnet 5.6, réponses recopiées d'un journal Claude à l'autre comptées une fois.
static NSInteger const TMCostCacheVersion = 9;

NSString *TMLogKey(NSString *path, NSString *provider) {
    // Codex déplace une session de sessions/ vers archived_sessions/ et la compresse en .zst : c'est
    // la même session, identifiée par son nom (rollout-<date>-<uuid>). Claude Code ne déplace rien.
    if (![provider isEqualToString:@"codex"] || [path hasPrefix:@"codex:"]) return path;  // déjà une clé : inchangée
    NSString *name = path.lastPathComponent;
    if ([name hasSuffix:@".zst"]) name = [name substringToIndex:name.length - 4];
    return [@"codex:" stringByAppendingString:name];
}

// Garde-t-on encore les coûts mémorisés d'un journal qu'on ne peut plus lire ? Oui tant qu'une de
// ses heures tombe dans la fenêtre la plus longue affichée.
static BOOL TMBucketsAreRecent(NSDictionary *buckets, NSTimeInterval now) {
    if (![buckets isKindOfClass:NSDictionary.class]) return NO;
    for (NSString *hour in buckets) if (hour.doubleValue >= now - TMCostMaxAge) return YES;
    return NO;
}

NSDictionary *TMRetainUnreadLogs(NSDictionary *scanned, NSDictionary *cached, NSTimeInterval now) {
    NSMutableDictionary *files = [scanned mutableCopy];
    for (NSString *cacheKey in cached) {
        NSDictionary *entry = cached[cacheKey];
        if (![entry isKindOfClass:NSDictionary.class] || ![entry[@"provider"] isKindOfClass:NSString.class]) continue;
        // La clé se recalcule depuis le chemin du journal (les caches d'avant la v7 sont indexés par
        // chemin) : des copies d'une même session retombent ainsi sur une seule clé.
        NSString *key = TMLogKey([entry[@"path"] isKindOfClass:NSString.class] ? entry[@"path"] : cacheKey, entry[@"provider"]);
        if (files[key] || !TMBucketsAreRecent(entry[@"buckets"], now)) continue;
        files[key] = entry;
    }
    return files;
}

NSDictionary *TMScanTerminalCosts(void) {
    NSDictionary *cache = [NSJSONSerialization JSONObjectWithData:
        [NSData dataWithContentsOfFile:TMCostCachePath()] ?: [NSData data] options:0 error:nil];
    NSMutableDictionary *cachedFiles = [NSMutableDictionary dictionary];
    if ([cache isKindOfClass:NSDictionary.class] && [cache[@"files"] isKindOfClass:NSDictionary.class]) {
        // Une entrée mal formée est ignorée : son journal sera relu.
        [cache[@"files"] enumerateKeysAndObjectsUsingBlock:^(NSString *key, NSDictionary *entry, BOOL *stop) {
            if (![entry isKindOfClass:NSDictionary.class] || (entry[@"v"] && ![entry[@"v"] isKindOfClass:NSNumber.class])) return;  // sans « v » : cache d'avant la v8
            if ([entry[@"v"] integerValue] == TMCostCacheVersion && (![entry[@"ids"] isKindOfClass:NSArray.class]
                || ![entry[@"buckets"] isKindOfClass:NSDictionary.class] || ![entry[@"fp"] isKindOfClass:NSString.class])) return;
            cachedFiles[key] = entry;
        }];
    }
    NSMutableDictionary *files = [NSMutableDictionary dictionary];  // clé stable -> {fp, provider, path, buckets}

    NSString *home = NSHomeDirectory();
    NSArray *sources = @[
        @[[home stringByAppendingPathComponent:@".claude/projects"], @"claude"],
        @[[home stringByAppendingPathComponent:@".codex/sessions"], @"codex"],
        @[[home stringByAppendingPathComponent:@".codex/archived_sessions"], @"codex"],
    ];
    // Un seul fichier par session : sous ses deux formes (le temps de la compression), la non
    // compressée prime.
    NSMutableDictionary<NSString *, NSArray *> *chosen = [NSMutableDictionary dictionary];  // clé → [chemin, fournisseur]
    for (NSArray *source in sources) {
        NSString *root = source[0], *provider = source[1];
        for (NSString *path in TMLogFiles(root)) {
            NSString *key = TMLogKey(path, provider);
            if (chosen[key] && [path hasSuffix:@".zst"]) continue;
            chosen[key] = @[path, provider];
        }
    }
    // Qui compte quelle réponse Claude, d'après le cache — journaux disparus compris.
    NSMutableDictionary<NSString *, NSString *> *owners = [NSMutableDictionary dictionary];
    for (NSString *key in cachedFiles) {
        if ([cachedFiles[key][@"v"] integerValue] != TMCostCacheVersion) continue;
        for (NSString *hash in cachedFiles[key][@"ids"]) owners[hash] = key;
    }
    for (NSString *key in chosen) {
        NSString *path = chosen[key][0], *provider = chosen[key][1];
        NSString *fp = TMFileFingerprint(path);
        NSDictionary *prev = cachedFiles[key];
        // Réutilisé seulement s'il a été chiffré par cette version du code : une entrée conservée
        // d'une version antérieure est rechiffrée dès que son journal redevient lisible.
        if ([prev[@"v"] integerValue] == TMCostCacheVersion && [prev[@"fp"] isEqualToString:fp] && [prev[@"path"] isEqualToString:path]) {
            files[key] = prev; continue;
        }
        NSData *data = TMReadLogData(path);
        if (!data) continue;  // illisible : ses coûts mémorisés seront conservés plus bas
        NSDictionary *parsed = [provider isEqualToString:@"claude"] ? TMScanClaudeLogData(data, key, owners) : TMScanCodexLogData(data);
        // Journal devenu vide ou illisible ligne à ligne (tronqué) : on garde ce qu'on en avait tiré.
        // Un journal Claude fait uniquement de copies n'est pas vide : ses tranches le deviennent.
        BOOL empty = parsed[@"empty"] ? [parsed[@"empty"] boolValue] : [parsed[@"buckets"] count] == 0;
        if (empty && [prev[@"buckets"] count] > 0) continue;
        files[key] = @{ @"v": @(TMCostCacheVersion), @"fp": fp, @"provider": provider, @"path": path, @"buckets": parsed[@"buckets"], @"ids": parsed[@"ids"] ?: @[] };
    }
    // Journal disparu (effacé, nettoyé) ou devenu illisible : ses coûts restent comptés tant qu'ils
    // tombent dans la fenêtre affichée. Sans quoi le total baisserait à chaque compression ou ménage.
    NSDictionary *kept = TMRetainUnreadLogs(files, cachedFiles, NSDate.date.timeIntervalSince1970);

    NSMutableDictionary *claudeBuckets = [NSMutableDictionary dictionary], *codexBuckets = [NSMutableDictionary dictionary];
    for (NSDictionary *entry in kept.allValues) {
        BOOL isClaude = [entry[@"provider"] isEqualToString:@"claude"];
        TMMergeBuckets(isClaude ? claudeBuckets : codexBuckets, entry[@"buckets"]);
    }

    NSData *out = [NSJSONSerialization dataWithJSONObject:@{ @"version": @(TMCostCacheVersion), @"files": kept } options:0 error:nil];
    [out writeToFile:TMCostCachePath() atomically:YES];

    return @{ @"claude": @{ @"buckets": claudeBuckets },
              @"codex":  @{ @"buckets": codexBuckets } };
}


#pragma mark - Export CSV

// Semaine ISO « 2026-W44 » d'un instant, en UTC.
static NSString *TMISOWeekLabel(NSTimeInterval t) {
    static NSCalendar *cal;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        cal = [NSCalendar calendarWithIdentifier:NSCalendarIdentifierISO8601];
        cal.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:0];
    });
    NSDateComponents *c = [cal components:NSCalendarUnitYearForWeekOfYear | NSCalendarUnitWeekOfYear
                                 fromDate:[NSDate dateWithTimeIntervalSince1970:t]];
    return [NSString stringWithFormat:@"%04ld-W%02ld", (long)c.yearForWeekOfYear, (long)c.weekOfYear];
}

NSArray<NSDictionary *> *TMCostWeeklyRows(NSArray<NSDictionary *> *sources) {
    NSMutableArray *rows = [NSMutableArray array];
    for (NSDictionary *src in sources) {
        if (![src isKindOfClass:NSDictionary.class]) continue;
        // instant → dollars, quelle que soit la forme de la source
        NSMutableArray<NSArray<NSNumber *> *> *points = [NSMutableArray array];
        NSDictionary *daily = src[@"daily"], *buckets = src[@"buckets"];
        if ([daily isKindOfClass:NSDictionary.class]) {
            for (NSString *k in daily) if ([daily[k] isKindOfClass:NSNumber.class]) [points addObject:@[@(k.doubleValue), daily[k]]];
        } else if ([buckets isKindOfClass:NSDictionary.class]) {
            for (NSString *k in buckets) {
                double c = TMCostSince(@{ k: buckets[k] }, 0);
                if (c != 0) [points addObject:@[@(k.doubleValue), @(c)]];
            }
        }
        if (!points.count) continue;
        NSMutableDictionary<NSString *, NSNumber *> *weeks = [NSMutableDictionary dictionary];
        NSTimeInterval lo = DBL_MAX, hi = 0;
        for (NSArray *p in points) {
            NSTimeInterval t = [p[0] doubleValue];
            lo = MIN(lo, t); hi = MAX(hi, t);
            NSString *w = TMISOWeekLabel(t);
            weeks[w] = @([weeks[w] doubleValue] + [p[1] doubleValue]);
        }
        // Chaque semaine entre la première et la dernière, sans trou : pas de saut dans un tableur.
        for (NSTimeInterval t = lo; ; t += 7 * 86400) {
            NSString *w = TMISOWeekLabel(MIN(t, hi));
            if (!weeks[w]) weeks[w] = @0;
            if (t >= hi) break;
        }
        for (NSString *w in weeks)
            [rows addObject:@{ @"provider": src[@"provider"] ?: @"", @"account": src[@"account"] ?: @"",
                               @"week": w, @"cost": weeks[w], @"source": src[@"source"] ?: @"" }];
    }
    NSArray *keys = @[@"provider", @"account", @"week", @"source"];
    [rows sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        for (NSString *k in keys) {
            NSComparisonResult r = [a[k] compare:b[k]];
            if (r != NSOrderedSame) return r;
        }
        return NSOrderedSame;
    }];
    return rows;
}

// Guillemets si la valeur contient « ; », un guillemet ou un saut de ligne. Une valeur qui
// commence par = + - @ reçoit une apostrophe : Excel l'exécuterait sinon comme une formule.
static NSString *TMCSVField(NSString *value) {
    if (value.length && [@"=+-@\t\r" rangeOfString:[value substringToIndex:1]].location != NSNotFound) value = [@"'" stringByAppendingString:value];
    if ([value rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@";\"\r\n"]].location == NSNotFound) return value;
    return [NSString stringWithFormat:@"\"%@\"", [value stringByReplacingOccurrencesOfString:@"\"" withString:@"\"\""]];
}

NSData *TMCostRowsToCSV(NSArray<NSDictionary *> *rows, NSArray<NSString *> *headers) {
    NSMutableString *csv = [NSMutableString string];
    NSMutableArray *head = [NSMutableArray array];
    for (NSString *h in headers) [head addObject:TMCSVField(h)];
    [csv appendFormat:@"%@\r\n", [head componentsJoinedByString:@";"]];
    for (NSDictionary *r in rows)
        [csv appendFormat:@"%@;%@;%@;%@;USD;%@\r\n", TMCSVField(r[@"provider"]), TMCSVField(r[@"account"]), r[@"week"],
         [NSString stringWithFormat:@"%.4f", [r[@"cost"] doubleValue]], TMCSVField(r[@"source"])];
    NSMutableData *data = [NSMutableData dataWithBytes:"\xEF\xBB\xBF" length:3];
    [data appendData:[csv dataUsingEncoding:NSUTF8StringEncoding]];
    return data;
}
