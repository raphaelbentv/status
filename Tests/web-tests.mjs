// Tests de la logique JavaScript des deux surfaces web.
//
//   ./scripts/run-tests.sh
//
// Le script vit à l'intérieur des fichiers HTML : on l'extrait et on l'exécute dans un bac à
// sable `vm` muni du strict minimum de DOM. Zéro dépendance, comme le harnais natif — pas de
// jsdom, pas de npm install : ce qui est testé ici est de la logique, pas du rendu.
//
// Ce qui est couvert est ce qui a réellement cassé pendant le développement : le calage de
// séries de longueurs différentes, le formatage des unités (une charge arrondie à l'entier ne
// dit plus rien), et la sélection de la fenêtre à afficher.

import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let checks = 0, failures = 0;
const section = name => process.stdout.write(`\n\x1b[1m${name}\x1b[0m\n`);
const check = (condition, what) => {
  checks++;
  if (condition) process.stdout.write(`  \x1b[32m✓\x1b[0m ${what}\n`);
  else { failures++; process.stdout.write(`  \x1b[31m✗ ${what}\x1b[0m\n`); }
};
// Intl met une fine insécable avant « % » en français : on la ramène à une espace pour comparer.
const plain = text => String(text).replace(/[\u202f\u00a0]/g, ' ');
const checkEqual = (actual, expected, what) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  checks++;
  if (ok) process.stdout.write(`  \x1b[32m✓\x1b[0m ${what}\n`);
  else {
    failures++;
    process.stdout.write(`  \x1b[31m✗ ${what}\x1b[0m\n     attendu: ${JSON.stringify(expected)}\n     obtenu : ${JSON.stringify(actual)}\n`);
  }
};

// Un DOM juste assez crédible pour que le script s'installe sans lever. Les fonctions testées
// plus bas sont pures ; ces bouchons ne servent qu'à traverser l'initialisation.
const loadDictionary = lang => JSON.parse(readFileSync(join(root, 'Resources', 'i18n', `${lang}.json`), 'utf8'));
const LOCALES = { fr: 'fr-FR', en: 'en-US', it: 'it-IT', es: 'es-ES' };
function i18nPayload(lang) {
  const reverse = {};
  for (const [key, value] of Object.entries(loadDictionary('fr'))) if (key.startsWith('msg.')) reverse[value] = key;
  return { lang, locale: LOCALES[lang], dict: loadDictionary(lang), reverse };
}
function sandboxFor(htmlFile, language = 'fr') {
  const html = readFileSync(join(root, 'Resources', htmlFile), 'utf8');
  const script = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));

  const element = () => ({
    innerHTML: '', textContent: '', className: '', style: {}, dataset: {}, disabled: false,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    addEventListener() {}, querySelector: () => element(), querySelectorAll: () => [],
    getBoundingClientRect: () => ({ width: 0, height: 0, left: 0 }), closest: () => null,
  });
  const sandbox = {
    document: { documentElement: {dataset:{}}, querySelector: () => element(), querySelectorAll: () => [], addEventListener() {} },
    window: {}, setInterval() {}, setTimeout() {}, clearTimeout() {}, console,
    Intl, Date, Math, JSON, Number, String, Array, Object, isNaN, parseFloat, parseInt,
  };
  sandbox.window = sandbox;
  // Le natif injecte le dictionnaire avant la page : on fait de même (français, la langue des
  // assertions ci-dessous), puis i18n.js définit t() et StatusI18n comme dans l'app.
  sandbox.__STATUS_I18N__ = i18nPayload(language);
  const context = createContext(sandbox);
  runInContext(readFileSync(join(root, 'Resources', 'i18n.js'), 'utf8'), context);
  runInContext(readFileSync(join(root, 'Resources', 'quota-core.js'), 'utf8'), context);
  runInContext(readFileSync(join(root, 'Resources', 'quota-view.js'), 'utf8'), context);
  runInContext(script, context);
  // Les `const` de haut niveau vivent dans l'environnement lexical du contexte, pas sur l'objet
  // global : on les récupère en évaluant une expression dans ce même contexte.
  return name => runInContext(name, context);
}

const dashboard = sandboxFor('dashboard.html');
// Réglages des icônes : une seule est dépliée à la fois ; les tests les lisent toutes.
const openRows = (run, prefs) => (prefs.menuBarWidgets || []).map(id => {
  run(`openWidget=${JSON.stringify(id)}`);
  const html = run(`widgetConfigRows(${JSON.stringify(prefs)})`);
  run('openWidget=null');
  return html.split('<div class="wc-item').find(x => x.startsWith(' open')) || '';
}).join('');
const menubar = sandboxFor('menubar.html');

// ── Formatage ───────────────────────────────────────────────────────────────
section('fmtBytes — débits');
checkEqual(dashboard('fmtBytes')(0), '0 o/s', 'zéro');
checkEqual(dashboard('fmtBytes')(512), '512 o/s', 'sous le kilo-octet');
checkEqual(dashboard('fmtBytes')(1024), '1,0 Ko/s', 'bascule au kilo-octet, une décimale');
checkEqual(dashboard('fmtBytes')(2411724), '2,3 Mo/s', 'méga-octets');
checkEqual(dashboard('fmtBytes')(null), '—', 'valeur absente : tiret, jamais « 0 o/s »');
checkEqual(dashboard('fmtBytes')(NaN), '—', 'NaN : tiret');

section('fmtUptime — durée de fonctionnement');
checkEqual(dashboard('fmtUptime')(90), '1 min', 'moins d’une heure');
checkEqual(dashboard('fmtUptime')(3660), '1 h 01', 'heures et minutes, minutes cadrées');
checkEqual(dashboard('fmtUptime')(437000), '5 j 1 h', 'jours et heures');
checkEqual(dashboard('fmtUptime')(null), '—', 'valeur absente');

// ── Statistiques du tableau ─────────────────────────────────────────────────
section('stats — agrégats de la vue tableau');
checkEqual(dashboard('stats')([10, 20, 30]), { now: 30, min: 10, max: 30, avg: 20 }, 'courant, min, max, moyenne');
checkEqual(dashboard('stats')([]), null, 'série vide : rien à agréger');
checkEqual(dashboard('stats')(undefined), null, 'série absente');
checkEqual(dashboard('stats')([7]), { now: 7, min: 7, max: 7, avg: 7 }, 'un seul point');

section('METRIC_LABELS — le format ne se déduit pas de l’unité');
checkEqual(dashboard('METRIC_LABELS')['system.load1'][1], 'decimal',
  'la charge est décimale : arrondie à l’entier, 2,4 deviendrait 2 et ne dirait plus rien');
checkEqual(dashboard('METRIC_LABELS')['network.rxBytesPerSec'][1], 'bytes', 'les débits passent par fmtBytes');
checkEqual(dashboard('METRIC_LABELS')['cpu.total'][1], 'int', 'les pourcentages sont entiers');

// ── Sélection de fenêtre (popover) ──────────────────────────────────────────
section('isWeekly / isSession — reconnaissance des fenêtres');
check(menubar('isWeekly')({ windowId: 'seven_day' }), 'seven_day est hebdomadaire');
check(menubar('isWeekly')({ windowId: 'seven_day_fable' }), 'seven_day_fable aussi (préfixe)');
check(menubar('isWeekly')({ durationMinutes: 10080 }), 'reconnue par sa durée');
check(!menubar('isWeekly')({ windowId: 'five_hour' }), 'five_hour n’est pas hebdomadaire');
check(menubar('isSession')({ windowId: 'five_hour' }), 'five_hour est une session');
check(!menubar('isSession')(null), 'null n’est rien');

section('used — bornage du pourcentage');
checkEqual(menubar('used')({ usedPercent: 42.4 }), 42, 'arrondi');
checkEqual(menubar('used')({ usedPercent: -5 }), 0, 'borné en bas : jamais de négatif affiché');
checkEqual(menubar('used')({ usedPercent: 130 }), 100, 'borné en haut');
checkEqual(menubar('used')(null), null, 'fenêtre absente : null, distinct de 0');

// Popup : ligne batterie compacte sous les tuiles, seulement avec des chiffres réels.
{
  const metrics = { innerHTML: '', dataset: {}, contains: () => false, getBoundingClientRect: () => ({ height: 0 }) };
  menubar('document').querySelector = () => metrics;
  menubar('renderMetrics')({ families: [{ id: 'battery', now: { percent: 63, healthPercent: 90, cycleCount: 348, powerWatts: -37.1, temperatureC: 36 } }] });
  check(/batterie.*63\s%.*↓ 37,1 W.*santé.*90\s%.*348 cycles.*36 °C/u.test(metrics.innerHTML), 'popup : charge, santé, cycles, puissance signée et température');
  menubar('renderMetrics')({ families: [{ id: 'battery', now: {} }] });
  check(!/batterie/.test(metrics.innerHTML), 'popup : pas de ligne batterie sans donnée');
}

// ── Cartes du popover (menubar.html) ───────────────────────────────────────
section('accountsView — cadran, calendrier et compte choisi');
{
  const now = Date.now() / 1000, day = 86400;
  const week = (used, days, more = {}) => ({ windowId: 'seven_day', durationMinutes: 10080, label: '7 jours', usedPercent: used, resetsAt: now + days * day, ...more });
  const claude = (id, label, windows, more = {}) => ({ accountId: id, provider: 'claude', claudeSource: 'web', connected: true, liveSource: true, label, windows, ...more });
  const boulot = { accountId: 'O', provider: 'openai', connected: true, liveSource: true, label: 'Boulot', windows: [week(42, 6)] };
  const perso = claude('P', 'Perso', [week(81, 2),
    { windowId: 'five_hour', durationMinutes: 300, usedPercent: 4, resetsAt: now + 9000 },
    { windowId: 'seven_day_scoped_fable', label: 'Fable', usedPercent: 54, resetsAt: now + 90000 }]);
  const view = (accounts, pick = null, metric = () => null) => { menubar(`chosenAccount=${JSON.stringify(pick)}`); return menubar('accountsView')(accounts, metric); };
  const order = html => [...html.matchAll(/<span class="k app" title="([^"]*)"/g)].map(m => m[1]);

  const both = view([boulot, perso]);
  checkEqual(order(both), ['Perso', 'Boulot'], 'calendrier : le prochain à se renouveler d’abord');
  check(both.includes('19<small>%</small>') && both.includes('class="value warn"') && both.includes('stroke:var(--warn)'), 'tête : le prochain renouvellement, semaine entamée signalée');
  check(plain(both).includes('Perso</b> se renouvelle'), 'tête : le compte et son renouvellement sont nommés');
  check(both.includes('p-r session') && plain(both).includes('96 %'), 'compte choisi : sa fenêtre 5 h en ligne compacte');
  check(!both.includes('Fable') && !plain(both).includes('54 %') && !plain(both).includes('46 %'), 'aucune jauge Fable');
  check(!both.match(/réinitialisation hebdo|Prévision|épuisé/), 'ni prévision ni historique de reset');
  checkEqual((both.match(/class="pace"/g) || []).length, 1, 'cadran : le repère de rythme du seul compte choisi');
  checkEqual((both.match(/class="far"/g) || []).length, 2, 'cadran : l’autre compte en retrait');
  const other = view([boulot, perso], 'O');
  check(other.includes('58<small>%</small>') && !other.includes('p-r session'), 'un clic sur Boulot : son restant, pas de fenêtre 5 h');
  check(/class="lane on" aria-pressed="true"[^>]*data-id="O"/.test(other), 'ligne du compte choisi marquée');
  check(view([boulot, perso], 'disparu').includes('19<small>%</small>'), 'compte choisi supprimé : retour au prochain renouvellement');

  // Position sur le calendrier : 14 jours, maintenant à 50 % ; une semaine en occupe la moitié.
  const tube = html => { const m = /class="tube" style="left:([\d.]+)%;width:([\d.]+)%"/.exec(html); return m && [Math.round(+m[1]), Math.round(+m[2])]; };
  checkEqual(tube(view([claude('A', 'A', [week(50, 3.5)])])), [25, 50], 'mi-parcours : la fenêtre est centrée sur maintenant');
  checkEqual(tube(view([claude('A', 'A', [week(50, 7)])])), [50, 50], 'fenêtre neuve : elle commence maintenant');
  check(tube(view([claude('A', 'A', [week(50, 9)])]))[0] + tube(view([claude('A', 'A', [week(50, 9)])]))[1] <= 100, 'échéance au-delà de l’axe : bornée');
  const calm = view([claude('A', 'A', [week(20, 3.5)])]), fast = view([claude('A', 'A', [week(80, 3.5)])]);
  check(plain(calm).includes('30 pts de marge') && !calm.includes('trop vite'), 'moins consommé que le temps écoulé : marge');
  check(plain(fast).includes('30 pts trop vite') && fast.includes('class="fast"'), 'plus consommé que le temps écoulé : signalé');
  check(view([claude('A', 'A', [week(80, 3.5, { exhaustAt: now + day })])]).includes('À sec vers'), 'épuisement prévu affiché en tête');

  check((view(['A', 'B', 'C', 'D'].map((x, i) => claude(x, x, [week(10, i + 1)]))).split('class="lane')[0].match(/<circle/g) || []).length === 3, 'plus de trois comptes : le cadran ne garde que le compte choisi');
  const off = view([claude('A', 'Seul', [], { connected: false })]);
  check(off.includes("'connectClaudeWeb'") && off.includes('Non connecté') === false && plain(off).includes('non connecté') && !off.includes('role="meter"'), 'compte déconnecté : connexion proposée, aucune jauge');
  check(off.includes("send('addAccount',{provider:'openai'})"), 'fournisseur sans compte : ajout proposé');
  const none = view([]);
  check(none.includes("{provider:'openai'}") && none.includes("{provider:'claude'}") && !none.includes('lane'), 'aucun compte : les deux ajouts, rien d’autre');
  const evil = view([claude("x');alert(1)//", '<img src=x>', [week(10, 2)])]);
  check(!evil.includes('<img') && !/on\w+="[^"]*alert/.test(evil), 'libellé et identifiant échappés, jamais dans un gestionnaire');
  check(!/NaN|undefined/.test(both + other + off + none + fast), 'aucune valeur parasite');

  section('switchLine — bascule conseillée pour le compte choisi');
  menubar("lastData={switchSuggestions:{A:{accountId:'B',label:'Pro <2>',usedPercent:12}}}");
  check(plain(view([claude('A', 'Pro 1', [week(91, 2)])])).includes('Bascule conseillée : Pro &lt;2&gt;, 12 % utilisés'), 'libellé et pourcentage du compte conseillé, échappés');
  menubar('lastData=null');
  check(!both.includes('switch-hint'), 'aucune suggestion sans entrée native');
}

// ── Coût par modèle (dashboard) ─────────────────────────────────────────────
section('fmtTokens — volumes de tokens, toujours en millions');
checkEqual(dashboard('fmtTokens')(186207), '0,2 M', 'sous le million : arrondi au dixième de million');
checkEqual(dashboard('fmtTokens')(61493255), '61,5 M', 'dizaines de millions, une décimale');
check(/^9.741 M$/.test(dashboard('fmtTokens')(9741100000)), 'milliards : entier en millions avec séparateur (9 741 M)');
checkEqual(dashboard('fmtTokens')(null), '', 'absent : chaîne vide');

section('tariffTitle — infobulle des tarifs appliqués');
const tt = dashboard('tariffTitle')({ 'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 } });
check(tt.includes('claude-opus-4-8') && tt.includes('entrée 5') && tt.includes('sortie 25'), 'liste le modèle et ses tarifs');
checkEqual(dashboard('tariffTitle')({}), '', 'aucun modèle : pas d’infobulle');

section('modelBreakdown — tableau par modèle');
const mb = dashboard('modelBreakdown')({ breakdown: [
  { model: 'claude-opus-4-8', tokens: 9741100000, cost: 7524.4 },
  { model: 'codex-auto-review', tokens: 61493255 } ] });  // pas de cost : non tarifé
check(mb.includes('claude-opus-4-8') && /9.741 M/.test(mb), 'ligne tarifée avec ses tokens');
check(/class="model-row unpriced"[\s\S]*codex-auto-review[\s\S]*—/.test(mb), 'ligne non tarifée : classe unpriced et coût «—»');
checkEqual(dashboard('modelBreakdown')({ breakdown: [] }), '', 'aucun modèle : pas de tableau');

// ── Panneaux d'info des widgets (widget.html) ────────────────────────────────
// Les renderers sont purs : on injecte un snapshot réaliste dans la variable `metrics` du
// contexte, puis on évalue chaque renderXxx(). On vérifie l'absence de NaN/undefined (le piège
// numéro un quand une clé matérielle manque) et le formatage français des valeurs clés.
section('widget.html — panneaux détaillés façon iStat');
const widget = sandboxFor('widget.html');
const wsnap = { families: [
  { id: 'cpu', now: { total: 12, userPercent: 7, systemPercent: 5, coreTypes: 'EEPP', core0: 3, core1: 4, core2: 20, core3: 25 }, series: { total: [10, 12] } },
  { id: 'ram', now: { usedPercent: 61, pressureLevel: 1, totalBytes: 38654705664, usedBytes: 25231056896,
      appBytes: 14384218112, wiredBytes: 4831838208, compressedBytes: 6012954624, cachedBytes: 11274289152,
      freeBytes: 1288490188, swapUsedBytes: 1610612736, swapTotalBytes: 2147483648 }, series: {} },
  { id: 'gpu', now: { usage: 0, renderer: 0, tiler: 0, memInUse: 1288490188 }, series: {} },
  { id: 'network', now: { rxBytesPerSec: 5767168, txBytesPerSec: 21504, 'rx:en0': 5767168, 'tx:en0': 21504,
      rxSessionBytes: 4404019, txSessionBytes: 16384 }, series: {} },
  { id: 'sensors', now: { tempC: 41, thermalState: 0, fan0: 3184, fan1: 3188 }, series: {} },
  { id: 'battery', now: { percent: 100, charging: false, externalConnected: true, fullyCharged: true,
      healthPercent: 91, cycleCount: 218, voltageV: 13.1, fullCapacity: 5673, designCapacity: 6249,
      adapterWatts: 94, conditionOK: true }, series: {} },
  { id: 'disk', now: { usedPercent: 90, totalBytes: 994662584320, freeBytes: 98784247808,
      readBytesPerSec: 129024, writeBytesPerSec: 1677721, 'vol:/': 90,
      'volTotal:/': 994662584320, 'volFree:/': 98784247808 }, series: {} },
  { id: 'system', now: { load1: 2.66, load5: 3.16, load15: 3.68, processCount: 1088, uptimeSec: 339200 }, series: {} },
], processes: [
  { pid: '1', name: 'Gros CPU', cpuPercent: 15, rssBytes: 104857600, energyWatts: 0.1 },
  { pid: '2', name: 'Grosse RAM', cpuPercent: 1, rssBytes: 1073741824, energyWatts: 0.01 },
], prefs: { theme: 'blueprint' } };
widget('metrics = ' + JSON.stringify(wsnap));
const noJunk = h => !/NaN|undefined/.test(h) && !/>null</.test(h);

const wpanel = {
  perf: { effGHz: 2.6, perfGHz: 4.46, superGHz: 4.5, gpuGHz: 0.5, gpuMaxGHz: 1.735, gpuW: 0.441, totalW: 37.6, cpuC: 88, gpuC: 67 },
  temps: [{ kind: 'perf', n: 1, c: 81 }, { kind: 'super', n: 1, c: 94 }, { kind: 'ssd', n: 1, c: 62 }, { kind: 'inconnu', n: 1, c: 50 }],
  fans: [{ rpm: 1455, percent: 12 }],
  cpuProcs: Array.from({ length: 14 }, (_, i) => ({ name: `App ${i + 1}`, path: i ? '' : '/Applications/Safari.app', value: 20 - i })),
  memProcs: Array.from({ length: 14 }, (_, i) => ({ name: `Mem ${i + 1}`, path: '', value: (9 - i * 0.5) * 1073741824 })),
  gpuProcs: [{ name: 'WindowServer', path: '', value: 14.9 }],
  netProcs: [{ name: 'Claude <x>', path: '', rx: 34816, tx: 118784 }],
  net: { primary: { id: 'en1', name: 'Wi-Fi', kind: 'wifi' }, vpns: [{ name: 'Tailscale', seconds: 49560 }], ips: ['192.168.1.2', 'fd00::2'], publicIPs: ['203.0.113.7'], country: 'FR' } };
const setPanel = v => { widget('panel = ' + JSON.stringify(v)); widget('icons = {"/Applications/Safari.app":"data:image/png;base64,AA"}'); };
setPanel(wpanel);

const wCPU = plain(widget('renderCPU()'));
check(noJunk(wCPU), 'CPU : aucun NaN/undefined/null');
check(/utilisateur/.test(wCPU) && /système/.test(wCPU), 'CPU : découpe utilisateur/système présente');
check(wCPU.includes('4,5 GHz, 88 °'), 'CPU : fréquence la plus haute et température moyenne en tête');
check(/2,66/.test(wCPU) && /3,16/.test(wCPU) && /3,68/.test(wCPU), 'CPU : charge moyenne (1, 5, 15 min) en décimales françaises');
check(wCPU.indexOf('App 1<') > -1 && wCPU.indexOf('App 1<') < wCPU.indexOf('App 2<'), 'CPU : apps dans l’ordre du natif');
check(/<img class="p-i" src="data:image/.test(wCPU) && /class="p-i x"/.test(wCPU), 'CPU : icône de l’app, ou icône générique pour un exécutable nu');
check(/WindowServer/.test(wCPU), 'CPU : la carte GPU et ses apps suivent, comme dans iStat');

const wMem = plain(widget('renderMemory()'));
check(noJunk(wMem), 'Mémoire : aucun NaN/undefined/null');
check(/App</.test(wMem) && /Résidente/.test(wMem) && /Compressée/.test(wMem) && /Disponible/.test(wMem), 'Mémoire : App, résidente, compressée, disponible');
check(/13,4 <small class="u">Go/.test(wMem) && /12,5 <small class="u">Go/.test(wMem), 'Mémoire : octets en Go français, disponible = total − utilisée');
check(/65<small>%/.test(wMem), 'Mémoire : l’anneau additionne ses trois segments (25,2 / 38,7 Go)');
check(/Mem 1</.test(wMem), 'Mémoire : apps par mémoire occupée');
check(/1,5 <small class="u">Go<\/small>\/2,0/.test(wMem), 'Mémoire : fichier d’échange utilisé / total');

const wNet = plain(widget('renderNetwork()'));
check(noJunk(wNet), 'Réseau : aucun NaN/undefined/null');
check(/Session/.test(wNet) && /4,2 <small class="u">Mo/.test(wNet), 'Réseau : totaux de session cumulés');
check(/Wi-Fi/.test(wNet) && /Tailscale/.test(wNet) && /13 h 46/.test(wNet), 'Réseau : connexion principale, VPN et sa durée');
check(/203\.0\.113\.7/.test(wNet) && /192\.168\.1\.2/.test(wNet) && wNet.includes('🇫🇷'), 'Réseau : adresses publiques (avec pays) et locales');
check(/Claude &lt;x&gt;/.test(wNet) && !/Claude <x>/.test(wNet), 'Réseau : nom d’app échappé');
// Les tunnels VPN inactifs (utun*, souvent 6 ou plus) noyaient la seule interface qui transmet.
widget('metrics.prefs.detail={network:2};widgetId="network"');
widget('Object.assign(metrics.families.find(f=>f.id==="network").now,' +
  '{"rx:utun0":0,"tx:utun0":0,"rx:utun1":0,"tx:utun1":0,"rx:awdl0":0,"tx:awdl0":0})');
const wNetIdle = widget('renderNetwork()');
check(!/utun0/.test(wNetIdle) && !/awdl0/.test(wNetIdle), 'Réseau : interfaces sans trafic masquées');
check(/en0/.test(wNetIdle), 'Réseau : l’interface active reste listée');
check(/\+ 3 inactives/.test(wNetIdle), 'Réseau : le nombre d’interfaces masquées est annoncé');
widget('metrics = ' + JSON.stringify(wsnap)); widget('widgetId = null');

const wSens = plain(widget('renderTemperature()'));
check(noJunk(wSens), 'Capteurs : aucun NaN/undefined/null');
check(/3.184 tr\/min/.test(wSens) && /3.188 tr\/min/.test(wSens), 'Capteurs : les deux ventilateurs');
check(wSens.indexOf('SSD interne') < wSens.indexOf('Super cœur 1') && wSens.indexOf('Super cœur 1') < wSens.indexOf('Cœur performant 1'), 'Capteurs : sondes nommées, dans l’ordre d’iStat');
check(!/inconnu/.test(wSens), 'Capteurs : une sonde de type inconnu est ignorée');
check(/441 mW/.test(wSens) && /37,6 W/.test(wSens) && !/Neural/.test(wSens), 'Capteurs : puissances mesurées seulement');
check(/4,46 GHz/.test(wSens) && /12<small>%/.test(wSens), 'Capteurs : fréquences et ventilateurs en %');
setPanel({});
const wSensBare = plain(widget('renderTemperature()'));
check(noJunk(wSensBare) && !/GHz/.test(wSensBare) && !/Super cœur/.test(wSensBare), 'Capteurs : puce inconnue, ni sonde ni fréquence inventée');
check(/Mesure en cours/.test(widget('renderCPU()')), 'CPU : « mesure en cours » avant le premier relevé des apps');
setPanel(wpanel);

const wBat = widget('renderBattery()');
check(noJunk(wBat), 'Batterie : aucun NaN/undefined/null');
check(/91<small>%/.test(wBat) && /218/.test(wBat) && /13,10 V/.test(wBat), 'Batterie : santé, cycles, tension française');

const wDisk = widget('renderDisk()');
check(noJunk(wDisk), 'Disque : aucun NaN/undefined/null');
check(/Macintosh HD/.test(wDisk) && /92 Go libres/.test(wDisk), 'Disque : volume nommé, espace libre');

const wGPU = plain(widget('renderGPU()'));
check(noJunk(wGPU), 'GPU : aucun NaN/undefined/null');
check(/WindowServer/.test(wGPU) && /14,9<small/.test(wGPU), 'GPU : part de chaque app');

// Sections activables : prefs.panels[widgetId][section]===false masque la section.
const gated = JSON.parse(JSON.stringify(wsnap));
gated.prefs.panels = { cpu: { processes: false, load: false }, memory: { breakdown: false }, network: { publicip: false } };
widget('metrics = ' + JSON.stringify(gated));
widget('widgetId = "cpu"');  // les renderers lisent la variable de module widgetId (posée par show())
const gCPU = widget('renderCPU()');
check(!/data-s="processes"/.test(gCPU), 'CPU : section processus masquée quand désactivée');
check(!/Charge moyenne/.test(gCPU), 'CPU : section charge masquée quand désactivée');
check(/utilisateur/.test(gCPU), 'CPU : les sections non désactivées restent (user/système)');
widget('widgetId = "memory"');
const gMem = widget('renderMemory()');
check(!/Résidente/.test(gMem), 'Mémoire : répartition masquée quand désactivée');
check(/data-s="processes"/.test(gMem), 'Mémoire : section processus conservée (non désactivée)');
widget('widgetId = "network"');
check(!/203\.0\.113\.7/.test(widget('renderNetwork()')), 'Réseau : IP publique masquée quand désactivée');
widget('metrics = ' + JSON.stringify(wsnap)); widget('widgetId = null');  // restaure

// ── Hauteur du panneau (widget.html) ────────────────────────────────────────
// Le popover natif est dimensionné par cette mesure : si elle cesse de partir, les panneaux longs
// se retrouvent tronqués — le défaut que ce mécanisme corrige.
section('widget.html — hauteur mesurée poussée au natif');
widget('window.__sent = []');
widget('window.webkit = {messageHandlers:{native:{postMessage:m=>window.__sent.push(m)}}}');
widget('let __h = 412; document.querySelector = () => ({getBoundingClientRect:()=>({height:__h})}); window.__setH = v => { __h = v }');
widget('widgetId = "cpu"');
widget('syncPanelHeight()');
checkEqual(widget('window.__sent'), [{ action: 'resizeWidgetPanel', id: 'cpu', height: 412 }],
  'la hauteur mesurée part avec l’identifiant du widget');
widget('syncPanelHeight()');
checkEqual(widget('window.__sent.length'), 1, 'hauteur inchangée : aucun message inutile');
widget('window.__setH(268)'); widget('syncPanelHeight()');
checkEqual(widget('window.__sent.length'), 2, 'hauteur changée : nouveau message');
checkEqual(widget('window.__sent[1].height'), 268, 'la nouvelle hauteur est celle mesurée');
// Panneau pas encore rendu : ne rien envoyer plutôt qu'une hauteur nulle qui écraserait le popover.
widget('window.__setH(0)'); widget('syncPanelHeight()');
checkEqual(widget('window.__sent.length'), 2, 'hauteur nulle : rien n’est poussé');

// ── Trois niveaux de détail (widget.html) ────────────────────────────────────
// Le niveau décide de la visibilité par défaut de chaque section ; un interrupteur « off » des
// Réglages la masque toujours. Défaut = Détaillé (1) : rien de perdu pour les utilisateurs actuels.
section('widget.html — trois niveaux de détail');
const ramp = (a, b, n = 30) => Array.from({ length: n }, (_, i) => Math.round(a + (b - a) * i / (n - 1)));
const richSnap = {
  families: [
    { id: 'cpu', now: { total: 43, userPercent: 31, systemPercent: 12, coreTypes: 'EEEEPPPP',
        core0: 5, core1: 9, core2: 12, core3: 4, core4: 78, core5: 52, core6: 41, core7: 96 },
      series: { total: ramp(20, 43), systemPercent: ramp(5, 12), userPercent: ramp(15, 31) } },
    { id: 'ram', now: { usedPercent: 68, pressureLevel: 2, totalBytes: 34359738368, usedBytes: 23339012096,
        appBytes: 15246721024, wiredBytes: 3328599654, compressedBytes: 2576980377, cachedBytes: 6442450944,
        freeBytes: 6764573491, swapUsedBytes: 429496730, swapTotalBytes: 2147483648 }, series: { usedPercent: ramp(60, 68) } },
    { id: 'gpu', now: { usage: 24, renderer: 21, tiler: 9, memInUse: 1503238553 },
      series: { usage: ramp(10, 24), renderer: ramp(8, 21), tiler: ramp(2, 9) } },
    { id: 'network', now: { rxBytesPerSec: 1153434, txBytesPerSec: 86016, 'rx:en0': 1153434, 'tx:en0': 86016,
        'rx:utun3': 122880, 'tx:utun3': 4096, 'rx:awdl0': 0, 'tx:awdl0': 0, rxSessionBytes: 2469606195, txSessionBytes: 429496729 },
      series: { rxBytesPerSec: ramp(100000, 1153434), txBytesPerSec: ramp(9000, 86016) } },
    { id: 'sensors', now: { tempC: 50, dieMaxC: 50, dieAvgC: 44, dieCount: 20, deviceMaxC: 38, deviceAvgC: 33, deviceCount: 6,
        thermalState: 0, fan0: 1820 }, series: { tempC: ramp(40, 50) } },
    { id: 'battery', now: { percent: 82, charging: true, externalConnected: true, fullyCharged: false, healthPercent: 91,
        cycleCount: 218, powerWatts: 21.5, minutesRemaining: 48, temperatureC: 31, voltageV: 12.9, fullCapacity: 5673,
        designCapacity: 6249, adapterWatts: 94, conditionOK: true }, series: { percent: ramp(60, 82) } },
    { id: 'disk', now: { usedPercent: 90, totalBytes: 994662584320, freeBytes: 98784247808, readBytesPerSec: 129024,
        writeBytesPerSec: 1677721, 'vol:/': 90, 'volTotal:/': 994662584320, 'volFree:/': 98784247808,
        'vol:/Volumes/Data': 41, 'volTotal:/Volumes/Data': 2000398934016, 'volFree:/Volumes/Data': 1180235131904 },
      series: { readBytesPerSec: ramp(1000, 129024), writeBytesPerSec: ramp(5000, 1677721) } },
    { id: 'system', now: { load1: 2.14, load5: 1.87, load15: 1.52, processCount: 612, uptimeSec: 356400 }, series: {} },
  ],
  processes: Array.from({ length: 14 }, (_, i) => ({ pid: String(i + 1), name: `Proc ${i + 1}`, cpuPercent: 40 - i * 2,
    rssBytes: (1500 - i * 80) * 1048576, energyWatts: 0.2 })),
  intervalSeconds: 1, prefs: { theme: 'neon' } };
const RENDER = { cpu: 'renderCPU()', memory: 'renderMemory()', gpu: 'renderGPU()', network: 'renderNetwork()',
  temperature: 'renderTemperature()', battery: 'renderBattery()', disk: 'renderDisk()' };
function renderAt(id, lv, { snap = richSnap, panels } = {}) {
  const m = JSON.parse(JSON.stringify(snap));
  m.prefs = { theme: 'neon', ...(lv == null ? {} : { detail: { [id]: lv } }), ...(panels ? { panels } : {}) };
  widget('metrics = ' + JSON.stringify(m)); widget(`widgetId = ${JSON.stringify(id)}`);
  return widget(RENDER[id]);
}
const count = (html, re) => (html.match(re) || []).length;

// Défaut = Détaillé ; valeurs hors bornes ramenées au défaut ; le sélecteur vit dans les options du pied.
for (const id of Object.keys(RENDER)) {
  const def = renderAt(id, null);
  checkEqual(widget('level()'), 1, `${id} : niveau par défaut = Détaillé`);
  check(!/setDetail\(/.test(def), `${id} : pas de sélecteur au milieu des cartes`);
  for (const bad of [7, -1, 1.5]) { renderAt(id, bad); checkEqual(widget('level()'), 1, `${id} : niveau ${bad} hors bornes → défaut`); }
}
renderAt('cpu', 2);
check(!/setDetail\(/.test(widget('footer()')) && count(widget('footer()'), /openPanelApp/g) === 4 && /openDashboard/.test(widget('footer()')), 'pied : quatre apps, Status et options ; niveaux repliés');
widget('optionsOpen = true');
check(count(widget('footer()'), /setDetail\(/g) === 3 && /class="on" aria-pressed="true"[^>]*setDetail\(2\)/.test(widget('footer()')), 'options ouvertes : trois niveaux, l’actif est marqué');
widget('optionsOpen = false');

// Visibilité des sections par niveau : [motif, niveau minimal].
const GATES = {
  cpu: [[/data-s="split"/, 0], [/data-s="cores"/, 1], [/data-s="processes"/, 1], [/data-s="gpu"/, 1], [/data-s="load"/, 1], [/class="stat"/, 2]],
  memory: [[/r-big/, 0], [/data-s="breakdown"/, 1], [/data-s="processes"/, 1], [/cleanRam/, 1], [/cache de fichiers/, 2], [/class="stat"/, 2]],
  gpu: [[/r-sm/, 0], [/data-s="processes"/, 1], [/data-s="stages"/, 1], [/class="stat"/, 2]],
  network: [[/class="net-h"/, 0], [/Tailscale/, 1], [/IP publiques/, 1], [/data-s="processes"/, 1], [/data-s="session"/, 1], [/data-s="interfaces"/, 2], [/class="stat"/, 2]],
  temperature: [[/r-mid/, 0], [/data-s="detail"/, 1], [/data-s="power"/, 1], [/data-s="fans"/, 1], [/data-s="frequency"/, 1], [/data-s="chart"/, 2], [/class="stat"/, 2]],
  battery: [[/r-big/, 0], [/data-s="stats"/, 1], [/data-s="details"/, 1], [/class="stat"/, 2]],
  disk: [[/lecture/, 0], [/data-s="volumes"/, 1], [/utilisés sur/, 2], [/class="stat"/, 2]],
};
for (const [id, gates] of Object.entries(GATES))
  for (const [re, min] of gates)
    checkEqual([0, 1, 2].map(lv => re.test(plain(renderAt(id, lv)))), [0, 1, 2].map(lv => lv >= min),
      `${id} : ${re} visible à partir du niveau ${min}`);

// Résumé compact, hyper détaillé plus long que détaillé.
for (const id of Object.keys(RENDER)) {
  const [a, b, c] = [0, 1, 2].map(lv => renderAt(id, lv).length);
  check(a < b && b < c, `${id} : le contenu grandit du résumé au détaillé puis à l’hyper détaillé (${a} < ${b} < ${c})`);
}

// Longueur des listes : celle d'iStat en détaillé (8 pour le CPU, 5 ailleurs), plus en hyper détaillé.
checkEqual([1, 2].map(lv => count(renderAt('cpu', lv), />App \d+</g)), [8, 12], 'CPU : huit apps, puis douze');
checkEqual([1, 2].map(lv => count(renderAt('memory', lv), />Mem \d+</g)), [5, 10], 'Mémoire : cinq apps, puis dix');
check(/utun3/.test(renderAt('network', 2)) && !/awdl0/.test(renderAt('network', 2)), 'Réseau hyper détaillé : interfaces actives, pas les muettes');
checkEqual(count(renderAt('cpu', 1), /class="core"/g), 8, 'CPU : un anneau par cœur');
check(/>29 s</.test(plain(renderAt('cpu', 2))), 'hyper détaillé : durée de la fenêtre mesurée (30 points à 1 Hz)');
// Trois types de cœurs (M6) : trois légendes, moyenne par type.
{ const m = JSON.parse(JSON.stringify(richSnap)); m.families[0].now.coreTypes = 'EEEEPPSS'; const h = plain(renderAt('cpu', 1, { snap: m }));
  check(/Cœurs efficaces/.test(h) && /Cœurs performants/.test(h) && /Super cœurs/.test(h), 'CPU : super cœurs distingués des cœurs performants');
  check(/Super cœurs<\/span><span class="v">69</.test(h), 'CPU : moyenne des deux super cœurs (41 et 96)'); }

// Un interrupteur explicite « off » masque toujours la section, quel que soit le niveau.
for (const lv of [0, 1, 2]) for (const [id, sections] of Object.entries({ cpu: ['split', 'cores', 'processes', 'gpu', 'load'], memory: ['breakdown', 'processes', 'stats'],
  gpu: ['processes', 'stages'], network: ['processes', 'interfaces', 'session'], temperature: ['detail', 'power', 'fans', 'frequency', 'chart'], battery: ['stats', 'details', 'chart'], disk: ['chart', 'volumes', 'processes'] }))
  for (const key of sections)
    check(!renderAt(id, lv, { panels: { [id]: { [key]: false } } }).includes(`data-s="${key}"`), `${id} niveau ${lv} : section « ${key} » coupée`);
// Les Réglages proposent exactement les sections que le popup sait couper.
{ const keys = readFileSync(join(root, 'Resources', 'widget.html'), 'utf8');
  for (const [id, list] of Object.entries(dashboard('PANEL_SECTIONS'))) for (const key of list)
    check(keys.includes(`vis('${key}'`) || keys.includes(`on('${key}'`), `Réglages : ${id}.${key} existe dans le popup`); }
// … et un « on » explicite ne force pas une section au-dessus de son niveau minimal.
check(!/data-s="processes"/.test(renderAt('cpu', 0, { panels: { cpu: { processes: true } } })), 'résumé : « on » explicite ne dépasse pas le niveau minimal');

// Aucun undefined/NaN/null, aux 3 niveaux, données complètes puis partielles ou absentes.
const sparse = JSON.parse(JSON.stringify(richSnap));
for (const f of sparse.families) {
  f.series = {};
  if (f.id !== 'system') for (const k of Object.keys(f.now)) if (!['percent', 'total', 'usedPercent', 'usage', 'tempC'].includes(k)) delete f.now[k];
}
const bare = { families: richSnap.families.map(f => ({ id: f.id, now: {}, series: {} })), prefs: {} };
const cleanNull = h => noJunk(h) && !/Infinity/.test(h);
for (const id of Object.keys(RENDER)) for (const lv of [0, 1, 2]) {
  check(cleanNull(renderAt(id, lv)), `${id} niveau ${lv} : données complètes, aucun undefined/NaN`);
  check(cleanNull(renderAt(id, lv, { snap: sparse })), `${id} niveau ${lv} : données partielles, aucun undefined/NaN`);
  check(cleanNull(renderAt(id, lv, { snap: bare })), `${id} niveau ${lv} : valeurs absentes, aucun undefined/NaN`);
  check(cleanNull(renderAt(id, lv, { snap: { families: [], prefs: {} } })), `${id} niveau ${lv} : famille absente, aucun undefined/NaN`);
}
// Champs absents : la ligne disparaît au lieu d'afficher une valeur inventée.
setPanel({});
check(!/point chaud|Moyenne de la puce/.test(renderAt('temperature', 2, { snap: sparse }).split('data-s="chart"')[0]), 'capteurs : lignes de la puce absentes sans donnée');
check(!/data-s="stats"/.test(renderAt('battery', 1, { snap: sparse })), 'batterie : aucune ligne d’indicateur sans donnée');
setPanel(wpanel);

// Changer de niveau : message natif, et nouvelle mesure de hauteur même si la hauteur est inchangée.
renderAt('cpu', 1);
widget('window.__setH(300)'); widget('pushedHeight = 0; syncPanelHeight()');
widget('window.__sent = []');
widget('setDetail(2)');
const sentAfter = widget('window.__sent');
checkEqual(sentAfter[0], { action: 'setWidgetDetail', id: 'cpu', level: 2 }, 'setDetail : le niveau part au natif avec l’identifiant du widget');
checkEqual(widget('level()'), 2, 'setDetail : appliqué tout de suite côté page');
check(sentAfter.some(m => m.action === 'resizeWidgetPanel' && m.height === 300), 'setDetail : la mesure repart de zéro (hauteur renvoyée même inchangée)');
widget('window.__sent = []'); widget('setDetail(2)');
checkEqual(widget('window.__sent.length'), 0, 'setDetail : même niveau, rien n’est envoyé');
// Niveau poussé par le natif (prefs.detail) : même remise à zéro de la mesure.
widget('window.__sent = []');
widget('StatusWidget.show("cpu", ' + JSON.stringify({ ...richSnap, prefs: { theme: 'neon', detail: { cpu: 0 } } }) + ')');
check(widget('window.__sent').some(m => m.action === 'resizeWidgetPanel'), 'niveau changé par le natif : hauteur remesurée et renvoyée');
widget('metrics = ' + JSON.stringify(wsnap)); widget('widgetId = null');  // restaure

// ── Popup regroupé (widget.html) ─────────────────────────────────────────────
// Un seul panneau pour tous les widgets activés : les renderers existants, empilés, avec un niveau
// global (prefs.detail.grouped, défaut Résumé) ; cartes compactes au niveau Résumé.
section('widget.html — popup regroupé');
function groupedAt(lv, { widgets = Object.keys(RENDER), snap = richSnap, panels } = {}) {
  const m = JSON.parse(JSON.stringify(snap));
  m.prefs = { theme: 'neon', popupMode: 'grouped', widgets, ...(lv == null ? {} : { detail: { grouped: lv } }), ...(panels ? { panels } : {}) };
  widget('metrics = ' + JSON.stringify(m)); widget('widgetId = "grouped"');
  return widget('renderGrouped()');
}
const posOf = (html, id) => html.indexOf(`id="g-${id}"`);

// Niveau : Résumé par défaut (≠ Détaillé des popups séparés), valeurs hors bornes ramenées au Résumé.
groupedAt(null);
checkEqual(widget('level()'), 0, 'regroupé : niveau par défaut = Résumé');
for (const bad of [7, -1, 1.5, 'x']) { groupedAt(bad); checkEqual(widget('level()'), 0, `regroupé : niveau ${bad} hors bornes → Résumé`); }
checkEqual([0, 1, 2].map(lv => { groupedAt(lv); return widget('level()'); }), [0, 1, 2], 'regroupé : les trois niveaux sont lus dans detail.grouped');
renderAt('cpu', null); checkEqual(widget('level()'), 1, 'séparé : le défaut reste Détaillé');

// Widgets activés seulement, dans l'ordre fourni ; désactivés absents ; ids inconnus et doublons écartés.
for (const lv of [0, 1, 2]) {
  const html = groupedAt(lv, { widgets: ['disk', 'cpu', 'bogus', '__proto__', 'gpu', 'cpu', 'claudeWeek'] });
  const [d, c, g] = ['disk', 'cpu', 'gpu'].map(id => posOf(html, id));
  check(d > -1 && c > d && g > c, `regroupé niveau ${lv} : disque, CPU, GPU dans l’ordre d’affichage`);
  check(['memory', 'network', 'temperature', 'battery', 'bogus', 'claudeWeek'].every(id => posOf(html, id) === -1), `regroupé niveau ${lv} : widgets désactivés ou sans panneau absents`);
  checkEqual(count(html, /id="g-cpu"/g), 1, `regroupé niveau ${lv} : un widget en double n’apparaît qu’une fois`);
  checkEqual([count(groupedAt(lv), /id="g-/g), count(groupedAt(lv), /class="p-gh"/g)], [7, 5], `regroupé niveau ${lv} : sept sections, celles sans titre propre sont nommées`);
}
{ const [a, b, c] = [0, 1, 2].map(lv => groupedAt(lv).length); check(a < b && b < c, `regroupé : le contenu grandit avec le niveau (${a} < ${b} < ${c})`); }
// Interrupteurs de section : ceux du widget rendu, pas ceux d'un autre.
check(!groupedAt(1, { widgets: ['cpu'], panels: { cpu: { processes: false } } }).includes('data-s="processes"'), 'regroupé : processus CPU « off » masqués');
check(/Mem 1</.test(groupedAt(1, { panels: { cpu: { processes: false } } })), 'regroupé : l’interrupteur d’un widget ne masque pas la section d’un autre');
// Aucun undefined/NaN : données complètes, partielles, absentes, familles manquantes ; liste vide.
for (const lv of [0, 1, 2]) {
  check(cleanNull(groupedAt(lv)), `regroupé niveau ${lv} : données complètes, aucun undefined/NaN`);
  check(cleanNull(groupedAt(lv, { snap: sparse })), `regroupé niveau ${lv} : données partielles, aucun undefined/NaN`);
  check(cleanNull(groupedAt(lv, { snap: bare })), `regroupé niveau ${lv} : valeurs absentes, aucun undefined/NaN`);
  check(cleanNull(groupedAt(lv, { snap: { families: [], prefs: {} } })), `regroupé niveau ${lv} : familles absentes, aucun undefined/NaN`);
  check(/Aucun widget activé/.test(groupedAt(lv, { widgets: [] })) && !/p-gh/.test(groupedAt(lv, { widgets: [] })), `regroupé niveau ${lv} : liste vide, message sans section`);
}
widget('document.querySelector = () => ({innerHTML:"", getBoundingClientRect:()=>({height:300, top:0})})');
{ const m = JSON.parse(JSON.stringify(richSnap)); m.prefs = { theme: 'neon', popupMode: 'separate', widgets: ['cpu', 'disk'], detail: { cpu: 2 } };
  widget('StatusWidget.show("cpu", ' + JSON.stringify(m) + ')');
  checkEqual(widget('document.documentElement.dataset.mode'), 'separate', 'séparé : le document reste en mode séparé');
  checkEqual(widget('level()'), 2, 'séparé : le niveau par widget reste celui de detail[id]');
  widget('StatusWidget.show("grouped", ' + JSON.stringify(m) + ')');
  checkEqual(widget('document.documentElement.dataset.mode'), 'grouped', 'regroupé : le document passe en mode regroupé'); }
// Relevé détaillé : adopté tel quel, icônes cumulées d'un envoi à l'autre, oublié au changement de widget.
widget('icons = {}');
widget('StatusWidget.panel({panel:{cpuProcs:[]},icons:{"/a.app":"data:1"}})'); widget('StatusWidget.panel({panel:{memProcs:[]},icons:{"/b.app":"data:2"}})');
checkEqual([widget('Object.keys(panel)'), widget('Object.keys(icons)')], [['memProcs'], ['/a.app', '/b.app']], 'relevé remplacé, icônes conservées');
widget('StatusWidget.show("memory", ' + JSON.stringify(richSnap) + ')');
checkEqual(widget('Object.keys(panel)'), [], 'changement de widget : l’ancien relevé est oublié');
setPanel(wpanel);

// Mesure de hauteur : repart de zéro au changement de niveau et de liste de widgets (regroupé).
widget('window.__sent = []');
widget('document.querySelector = () => ({getBoundingClientRect:()=>({height:__h, top:0}), offsetHeight:0, className:""})');
widget('window.__setH(400)');
{ const m = n => { const s = JSON.parse(JSON.stringify(richSnap)); s.prefs = { theme: 'neon', widgets: n, detail: { grouped: 0 } }; return JSON.stringify(s); };
  widget(`StatusWidget.show("grouped", ${m(['cpu', 'disk'])})`);
  checkEqual(widget('window.__sent'), [{ action: 'resizeWidgetPanel', id: 'grouped', height: 400 }], 'regroupé : la hauteur mesurée part avec l’identifiant « grouped »');
  widget('window.__sent = []'); widget(`StatusWidget.updateMetrics(${m(['cpu', 'disk'])})`);
  checkEqual(widget('window.__sent.length'), 0, 'regroupé : tick sans changement de hauteur, rien d’envoyé');
  widget(`StatusWidget.show("grouped", ${m(['cpu', 'disk', 'gpu'])})`);
  checkEqual(widget('window.__sent.length'), 1, 'regroupé : liste de widgets modifiée, hauteur remesurée même inchangée');
  widget('window.__sent = []'); widget('setDetail(2)');
  checkEqual(widget('window.__sent')[0], { action: 'setWidgetDetail', id: 'grouped', level: 2 }, 'regroupé : le niveau global part au natif sous l’id « grouped »');
  check(widget('window.__sent').some(m => m.action === 'resizeWidgetPanel'), 'regroupé : changement de niveau, hauteur remesurée');
  checkEqual(widget('level()'), 2, 'regroupé : niveau appliqué tout de suite côté page');
  // Changer de panneau (regroupé → widget séparé) remet la mesure à zéro aussi.
  widget('window.__sent = []'); widget(`StatusWidget.show("cpu", ${m(['cpu'])})`);
  check(widget('window.__sent').some(x => x.id === 'cpu'), 'passage regroupé → séparé : hauteur remesurée'); }

// Focus : l'icône cliquée amène sa section sous l'en-tête fixe ; consommé une fois, id inconnu ignoré.
widget('window.__scrolls = []; window.scrollTo = (x, y) => window.__scrolls.push(y)');
widget('document.querySelector = sel => ({getBoundingClientRect:()=>({height:__h, top: sel === "#g-disk" ? 900 : sel === "#g-gpu" ? 40 : 0}), offsetHeight: 80, className:""})');
{ const m = JSON.parse(JSON.stringify(richSnap)); m.prefs = { theme: 'neon', widgets: Object.keys(RENDER), detail: { grouped: 1 } };
  const s = JSON.stringify(m);
  widget(`StatusWidget.show("grouped", ${s}, "disk")`);
  checkEqual(widget('window.__scrolls').at(-1), 892, 'focus : défilement jusqu’à la section du disque, moins une marge');
  widget('window.__scrolls = []'); widget(`StatusWidget.show("grouped", ${s}, "gpu")`);
  checkEqual(widget('window.__scrolls'), [32], 'focus : défilement court pour une section proche');
  widget('window.__scrolls = []'); widget(`StatusWidget.show("grouped", ${s}, "bogus")`);
  checkEqual(widget('window.__scrolls'), [], 'focus : id inconnu ignoré');
  widget('window.__scrolls = []'); widget(`StatusWidget.show("grouped", ${s})`);
  checkEqual(widget('window.__scrolls'), [], 'focus : un rafraîchissement sans focus ne fait pas défiler');
  widget(`StatusWidget.show("cpu", ${s}, "disk")`);
  widget('window.__scrolls = []'); widget(`StatusWidget.show("cpu", ${s})`);
  checkEqual(widget('window.__scrolls'), [], 'séparé : aucun défilement'); }
widget('metrics = ' + JSON.stringify(wsnap)); widget('widgetId = null');  // restaure

// Réglage « Popups des widgets » (dashboard).
section('dashboard.html — réglage « Popups des widgets »');
{ const row = p => dashboard(`widgetPopupModeRow(${JSON.stringify(p)})`);
  check(/Popups des widgets/.test(row({})) && /Chaque icône ouvre/.test(row({})), 'réglage : titre et courte description');
  check(/class="seg on" aria-pressed="true"[^>]*>Séparés</.test(row({})), 'réglage : Séparés actif par défaut');
  check(/class="seg on" aria-pressed="true"[^>]*>Séparés</.test(row({ widgetPopupMode: 'bogus' })), 'réglage : valeur inconnue → Séparés');
  check(/class="seg on" aria-pressed="true"[^>]*>Regroupé</.test(row({ widgetPopupMode: 'grouped' })), 'réglage : Regroupé actif quand choisi');
  check(row({}).includes(`send('setWidgetPopupMode',{mode:'grouped'})`) && row({}).includes(`send('setWidgetPopupMode',{mode:'separate'})`), 'réglage : chaque segment envoie setWidgetPopupMode');
  check(/Chaque icône ouvre le panneau de son propre widget/.test(row({})) && /un seul popup avec tous les widgets activés/.test(row({ widgetPopupMode: 'grouped' })), 'réglage : description du mode choisi');
  check(dashboard(`menuBarSettings({prefs:{}},{widgetPopupMode:'grouped',menuBarWidgets:['cpu']})`).includes('setWidgetPopupMode'), 'réglage : présent dans la section des widgets système (Affichage)'); }

// ── Couleurs des éléments (widget.html) ─────────────────────────────────────
// prefs.elementColors[widgetId][élément] : nom de palette ou #RRGGBB. Absent, invalide ou hors liste
// blanche : le renderer garde le jeton de thème qu'il utilisait avant (aucun changement par défaut).
section('widget.html — couleurs choisies par élément');
{
  const withColors = (id, lv, elementColors, extra = {}) => {
    const m = JSON.parse(JSON.stringify(richSnap));
    m.prefs = { theme: 'neon', detail: { [id]: lv }, ...(elementColors ? { elementColors } : {}), ...extra };
    widget('metrics = ' + JSON.stringify(m)); widget(`widgetId = ${JSON.stringify(id)}`);
    return widget(RENDER[id]);
  };
  const setPrefs = ec => { widget('metrics = ' + JSON.stringify({ ...richSnap, prefs: { elementColors: ec } })); };

  // elColor : le choix de l'utilisateur, ou le repli.
  setPrefs({ cpu: { perf: 'orange', eff: '#00aabb', user: 'teal', system: 'nimportequoi', curve: '#12345', bogus: 'red' }, network: { down: 'sky', up: 'white' } });
  checkEqual(widget('elColor("cpu","perf","var(--k)")'), '#FF9933', 'elColor : nom de palette → valeur hexadécimale');
  checkEqual(widget('elColor("cpu","eff","var(--k)")'), '#00AABB', 'elColor : #rrggbb accepté, mis en majuscules');
  checkEqual(widget('elColor("cpu","user","var(--k)")'), '#2EC4B6', 'elColor : nouvelle couleur de la palette élargie (teal)');
  checkEqual(widget('elColor("cpu","system","var(--amber)")'), 'var(--amber)', 'elColor : nom inconnu → jeton de thème');
  checkEqual(widget('elColor("cpu","curve","var(--chart-a)")'), 'var(--chart-a)', 'elColor : hexadécimal invalide (#12345) ignoré');
  checkEqual(widget('elColor("cpu","bogus","var(--k)")'), 'var(--k)', 'elColor : élément hors liste blanche ignoré, même présent dans les préférences');
  checkEqual(widget('elColor("network","perf","var(--k)")'), 'var(--k)', 'elColor : élément d’un autre widget ignoré');
  checkEqual(widget('elColor("disk","read","var(--chart-a)")'), 'var(--chart-a)', 'elColor : widget sans réglage → repli');
  checkEqual(widget('elColor("__proto__","curve","var(--k)")'), 'var(--k)', 'elColor : identifiant « __proto__ » sans effet');
  checkEqual(widget('elColor(null,"curve","var(--k)")'), 'var(--k)', 'elColor : identifiant nul sans effet');
  for (const bad of ['#GGGGGG', '#ff00ff\\n', 'red;background:url(x)', '#fff', 'rgb(1,2,3)', '', 'var(--danger)', '#FF00FF"onload="x'])
    { setPrefs({ cpu: { perf: bad } }); checkEqual(widget('elColor("cpu","perf","FALLBACK")'), 'FALLBACK', `elColor : « ${bad} » refusé`); }
  for (const bad of [42, null, true, ['red'], { a: 1 }])
    { setPrefs({ cpu: { perf: bad } }); checkEqual(widget('elColor("cpu","perf","FALLBACK")'), 'FALLBACK', `elColor : valeur ${JSON.stringify(bad)} refusée`); }
  widget('metrics = ' + JSON.stringify({ families: [], prefs: { elementColors: 'oops' } }));
  checkEqual(widget('elColor("cpu","perf","FALLBACK")'), 'FALLBACK', 'elColor : elementColors mal formé ignoré');
  widget('metrics = null'); checkEqual(widget('elColor("cpu","perf","FALLBACK")'), 'FALLBACK', 'elColor : sans données, repli');
  // Aucune valeur choisie ne peut sortir de la forme « #RRGGBB » : pas d’injection dans le style.
  setPrefs({ cpu: { perf: 'red;background:url(x)' } });
  check(!/url\(x\)/.test(withColors('cpu', 1, { cpu: { perf: 'red;background:url(x)', eff: '#00AABB"onload="x' } })), 'CPU : valeur piégée jamais recopiée dans le HTML');

  // Palette de widget.html = celle des Réglages (le natif est comparé dans native-tests).
  checkEqual(widget('Object.keys(WIDGET_PALETTE).length'), dashboard('WIDGET_COLORS.length - 1'), 'palette : widget.html et dashboard.html ont autant de couleurs');
  checkEqual(widget('Object.entries(WIDGET_PALETTE)'), dashboard('WIDGET_COLORS.filter(([c])=>c!=="auto")'), 'palette : mêmes noms, mêmes valeurs, même ordre dans les deux pages');
  checkEqual(widget('ELEMENTS'), dashboard('PANEL_ELEMENTS'), 'éléments : mêmes listes dans widget.html et dashboard.html');

  // Par défaut (rien de choisi) : mêmes jetons de thème qu’avant, aucune variable --ec ni couleur imposée.
  for (const id of Object.keys(RENDER)) for (const lv of [0, 1, 2]) {
    const html = withColors(id, lv, null);
    check(!/#[0-9A-Fa-f]{6}/.test(html), `${id} niveau ${lv} : sans choix, aucune couleur d’élément dans le rendu`);
    const withEmpty = withColors(id, lv, {});
    check(withEmpty === html, `${id} niveau ${lv} : elementColors vide = absent`);
  }
  // CPU : barres utilisateur/système, anneaux et légende par type de cœur.
  const cpu = withColors('cpu', 2, { cpu: { perf: 'orange', eff: '#00AABB', user: 'mint', system: 'magenta' } });
  check(noJunk(cpu), 'CPU coloré : aucun NaN/undefined/null');
  check(count(cpu, /stroke:#FF9933/g) === 4 && count(cpu, /background:#FF9933/g) === 1, 'CPU : 4 anneaux de performance et leur légende en orange');
  check(count(cpu, /stroke:#00AABB/g) === 4 && count(cpu, /background:#00AABB/g) === 1, 'CPU : 4 anneaux d’efficacité et leur légende en #00AABB');
  check(cpu.includes('fill:#7EEAC0') && cpu.includes('fill:#E04FD8') && cpu.includes('background:#7EEAC0'), 'CPU : barres et pastilles utilisateur/système');
  check(withColors('cpu', 1, { cpu: { curve: 'violet' } }, { panels: { cpu: { split: false } } }).includes('fill:#8A5CF6'), 'CPU : sans découpe, les barres prennent la couleur « courbe »');
  // Mémoire : trois segments (anneau ET légende), pression à part.
  const mem = withColors('memory', 2, { memory: { app: 'lime', wired: 'coral', compressed: 'indigo', cache: 'brown', curve: 'sky' } });
  check(['#B5E655', '#FF7F7A', '#5B6CFF'].every(c => mem.includes(`stroke:${c}`) && mem.includes(`background:${c}`)), 'Mémoire : chaque segment a sa couleur, dans l’anneau et la légende');
  check(mem.includes('background:#A9744F'), 'Mémoire : cache coloré');
  { const m = JSON.parse(JSON.stringify(richSnap)); Object.assign(m.families[1].now, { pressureLevel: 4, pressurePercent: 95 });
    m.prefs = { elementColors: { memory: { curve: 'sky' } } }; widget('metrics = ' + JSON.stringify(m)); widget('widgetId = "memory"');
    const h = widget('renderMemory()'); check(h.includes('stroke:var(--crit)') && !h.includes('stroke:#66C2FF'), 'Mémoire : une pression critique reste rouge'); }
  const net = withColors('network', 2, { network: { down: 'red', up: '#112233' } });
  check(['#FF615A', '#112233'].every(c => net.includes(`fill:${c}`) && net.includes(`background:${c}`)), 'Réseau : barres et pastilles ↓/↑ colorées');
  const gpu = withColors('gpu', 2, { gpu: { curve: 'yellow', renderer: 'pink', tiler: 'lime' } });
  check(gpu.includes('stroke:#FFE14D') && gpu.includes('fill:#FFE14D') && gpu.includes('background:#FF73B3') && gpu.includes('background:#B5E655'), 'GPU : anneaux, barres, rendu et tuilage colorés');
  check(withColors('temperature', 1, { temperature: { curve: 'sky' } }).includes('stroke:#66C2FF'), 'Capteurs : anneaux colorés');
  check(withColors('battery', 1, { battery: { curve: 'violet' } }).includes('stroke:#8A5CF6'), 'Batterie : anneau de charge coloré');
  const disk = withColors('disk', 2, { disk: { read: 'cyan', write: 'orange', volumes: 'teal' } });
  check(disk.includes('fill:#4CCCE6') && disk.includes('fill:#FF9933'), 'Disque : lecture et écriture colorées');
  check(/width:41\.0%;background:#2EC4B6/.test(disk), 'Disque : volume sain en teal');
  check(/width:90\.0%;background:var\(--crit\)/.test(disk), 'Disque : un volume plein reste rouge (la sévérité prime)');
  // Un widget n’est jamais teinté par les réglages d’un autre.
  check(!withColors('cpu', 1, { memory: { app: 'red' }, network: { down: 'red' } }).includes('#FF615A'), 'CPU : les couleurs des autres widgets sont sans effet');

  // Regroupé : chaque section lit les couleurs de SON widget.
  { const m = JSON.parse(JSON.stringify(richSnap));
    m.prefs = { popupMode: 'grouped', widgets: ['cpu', 'memory', 'network'], detail: { grouped: 1 }, elementColors: { memory: { app: 'red' }, network: { up: 'sky' } } };
    widget('metrics = ' + JSON.stringify(m)); widget('widgetId = "grouped"'); const html = widget('renderGrouped()');
    const [memAt, netAt] = ['memory', 'network'].map(id => html.indexOf(`id="g-${id}"`));
    check(!html.slice(0, memAt).includes('#FF615A') && html.slice(memAt, netAt).includes('#FF615A') && html.slice(netAt).includes('#66C2FF'), 'Regroupé : couleurs appliquées section par section'); }
  widget('metrics = ' + JSON.stringify(wsnap)); widget('widgetId = null');  // restaure
}

// ── Réglages : couleurs de l’icône et des éléments (dashboard.html) ──────────
section('dashboard.html — palette élargie, couleur personnalisée, couleurs du panneau');
{
  const names = dashboard('WIDGET_COLORS.map(([c])=>c)');
  check(names.length >= 25 && names[0] === 'auto', `palette : ${names.length - 1} couleurs + auto en tête`);
  for (const legacy of ['auto', 'blue', 'green', 'purple', 'cyan', 'orange', 'amber', 'red', 'pink', 'gray']) check(names.includes(legacy), `palette : nom historique « ${legacy} » conservé`);
  check(dashboard('WIDGET_COLORS.every(([c,h])=>c==="auto"||/^#[0-9A-F]{6}$/.test(h))'), 'palette : chaque couleur nommée est un #RRGGBB majuscule');
  check(dashboard('new Set(WIDGET_COLORS.map(([,h])=>h)).size') === names.length, 'palette : aucune valeur en double');
  const keys = [...names.filter(c => c !== 'auto').map(c => 'color.' + c), 'color.custom', 'col.title', 'col.auto', 'col.autoHint',
    ...Object.entries(dashboard('PANEL_ELEMENTS')).flatMap(([id, els]) => els.map(e => `col.${id}.${e}`))];
  for (const lang of ['fr', 'en', 'es', 'it']) {
    const dict = loadDictionary(lang);
    check(keys.every(k => typeof dict[k] === 'string' && dict[k].trim()), `${lang} : ${keys.length} clés color.* / col.* définies`);
  }
  // Validation stricte côté JS.
  for (const ok of ['#000000', '#ffffff', '#4C90FF', '#aBcDeF']) check(dashboard(`isHexColor(${JSON.stringify(ok)})`) === true, `isHexColor : ${ok} accepté`);
  for (const bad of ['#FFF', '#GGGGGG', '000000', '#0000000', '#00000', ' #000000', '#000000 ', '#000000\n', 'red', '', null, undefined, 7])
    check(dashboard(`isHexColor(${JSON.stringify(bad) ?? 'undefined'})`) === false, `isHexColor : ${JSON.stringify(bad)} refusé`);
  checkEqual(dashboard('colorValue("#33a6ff")'), '#33A6FF', 'colorValue : hexadécimal en majuscules');
  checkEqual(dashboard('colorValue("teal")'), 'teal', 'colorValue : nom de palette conservé');
  checkEqual(dashboard('[colorValue(undefined),colorValue("auto"),colorValue("inconnu"),colorValue("#12"),colorValue(5)]'), ['auto', 'auto', 'auto', 'auto', 'auto'], 'colorValue : absent/inconnu/invalide → auto');
  // Messages envoyés au natif.
  checkEqual(dashboard('colorMessage({id:"cpu"},"teal")'), ['setMenuBarWidgetStyle', { id: 'cpu', color: 'teal' }], 'message : couleur de l’icône (nom)');
  checkEqual(dashboard('colorMessage({id:"cpu"},"#AA00FF")'), ['setMenuBarWidgetStyle', { id: 'cpu', color: '#AA00FF' }], 'message : couleur de l’icône (hexadécimal)');
  checkEqual(dashboard('colorMessage({id:"cpu",el:"perf"},"orange")'), ['setWidgetElementColor', { id: 'cpu', element: 'perf', color: 'orange' }], 'message : couleur d’un élément');
  checkEqual(dashboard('colorMessage({id:"cpu",el:"perf"},"auto")'), ['setWidgetElementColor', { id: 'cpu', element: 'perf', color: 'auto' }], 'message : « auto » efface la couleur d’un élément');
  for (const [d, v, why] of [['{id:"cpu"}', '"#FFF"', 'hexadécimal court'], ['{id:"cpu"}', '"javascript:1"', 'valeur étrangère'], ['{id:"cpu",el:"down"}', '"red"', 'élément d’un autre widget'],
    ['{id:"cpu",el:"bogus"}', '"red"', 'élément inconnu'], ['{id:"bogus"}', '"red"', 'widget inconnu'], ['{id:"bogus",el:"perf"}', '"red"', 'widget inconnu (élément)'], ['null', '"red"', 'sans cible']])
    check(dashboard(`colorMessage(${d},${v})`) === null, `message refusé : ${why}`);
  // Sélecteur personnalisé : validation avant envoi, aperçu local.
  const preview = (value, dataset) => dashboard(`(()=>{const p={style:{}};pickCustomColor({value:${JSON.stringify(value)},dataset:${JSON.stringify(dataset)},parentNode:p});return p.style.background})()`);
  checkEqual(preview('#12abEF', { id: 'cpu', el: 'perf' }), '#12abEF', 'pickCustomColor : aperçu immédiat sur la pastille');
  checkEqual(preview('#12345', { id: 'cpu' }), undefined, 'pickCustomColor : hexadécimal invalide ignoré (pas d’aperçu)');
  checkEqual(preview('#12abEF', { id: 'cpu', el: 'down' }), undefined, 'pickCustomColor : élément hors liste blanche ignoré');
  checkEqual(preview('#12abEF', { id: 'bogus' }), undefined, 'pickCustomColor : widget inconnu ignoré');
  check(dashboard('colorBusyUntil>Date.now()'), 'pickCustomColor : le rendu est suspendu pendant la sélection');
  check(dashboard('colorPickerBusy()') === false, 'rendu : jamais suspendu sans champ couleur actif');

  // Rangée d’icône : 24 couleurs + auto + personnalisée.
  const row = (cfg, extra = {}) => plain(openRows(dashboard, { menuBarWidgets: ['cpu', 'memory'], menuBarWidgetConfig: cfg, ...extra }));
  const iconRow = row({}).split('<details')[0];
  check(count(iconRow, /class="wc-swatch/g) >= 26 && /wc-swatch custom/.test(iconRow), 'rangée de l’icône : toutes les pastilles et la personnalisée');
  check(/<input type="color" value="#4C90FF" data-id="cpu"/.test(iconRow), 'rangée de l’icône : sélecteur <input type="color"> lié au widget');
  check(/class="wc-swatch on" title="[^"]*" style="background:var\(--muted\)"/.test(iconRow), 'rangée de l’icône : « auto » actif par défaut');
  check(row({ cpu: { color: 'teal' } }).split('<details')[0].includes('class="wc-swatch on" title="Turquoise" style="background:#2EC4B6"'), 'rangée de l’icône : nouvelle couleur nommée active');
  const custom = row({ cpu: { color: '#33a6ff' } }).split('<details')[0];
  check(/wc-swatch custom on" title="Personnalisée…" style="background:#33A6FF"><input type="color" value="#33A6FF"/.test(custom), 'rangée de l’icône : couleur personnalisée active, aperçu et valeur');
  check(count(custom, /wc-swatch on/g) === 0, 'rangée de l’icône : une seule pastille active (la personnalisée)');
  const bogus = row({ cpu: { color: '#12' } }).split('<details')[0];
  check(/class="wc-swatch on" title="[^"]*" style="background:var\(--muted\)"/.test(bogus) && !/custom on/.test(bogus), 'rangée de l’icône : préférence invalide → auto');
  check(!row({ cpu: { color: '"><img src=x onerror=1>' } }).includes('onerror'), 'rangée de l’icône : valeur piégée jamais recopiée');
  // Couleurs du panneau : un <details> replié par widget activé, une ligne par élément.
  const html = row({}, { widgetElementColors: { cpu: { perf: 'orange', eff: '#00aabb' } } });
  check(count(html, /<details class="wc-el"/g) === 2, 'couleurs du panneau : un <details> par widget activé (cpu, memory)');
  check(!/<details class="wc-el" open/.test(html), 'couleurs du panneau : replié par défaut');
  check(/<summary>Couleurs du panneau<\/summary>/.test(html), 'couleurs du panneau : titre français');
  const cpuBlock = html.split('<details class="wc-el"')[1];
  check(count(cpuBlock.split('</details>')[0], /class="wc-el-row"/g) === 7, 'couleurs du panneau CPU : 7 lignes (en-têtes, courbe, super cœurs, performance, efficacité, utilisateur, système)');
  for (const label of ['Courbe', 'Cœurs de performance', 'Cœurs d’efficacité', 'Utilisateur', 'Système']) check(cpuBlock.includes(`>${label}</span>`), `couleurs du panneau CPU : libellé « ${label} »`);
  const perfRow = cpuBlock.split('wc-el-row')[4];
  check(/class="wc-swatch on" title="Orange" style="background:#FF9933" onclick="send\(\.\.\.colorMessage\(\{id:'cpu',el:'perf'\},'orange'\)\)"/.test(perfRow), 'ligne performance : orange actif, envoie setWidgetElementColor');
  check(/class="wc-auto " title="Couleur du thème"/.test(perfRow) && />Auto<\/button>/.test(perfRow), 'ligne performance : bouton « Auto » inactif quand une couleur est choisie');
  const effRow = cpuBlock.split('wc-el-row')[5];
  check(/wc-swatch custom on" title="Personnalisée…" style="background:#00AABB"><input type="color" value="#00AABB" data-id="cpu" data-el="eff"/.test(effRow), 'ligne efficacité : couleur personnalisée active (hexadécimal en majuscules)');
  const curveRow = cpuBlock.split('wc-el-row')[1];
  check(/class="wc-auto on"/.test(curveRow) && count(curveRow, /wc-swatch on/g) === 0, 'ligne courbe : Auto actif, aucune pastille active par défaut');
  check(count(curveRow, /class="wc-swatch /g) === names.length - 1 + 1, 'ligne : toutes les couleurs nommées + la personnalisée (sans la pastille « auto »)');
  check(!/class="wc-swatch[^"]*" title="[^"]*" style="background:var\(--muted\)"/.test(curveRow), 'ligne d’élément : pas de pastille « auto » (le bouton texte la remplace)');
  const memBlock = html.split('<details class="wc-el"')[2].split('</details>')[0];
  check(count(memBlock, /class="wc-el-row"/g) === 6 && memBlock.includes('>Applications</span>') && memBlock.includes('>Système (résidente)</span>'), 'couleurs du panneau mémoire : 6 lignes');
  // État déplié conservé d’un rendu à l’autre.
  dashboard('toggleElementColors("cpu",true)');
  check(/<details class="wc-el" open ontoggle="toggleElementColors\('cpu'/.test(row({})), 'couleurs du panneau : l’état déplié survit au re-rendu');
  dashboard('toggleElementColors("cpu",false)');
  // Widgets inactifs ou sans élément : rien.
  check(!/wc-el/.test(plain(dashboard(`widgetConfigRows(${JSON.stringify({ menuBarWidgets: [] })})`))), 'couleurs du panneau : rien pour un widget désactivé');
  checkEqual(dashboard('elementColorRows("claudeWeek",{})'), '', 'couleurs du panneau : rien pour un widget de quotas');
  check(dashboard('elementColorRows("cpu","bogus")').includes('class="wc-el-row"'), 'couleurs du panneau : préférences mal formées tolérées');
  // Autres langues : les libellés suivent.
  const en = sandboxFor('dashboard.html', 'en');
  check(plain(openRows(en, { menuBarWidgets: ['cpu'], menuBarWidgetConfig: {} })).includes('Performance cores'), 'couleurs du panneau : anglais');
  // Le natif est la dernière barrière : l’action existe avec liste blanche et validation.
  const nativeSource = readFileSync(join(root, 'Native', 'Status.m'), 'utf8');
  const action = nativeSource.slice(nativeSource.indexOf('@"setWidgetElementColor"'));
  check(/TMWidgetElementKeys\(wid\) containsObject:element/.test(action.slice(0, 900)) && /TMWidgetNormalizedColor\(raw, NO\)/.test(action.slice(0, 900)), 'natif : setWidgetElementColor valide l’id, l’élément et la couleur');
  check(/@"elementColors": \[self widgetElementColorsPayload\]/.test(nativeSource) && /@"widgetElementColors": \[self widgetElementColorsPayload\]/.test(nativeSource), 'natif : le panneau widget ET le dashboard reçoivent les couleurs');
}

// Icône et valeur indépendantes : un sélecteur à segments par widget affiché.
section('dashboard.html — Affichage du widget (icône / valeur)');
{
  const rows = (cfg, widgets = ['cpu', 'memory'], evalIn = dashboard) =>
    plain(openRows(evalIn, { menuBarWidgets: widgets, menuBarWidgetConfig: cfg }));
  const displayBlock = (html, index = 0) => (html.split('class="wc-display"')[index + 1] || '').split('</span></span>')[0];
  const active = block => [...block.matchAll(/class="seg on"[^>]*>([^<]*)</g)].map(m => m[1]);
  checkEqual(dashboard('WIDGET_DISPLAYS'), ['auto', 'both', 'icon', 'value'], 'affichage : auto, icône + valeur, icône seule, valeur seule');
  const defaults = rows({});
  check(count(defaults, /class="wc-display"/g) === 2, 'affichage : un sélecteur par widget affiché (cpu, memory)');
  const first = displayBlock(defaults, 0);
  checkEqual([...first.matchAll(/<button class="seg[^"]*"[^>]*>([^<]*)</g)].map(m => m[1]), ['Auto', 'Icône + valeur', 'Icône seule', 'Valeur seule'], 'affichage : quatre segments, en français');
  check(defaults.includes('<span>Affichage</span><span class="wc-display">'), 'affichage : libellé « Affichage »');
  checkEqual(active(first), ['Auto'], 'affichage : « Auto » actif par défaut');
  check(/segmented" role="group"/.test(first) && count(first, /aria-pressed="(true|false)"/g) === 4, 'affichage : réutilise .segmented / .seg, état exposé (aria-pressed)');
  check(!/#[0-9a-fA-F]{3,6}/.test(first), 'affichage : aucune couleur en dur dans le sélecteur');
  check(/onclick="send\('setMenuBarWidgetStyle',\{id:'cpu',display:'icon'\}\)"/.test(first), 'affichage : le clic envoie setMenuBarWidgetStyle {id, display}');
  for (const [value, label] of [['both', 'Icône + valeur'], ['icon', 'Icône seule'], ['value', 'Valeur seule'], ['auto', 'Auto']]) {
    const html = rows({ cpu: { display: value } });
    checkEqual(active(displayBlock(html, 0)), [label], `affichage : « ${value} » → segment « ${label} » actif`);
    checkEqual(active(displayBlock(html, 1)), ['Auto'], `affichage : l’autre widget reste sur Auto (cpu = ${value})`);
  }
  for (const bad of ['bogus', '', 'ICON', 7, null, ['icon'], { x: 1 }, '"><img src=x onerror=1>'])
    checkEqual(active(displayBlock(rows({ cpu: { display: bad } }), 0)), ['Auto'], `affichage : valeur inconnue ${JSON.stringify(bad)} → Auto`);
  check(!rows({ cpu: { display: '"><img src=x onerror=1>' } }).includes('onerror'), 'affichage : valeur piégée jamais recopiée');
  check(!/wc-display/.test(rows({}, [])) && count(rows({}, ['cpu']), /wc-display/g) === 1, 'affichage : rien pour un widget masqué');
  check(dashboard('displayValue("both")') === 'both' && dashboard('displayValue("x")') === 'auto' && dashboard('displayValue(undefined)') === 'auto', 'displayValue : liste blanche, repli sur auto');
  const enHtml = rows({ cpu: { display: 'icon' } }, ['cpu'], sandboxFor('dashboard.html', 'en'));
  checkEqual(active(displayBlock(enHtml, 0)), ['Icon only'], 'affichage : anglais');
  check(enHtml.includes('<span>Display</span><span class="wc-display">'), 'affichage : libellé anglais');
  // Le natif reste la dernière barrière : liste blanche, redessin immédiat, même liste des deux côtés.
  const native = readFileSync(join(root, 'Native', 'Status.m'), 'utf8');
  const style = native.slice(native.indexOf('[action isEqualToString:@"setMenuBarWidgetStyle"]'));
  check(/TMWidgetDisplayIsAllowed\(body\[@"display"\]\)\) one\[@"display"\]/.test(style.slice(0, 1500)), 'natif : setMenuBarWidgetStyle valide « display » contre la liste blanche');
  check(/widgetSignatures removeObjectForKey:wid/.test(style.slice(0, 1800)), 'natif : le changement invalide la signature du widget (redessin immédiat)');
  const lib = readFileSync(join(root, 'Native', 'StatusMenuBarWidgets.m'), 'utf8');
  check(lib.includes('TMWidgetDisplayModes(void) { return @[@"auto", @"both", @"icon", @"value"]; }'), 'natif : mêmes modes que WIDGET_DISPLAYS');
}

// Échelle auto : la crête ne doit pas toucher le bord haut, sinon la courbe se lit comme saturée.
section('widget.html — graphiques en barres');
{ const heights = html => [...html.matchAll(/v-([\d.]+)h2/g)].map(m => +m[1]);
  widget('widgetId = "cpu"');
  checkEqual(heights(widget('bars([{values:[50,100],color:"red"}],{h:70,max:100})')), [35, 70], 'échelle 0-100 : 100 % touche le haut du cadre');
  checkEqual(heights(widget('bars([{values:[10,40],color:"red"}],{h:70})')), [17.5, 70], 'échelle auto : la crête occupe toute la hauteur');
  checkEqual(heights(widget('bars([{values:[60,60],color:"red"},{values:[60,60],color:"blue"}],{h:100,max:100})')), [60, 60, 40, 40], 'séries empilées : jamais au-delà du cadre');
  check(!/<path/.test(widget('bars([{values:[],color:"red"}])')), 'aucun point : cadre vide, pas de barre inventée');
  check(count(widget('bars([{values:Array(300).fill(1),color:"red"}])'), /M/g) <= 80, 'seules les barres qui tiennent dans la carte sont dessinées');
  widget('widgetId = null'); }

// Le tick incrémental : le natif n'envoie les séries qu'à l'ouverture d'une surface ; ensuite
// chaque tick n'apporte que `now`, et la série glisse côté client — même sémantique que l'anneau
// natif (plafond 300, valeurs non numériques écartées, famille muette absente du snapshot).
section('mergeMetricsDelta — ticks incrémentaux (les trois surfaces)');
for (const [name, evalIn] of [['dashboard', dashboard], ['menubar', menubar], ['widget', widget]]) {
  const full = { families: [{ id: 'cpu', now: { total: 43, coreTypes: 'EEPP' }, series: { total: [40, 41, 43] } }],
                 processes: [], intervalSeconds: 1 };
  const fullJson = JSON.stringify(full);
  checkEqual(evalIn(`mergeMetricsDelta(null, ${fullJson})`), full, `${name} : payload complet adopté tel quel`);

  const delta = { delta: true, families: [{ id: 'cpu', now: { total: 50, coreTypes: 'EEPP' } }],
                  processes: [{ name: 'X' }], intervalSeconds: 1 };
  const merged = evalIn(`mergeMetricsDelta(${fullJson}, ${JSON.stringify(delta)})`);
  checkEqual(merged?.families?.[0]?.now?.total, 50, `${name} : now remplacé`);
  checkEqual(merged?.families?.[0]?.series?.total, [40, 41, 43, 50], `${name} : la série glisse`);
  check(merged?.families?.[0]?.series?.coreTypes === undefined, `${name} : valeur non numérique sans série`);
  checkEqual(merged?.processes, [{ name: 'X' }], `${name} : processus du delta adoptés`);
  check(evalIn(`mergeMetricsDelta(null, ${JSON.stringify(delta)})`) === null,
        `${name} : delta sans base ignoré (le natif renverra un complet)`);

  const long = { families: [{ id: 'cpu', now: { total: 1 }, series: { total: Array.from({ length: 300 }, (_, i) => i) } }] };
  const capped = evalIn(`mergeMetricsDelta(${JSON.stringify(long)}, ${JSON.stringify({ delta: true, families: [{ id: 'cpu', now: { total: 99 } }] })})`);
  checkEqual(capped?.families?.[0]?.series?.total?.length, 300, `${name} : série plafonnée à 300`);
  checkEqual(capped?.families?.[0]?.series?.total?.[299], 99, `${name} : la nouvelle valeur entre`);
  checkEqual(capped?.families?.[0]?.series?.total?.[0], 1, `${name} : le plus ancien point sort`);

  const appeared = evalIn(`mergeMetricsDelta(${fullJson}, ${JSON.stringify({ delta: true, families: [{ id: 'cpu', now: { total: 44 } }, { id: 'battery', now: { percent: 90 } }] })})`);
  checkEqual(appeared?.families?.length, 2, `${name} : famille apparue créée`);
  checkEqual(appeared?.families?.[1]?.series?.percent, [90], `${name} : sa série démarre au premier point`);
  const vanished = evalIn(`mergeMetricsDelta(${fullJson}, ${JSON.stringify({ delta: true, families: [] })})`);
  checkEqual(vanished?.families?.length, 0, `${name} : famille muette absente, comme le snapshot natif`);
}

// Bout en bout : les VRAIS handlers exposés au natif, enchaînant payload complet puis delta —
// exactement la séquence que le natif envoie (amorçage à l'ouverture, ticks incrémentaux ensuite).
// Le rendu tourne sur le DOM bouchonné ; ce qui est vérifié est l'état fusionné.
section('updateMetrics — enchaînement complet puis delta via les handlers réels');
{
  const full = JSON.stringify({ families: [{ id: 'cpu', now: { total: 43 }, series: { total: [40, 41, 43] } }],
                                processes: [], intervalSeconds: 1 });
  const tick = JSON.stringify({ delta: true, families: [{ id: 'cpu', now: { total: 50 } }],
                                processes: [], intervalSeconds: 1 });
  dashboard(`StatusApp.updateMetrics(${full})`); dashboard(`StatusApp.updateMetrics(${tick})`);
  checkEqual(dashboard('metricsData.families[0].series.total'), [40, 41, 43, 50], 'dashboard : le handler réel fusionne le delta');
  checkEqual(dashboard('metricsData.families[0].now.total'), 50, 'dashboard : now à jour');
  menubar(`StatusMenu.updateMetrics(${full})`); menubar(`StatusMenu.updateMetrics(${tick})`);
  checkEqual(menubar('lastMetrics.families[0].series.total'), [40, 41, 43, 50], 'popover : le handler réel fusionne le delta');
  widget(`StatusWidget.updateMetrics(${full})`); widget(`StatusWidget.updateMetrics(${tick})`);
  checkEqual(widget('metrics.families[0].series.total'), [40, 41, 43, 50], 'widget : le handler réel fusionne le delta');
}

// Les alertes quota rejoignent le bloc des alertes réglables : un seuil à choix pour « entamé »,
// un simple interrupteur pour la réinitialisation hebdo (pas de seuil à régler sur un événement).
section('alertRows — réglages des alertes, quotas compris');
const rows = dashboard(`alertRows({})`);
check(rows.includes('Quota entamé'), 'la rangée du seuil quota existe');
check(rows.includes('Réinitialisation hebdo'), 'la rangée du reset hebdo existe');
const quotaRow = rows.split('<div class="wc-row">').find(r => r.includes('Quota entamé'));
check(quotaRow && plain(quotaRow).includes('80 %'), 'seuil quota : choix de pourcentages');
const resetRow = rows.split('<div class="wc-row">').find(r => r.includes('Réinitialisation'));
check(resetRow && !resetRow.includes('wc-shapes'), 'reset hebdo : interrupteur seul, pas de seuil');

// Le sous-quota hebdo Fable est épinglable dans la barre des menus, comme les autres fenêtres.
section('settingsView — épinglage de la semaine Fable');
const settings = dashboard(`settingsView({prefs:{}},'menubar')`);
check(!settings.includes("claude:weekly-fable"), 'Fable absent sans fenêtre correspondante');
check(!settings.includes('Claude Fable'), 'aucun libellé de métrique indisponible');

// Fabrique de comptes au format poussé par l'app : une liste, un payload par compte.
const uuid = n => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const claudeAccount = (n, label, windows) => ({
  accountId: uuid(n === 'a' ? 1 : n === 'b' ? 2 : 3), provider: 'claude', label,
  windows, cookieConfigured: true, orgId: 'org', capturedAt: 0, error: '',
});
const openAIAccount = (n, label, windows) => ({
  accountId: uuid(n), provider: 'openai', label, windows, connected: true, error: '',
});

section('reset manuel — chaque jauge principale et état vérifié');
{
  const now=Math.floor(Date.now()/1000);
  const weekly={windowId:'seven_day',label:'7 jours',usedPercent:30,resetsAt:now+90000};
  const session={windowId:'five_hour',label:'5 h',usedPercent:40,resetsAt:now+9000};
  const scoped={windowId:'seven_day_scoped_fable',label:'Fable',usedPercent:60,resetsAt:now+90000};
  const claude={...claudeAccount('a','Perso',[]),manualReset:{status:'available',scope:'weekly',observedAt:now}};
  check(dashboard('manualResetLine')(weekly,claude).includes('disponible'),'offre Claude hebdo sous la semaine');
  checkEqual(dashboard('manualResetLine')(session,claude),'','offre Claude hebdo absente de la session');
  checkEqual(dashboard('manualResetLine')(scoped,claude),'','offre absente du quota de modèle');
  check(dashboard('manualResetLine')(session,{...claude,manualReset:{status:'available',scope:'session',observedAt:now}}).includes('disponible'),
    'offre Claude session sous le compteur 5 h');
  const openai={...openAIAccount(2,'Pro',[]),manualReset:{status:'available',count:2,observedAt:now}};
  const primary={...weekly,primaryLimit:true};
  check(dashboard('manualResetLine')(primary,openai).includes('2 disponibles'),'nombre OpenAI confirmé');
  checkEqual(dashboard('manualResetLine')({...primary,primaryLimit:false},openai),'','limite OpenAI secondaire exclue');
  const withExpiry=dashboard('manualResetLine')(primary,{...openai,manualReset:{status:'available',count:2,observedAt:now,credits:[{expiresAt:new Date().setHours(36,0,0,0)/1000},{title:'Offert',resetType:'codexRateLimits'}]}});
  check(withExpiry.includes('expire le')&&withExpiry.includes('demain')&&withExpiry.includes('class="soon"'),'expiration proche datée et signalée');
  check(withExpiry.includes('Offert · sans expiration'),'crédit sans expiration jamais daté');
  const claudeReset=dashboard('manualResetLine')(weekly,{...claude,manualReset:{status:'available',scope:'weekly',count:1,observedAt:now,credits:[{title:'Réinitialisation complète',expiresAt:now+18*86400}]}});
  check(claudeReset.includes('Réinitialisation complète · expire le')&&claudeReset.includes('dans 18 j'),'expiration Claude datée');
  check(!dashboard('manualResetLine')(weekly,{...claude,manualReset:{status:'available',scope:'weekly',count:1,observedAt:now,credits:[{}]}}).includes('sans expiration'),'crédit Claude sans mention : jamais « sans expiration »');
  check(dashboard('manualResetLine')(weekly,{...claude,manualReset:{status:'available',scope:'weekly',count:1,observedAt:now,credits:[{expiryText:'bientôt'}]}}).includes('expiration : bientôt'),'mention non datée reprise telle quelle');
  checkEqual(dashboard('manualResetLine')(primary,{...openai,manualReset:{status:'none',observedAt:now}}),'',
    'aucun reset : pas de ligne inutile');
  check(dashboard('manualResetLine')(primary,{...openai,manualReset:{status:'available',count:2,observedAt:now-1500}}).includes('2 disponibles'),
    'relevé de 25 min toujours affiché : la page Claude n’est relue qu’une fois par demi-heure');
  checkEqual(dashboard('manualResetLine')(primary,{...openai,manualReset:{status:'available',count:2,observedAt:now-7300}}),'',
    'relevé de plus de deux heures jamais présenté comme actuel');
  const far=new Date(new Date().getFullYear()+1,2,9,8,59).getTime()/1000;
  const fable=dashboard('fableResetBlock')({...claude,manualReset:{status:'none',observedAt:now-1500,fableCredits:[{title:'Réinitialisation Fable',expiresAt:far,usable:false}]}});
  check(fable.includes('Réinitialisations Fable')&&fable.includes('1 disponible'),'reset Fable listé même sans reset général');
  check(fable.includes(String(new Date().getFullYear()+1)),'expiration d’une autre année : année écrite');
  check(fable.includes('08:59'),'heure limite d’usage affichée');
  const dayOnly=dashboard('fableResetBlock')({...claude,manualReset:{status:'none',observedAt:now,fableCredits:[{expiresAt:new Date(new Date().getFullYear()+1,2,9,23,59,59).getTime()/1000}]}});
  check(!dayOnly.includes('23:59'),'date lue sans heure : aucune heure inventée');
  check(!fable.includes('Réinitialisation Fable ·'),'titre du crédit Fable non répété sous l’en-tête');
  check(fable.includes('pas utilisable pour l’instant'),'crédit Fable désactivé signalé');
  checkEqual(dashboard('fableResetBlock')({...claude,manualReset:{status:'none',observedAt:now-7300,fableCredits:[{expiresAt:far}]}}),'','reset Fable trop ancien masqué');
}

section('lecture de la page Utilisation de Claude — lignes de reset');
{
  const AsyncFunction=(async()=>{}).constructor;
  const probe=await new AsyncFunction('__resetProbeTest',readFileSync(join(root,'Resources','claude-reset-probe.js'),'utf8'))(true);
  const now=Date.UTC(2026,10,14,12,0,0);
  // Lignes réelles de claude.ai (novembre 2026).
  const fable=probe.parseCredit(['Réinitialisation Fable','Expiration : 9 mars 2027, 08:59 UTC+1',
    'Recharge votre quota Fable et vous rend l’utilisation de Fable décomptée de votre limite hebdomadaire.',
    'Il n’y a pour le moment aucune utilisation de Fable à réinitialiser.'],'',true,now);
  checkEqual([fable.title,fable.scope,fable.count,fable.usable],['Réinitialisation Fable','fable',1,false],'ligne Fable : titre, portée, bouton désactivé');
  checkEqual(fable.expiresAt,Date.UTC(2027,2,9,7,59)/1000,'expiration Fable : instant exact (08:59 UTC+1)');
  const weekly=probe.parseCredit(['Réinitialisation hebdomadaire','Expiration : 10 déc., 23:00 UTC+1'],'',false,now);
  checkEqual([weekly.title,weekly.scope,weekly.usable],['Réinitialisation hebdomadaire','weekly',true],'ligne hebdomadaire');
  checkEqual(weekly.expiresAt,Date.UTC(2026,11,10,22,0)/1000,'expiration sans année : prochaine occurrence, heure exacte');
  checkEqual(probe.parseExpiry('3 janv., 09:00 UTC+1',now),Date.UTC(2027,0,3,8,0)/1000,'date déjà passée cette année : année suivante');
  checkEqual(probe.parseExpiry('Dec 10, 11:00 PM GMT+1',now),Date.UTC(2026,11,10,22,0)/1000,'format anglais 12 h');
  checkEqual(probe.parseExpiry('Mar 9, 2027, 8:59 AM UTC-5:30',now),Date.UTC(2027,2,9,14,29)/1000,'décalage négatif avec minutes');
  checkEqual(probe.parseExpiry('22 oct. 2027',now),Math.floor(new Date(2027,9,22,23,59,59).getTime()/1000),'sans heure : fin de la journée locale');
  checkEqual(probe.parseExpiry('bientôt',now),null,'mention non datée : aucune date inventée');
  checkEqual(probe.parseCredit(['Réinitialisation Fable · 3','Expiration : 9 mars 2027'],'',false,now).count,3,'effectif « · 3 » lu');
  const flat=probe.parseCredit([],'Réinitialisation complète Expiration : 22 oct. Réinitialiser gratuitement',false,now);
  checkEqual([flat.title,flat.scope,flat.expiryText],['Réinitialisation complète','weekly','22 oct.'],'repli sur le texte à plat');
}

// Les sous-quotas « scoped » (7 j · Fable) ne pilotent aucun chiffre agrégé : ni le héros du
// tableau de bord, ni la jauge hebdo du popover. Ils gardent leur carte et leur épinglage dédié.
section('sous-quotas scoped — exclus des chiffres agrégés');
{
  const claudeWindows = [
    { windowId: 'seven_day', label: '7 jours', usedPercent: 37, resetsAt: 9999999999 },
    { windowId: 'seven_day_scoped_fable', label: '7 j · Fable', usedPercent: 54, resetsAt: 9999999999 },
  ];
  check(dashboard(`isScopedWeekly({windowId:'seven_day_scoped_fable'})`) === true, 'dashboard : scoped reconnu');
  check(dashboard(`isScopedWeekly({windowId:'seven_day'})`) === false, 'dashboard : la semaine générale ne l’est pas');
  const mw = menubar(`mainWeekly(${JSON.stringify(claudeWindows)})`);
  checkEqual(mw?.windowId, 'seven_day', 'popover : la jauge hebdo suit la semaine générale');
  checkEqual(menubar(`mainWeekly([{windowId:'codex-10080',durationMinutes:10080,usedPercent:1},{windowId:'codex_b-10080',durationMinutes:10080,usedPercent:84}])`)?.usedPercent,
             84, 'popover : OpenAI garde le max de ses limites générales');
  check(menubar(`mainWeekly([])`) == null, 'popover : aucune hebdo → rien');
}

// ── Multi-comptes ───────────────────────────────────────────────────────────
// Ce qui casse en silence ici, c'est un compte qui n'apparaît pas, ou deux comptes dont les
// courbes partagent une clé d'historique et s'écrasent l'une l'autre.
section('accountsOf / historyKey — la liste de comptes');
{
  const perso = claudeAccount('a', 'Perso', [{ windowId: 'seven_day', label: '7 jours', usedPercent: 40, resetsAt: 9999999999 }]);
  const pro = claudeAccount('b', 'Pro', [{ windowId: 'seven_day', label: '7 jours', usedPercent: 72, resetsAt: 9999999999 }]);
  const boulot = openAIAccount(3, 'Boulot', [{ windowId: 'codex-10080', label: 'Semaine', durationMinutes: 10080, usedPercent: 55, resetsAt: 9999999999 }]);
  const data = { accounts: [boulot, perso, pro], history: [], updatedAt: 0, accountLimit: 5 };
  const json = JSON.stringify(data);

  checkEqual(dashboard(`accountsOf(${json},'claude').map(a=>a.label)`), ['Perso', 'Pro'], 'les comptes sont filtrés par fournisseur');
  const k1 = dashboard(`historyKey(${JSON.stringify(perso)},{windowId:'seven_day'})`);
  const k2 = dashboard(`historyKey(${JSON.stringify(pro)},{windowId:'seven_day'})`);
  check(k1 !== k2, 'deux comptes ne partagent pas une clé d’historique');
  check(k1.includes(perso.accountId), 'la clé porte l’identifiant, pas le nom');

  section('overview — un bloc par compte, sans synthèse');
  const view = dashboard(`overview(${json})`);
  check((view.match(/class="hero"/g) || []).length === 1 && view.indexOf('class="hero"') < view.indexOf('account-block'), 'cadran et calendrier en tête, comme dans le popup');
  check((view.match(/class="lane[ "]/g) || []).length === JSON.parse(json).accounts.length, 'calendrier : une ligne par compte');
  check(!/<section class="provider-block/.test(view), 'plus de bloc par fournisseur : les comptes se lisent en lignes');
  check(view.includes('Perso') && view.includes('Boulot'), 'tous les comptes sont rendus');

  section('weeklySeriesFor — une série par compte');
  const series = dashboard(`weeklySeriesFor(${json})`);
  checkEqual(series.length, 3, 'trois séries pour trois comptes');
  check(new Set(series.map(s => s.key)).size === 3, 'trois clés distinctes');
  check(series.every(s => !String(s.color).includes('--chart-c')), 'aucune couleur ne pointe un jeton inexistant');

  section('numérotation des comptes — le numéro nomme, l’identité situe');
  {
    const nomme = { ...claudeAccount('a', 'Claude 1', []), orgName: 'Venio' };
    const chiffre = { ...openAIAccount(3, 'OpenAI 1', []), email: 'contact@venio.paris' };
    const view = JSON.stringify({ ...data, accounts: [chiffre, nomme] });
    const connections = dashboard(`connectionsView(${view})`);
    check(connections.includes('>OpenAI 1<'), 'le compte OpenAI porte son numéro');
    check(connections.includes('contact@venio.paris'), 'et l’e-mail reste visible en dessous');
    check(connections.includes('>Claude 1<'), 'le compte Claude porte son numéro');
    check(connections.includes('Venio'), 'et l’organisation reste visible');
    const overviewHTML = dashboard(`overview(${view})`);
    check(overviewHTML.includes('account-identity'), 'la vue Volumes situe aussi les comptes');
    checkEqual(dashboard(`accountIdentity(${JSON.stringify(nomme)})`), 'Venio', 'identité Claude = organisation');
    checkEqual(dashboard(`accountIdentity(${JSON.stringify(chiffre)})`), 'contact@venio.paris', 'identité OpenAI = e-mail');
    checkEqual(dashboard(`accountIdentity(${JSON.stringify({ ...nomme, orgName: '' })})`), '',
               'compte qui n’a pas encore répondu : rien plutôt qu’un intitulé inventé');
  }

  section('depuis Volumes, Connexions est atteignable');
  {
    // « voir Connexions » n'était qu'une phrase : rien ne menait à l'endroit où l'on ajoute un
    // compte, et l'ajout restait à découvrir dans la barre latérale.
    const view = dashboard(`overview(${json})`);
    check(view.includes("goToView('connections')"), 'la vue Volumes ouvre Connexions');
    const sansCompte = JSON.stringify({ ...data, accounts: [] });
    check(dashboard(`overview(${sansCompte})`).includes("goToView('connections')"),
          'y compris quand aucun compte n’existe');
  }

  section('weeklyChart — le graphe traverse la voie des séries');
  {
    // Le graphe n'est rendu que s'il y a deux points : sans ce test, weeklySeriesFor et la
    // résolution des couleurs ne seraient jamais exécutées ici, et une référence morte y
    // passerait inaperçue jusqu'à l'ouverture réelle de la fenêtre.
    const now = Date.now() / 1000;
    const key = dashboard(`historyKey(${JSON.stringify(pro)},{windowId:'seven_day'})`);
    const history = [{ t: now - 3600, p: { [key]: 60 } }, { t: now - 60, p: { [key]: 72 } }];
    const chart = dashboard(`weeklyChart(${JSON.stringify({ ...data, history })})`);
    check(chart.length > 0, 'le graphe est rendu');
    check(chart.includes('Pro'), 'la série porte le nom du compte');
    check(!chart.includes('${'), 'aucune interpolation non résolue');
  }

  section('connectionsView — ajout et plafond');
  const connections = dashboard(`connectionsView(${json})`);
  check(connections.includes("send('addAccount',{provider:'claude'})"), 'on peut ajouter un compte Claude');
  check(connections.includes('2 / 5'), 'le décompte par rapport au plafond est affiché');
  check(connections.includes("send('removeAccount',{accountId:'" + pro.accountId + "'})"), 'chaque compte est retirable individuellement');
  const full = JSON.stringify({ ...data, accounts: [perso, pro, claudeAccount('c', 'Tiers', []), { ...claudeAccount('c', 'Quatre', []), accountId: uuid(4) }, { ...claudeAccount('c', 'Cinq', []), accountId: uuid(5) }] });
  check(dashboard(`connectionsView(${full})`).includes('disabled'), 'au plafond, le bouton d’ajout est désactivé');

  section('aucune interpolation non résolue dans les vues du dashboard');
  ['overview', 'connectionsView'].forEach(view => {
    check(!dashboard(`${view}(${json})`).includes('${'), `${view} rend du HTML complet`);
  });
  check(!dashboard(`settingsView(${JSON.stringify({ ...data, prefs: {} })},'general')`).includes('${'),
        'settingsView rend du HTML complet');

  section('settingsView — épinglage par compte');
  const settings2 = dashboard(`settingsView(${JSON.stringify({ ...data, prefs: {} })},'menubar')`);
  check(settings2.includes(`acct:claude:${pro.accountId}:weekly`), 'chaque compte Claude est épinglable');
  check(!settings2.includes(`acct:openai:${boulot.accountId}`), 'un fournisseur à compte unique n’encombre pas la liste');

  section('basculement rapide depuis la barre des menus');
  {
    const pinPro = `acct:claude:${pro.accountId}:weekly`;
    checkEqual(menubar(`parseMetric('${pinPro}')`).accountId, pro.accountId, 'une métrique épinglée se relit');
    checkEqual(menubar(`parseMetric('claude:weekly')`).accountId, undefined, 'un agrégat ne porte pas de compte');
    checkEqual(menubar(`parseMetric('lowest')`).lowest, true, '« lowest » est reconnu');
    checkEqual(menubar(`parseMetric('system:cpu')`).system, true, 'les métriques système aussi');

    // Le compte choisi dans le popup se règle à part de celui que montre l'icône : le réglage est affiché.
    const barOf = (id, metric) => { menubar(`chosenAccount='${id}'`); return menubar(`accountsView(${JSON.stringify([perso, pro])},()=>'${metric}')`).split('bar-pick')[1]; };
    const on = html => (/aria-pressed="true"[^>]*data-id="([^"]*)"/.exec(html) || [])[1];
    checkEqual(on(barOf(pro.accountId, pinPro)), pro.accountId, 'le compte épinglé est signalé');
    checkEqual(on(barOf(perso.accountId, pinPro)), undefined, 'un autre compte ne prétend pas être affiché');
    checkEqual(on(barOf(perso.accountId, 'claude:weekly')), '', 'sans épinglage : automatique');
    check(barOf(pro.accountId, pinPro).includes('title="Le plus entamé"'), '« Auto » dit ce qu’il montre');
    menubar('chosenAccount=null');

    // Réglages : la fenêtre reste allumée quand un compte est épinglé, et le compte est sélectionné.
    const prefs = { providerMenuMetrics: { claude: pinPro, openai: 'openai:weekly' } };
    const pinned = dashboard(`settingsView(${JSON.stringify({ ...data, prefs })},'menubar')`);
    const claudeRow = pinned.slice(pinned.indexOf('Compte Claude'));
    check(/class="seg on" onclick="send\('setMenuBarMetric',\{value:'acct:claude:[^']+:weekly'\}\)">Semaine/.test(pinned),
          'la fenêtre Semaine reste allumée quand un compte est épinglé');
    check(claudeRow.includes(`value="${`acct:claude:${pro.accountId}:weekly`}" selected`), 'le compte épinglé est sélectionné dans la liste');
    check(!claudeRow.includes(`value="acct:claude:${perso.accountId}:weekly" selected`), 'et pas l’autre compte');
    check(!pinned.includes("value:'lowest'") && !pinned.includes("value:'system:"), 'plus de métrique « la plus élevée » ni système dans la jauge');
    check(!pinned.includes('${'), 'la section Barre des menus rend du HTML complet');

    // menuBarQuota : ce que montre l'icône, comme TMResolveMenuBarMetric.
    const quotaOf = (provider, prefsX) => dashboard(`menuBarQuota(${JSON.stringify({ ...data, prefs: prefsX })},'${provider}')`);
    check(Math.abs(quotaOf('claude', { providerMenuMetrics: { claude: pinPro } }).remaining - 0.28) < 1e-9, 'compte épinglé : son restant (72 % consommé)');
    check(Math.abs(quotaOf('claude', {}).remaining - 0.28) < 1e-9, 'sans épinglage : le compte le plus consommé');
    checkEqual(quotaOf('claude', { providerMenuMetrics: { claude: `acct:claude:${perso.accountId}:session` } }).remaining, null,
               'un compte sans fenêtre 5 h : donnée absente, pas le chiffre d’un autre');
    checkEqual(quotaOf('claude', { providerMenuMetrics: { claude: 'claude:session' } }).kind, 'session', 'la fenêtre 5 h se relit');
    checkEqual(quotaOf('openai', {}).accountId, '', 'OpenAI sans épinglage : agrégat');
    const icons = dashboard('ICON_DESIGNS.map(d=>d[0])');
    check(icons.length === 14, 'quatorze styles d’icône proposés');
    icons.forEach(id => { for (const rem of [null, 0, 0.5, 1]) {
      const svg = dashboard(`iconSvg('${id}',${rem},'#33A6FF',22)`);
      if (!svg.startsWith('<svg') || /NaN|undefined/.test(svg)) check(false, `${id} @${rem} : SVG valide`);
    } });
    check(true, 'chaque style se dessine à 0 %, 50 %, 100 % et sans donnée, sans NaN');
  }

  section('popover — tous les comptes, nommés');
  const block = menubar(`accountsView(${JSON.stringify([perso, pro])})`);
  check(block.includes('>Pro<') && block.includes('>Perso<'), 'chaque compte est nommé sur le calendrier');
  check(!menubar(`accountsView(${JSON.stringify([perso])})`).includes('bar-pick'), 'compte unique : pas de sélecteur');

  section('aucun compte — l’app le dit au lieu de rester muette');
  const empty = JSON.stringify({ accounts: [], history: [], updatedAt: 0, accountLimit: 5 });
  check(dashboard(`overview(${empty})`).includes('Ajouter un compte'), 'la vue Volumes invite à en ajouter un');
  check(dashboard(`connectionsView(${empty})`).includes('Aucun compte'), 'la vue Connexions le dit aussi');
  check(menubar('accountsView')([]).includes("send('addAccount',{provider:'openai'})"), 'le popover propose l’ajout');

  section('compte non connecté — le bouton nomme une action réelle');
  {
    // Un gabarit imbriqué peut émettre « ${action} » littéralement au lieu de l'interpoler : le
    // bouton reste visible, et n'appelle rien.
    const sansCookie = { ...claudeAccount('a', 'Perso', []), cookieConfigured: false, orgId: '' };
    const html = menubar(`accountsView(${JSON.stringify([sansCookie])})`);
    check(!html.includes('${'), 'aucune interpolation non résolue dans le HTML émis');
    check(html.includes(`data-id="${sansCookie.accountId}" onclick="send('connectClaudeWeb',{accountId:this.dataset.id})"`),
          'le bouton cible l’action et le compte');
    const openaiVierge = { ...openAIAccount(3, 'Boulot', []), connected: false };
    check(menubar(`accountsView(${JSON.stringify([openaiVierge])})`).includes(`data-id="${openaiVierge.accountId}" onclick="send('loginOpenAI',{accountId:this.dataset.id})"`),
          'côté OpenAI aussi');
  }
}

section('Claude Code : source, connexion et fraîcheur');
{
  const a={provider:'claude',accountId:'a',label:'Claude 1',claudeSource:'code',connected:true,email:'test@example.invalid',windows:[],capturedAt:0};
  check(dashboard('isConnected')('claude',a),'connecté sans cookie ni organisation web');
  const waiting=dashboard('claudePanel')(a);
  check(waiting.includes('Ouvrir Claude Code')&&waiting.includes('première réponse'),'première mesure explicitement attendue');
  check(!waiting.includes('Coller le cookie')&&!waiting.includes('en direct'),'pas de cookie ou de direct pour le bridge');
  check(dashboard('claudePanel')({...a,stale:true,capturedAt:100}).includes('Mesure ancienne'),'snapshot ancien visible');
  check(dashboard('claudePanel')({...a,connected:false}).includes('Utiliser Claude Code'),'connexion Claude Code toujours disponible');
  check(menubar(`accountsView(${JSON.stringify([a])})`).includes('connecté · en attente'),'compte bridge reconnu connecté en barre des menus');
}

section('Disponibilité : fraîcheur, fenêtres comparables et quotas non cumulés');
{
  const future=Date.now()/1000+7200;
  const account={accountId:uuid(8),provider:'claude',claudeSource:'code',connected:true,label:'Disponible',capturedAt:Date.now()/1000,windows:[
    {windowId:'five_hour',label:'5 h',usedPercent:5,resetsAt:future},
    {windowId:'seven_day',label:'7 jours',usedPercent:25,resetsAt:future}]};
  checkEqual(dashboard('availability')(account).remaining,75,'restant hebdo = 100 moins consommé');
  checkEqual(dashboard('availability')({...account,stale:true}),null,'mesure ancienne exclue');
  checkEqual(dashboard('availability')({...account,capturedAt:Date.now()/1000-1900}),null,'âge recalculé indépendamment du drapeau');
  checkEqual(dashboard('availability')({...account,connected:false}),null,'compte déconnecté exclu');
  checkEqual(dashboard('availability')({...account,windows:[]}),null,'absence de donnée distincte de 100 % restant');
  checkEqual(dashboard('availability')({...account,windows:account.windows.slice(1)}),null,'Claude sans mesure 5 h non recommandé');
  checkEqual(dashboard('availability')({...account,windows:account.windows.map(w=>({...w,resetsAt:1}))}),null,'fenêtres expirées exclues');
  check(!dashboard('availability')({...account,windows:account.windows.map(w=>({...w,usedPercent:w.windowId==='five_hour'?100:25}))}).available,'quota 5 h épuisé empêche la recommandation');
  const spark={...account,provider:'openai',windows:[{windowId:'base',durationMinutes:10080,label:'Semaine',usedPercent:2,resetsAt:future},{windowId:'spark',durationMinutes:10080,label:'Spark',usedPercent:99,resetsAt:future}]};
  checkEqual(dashboard('availability')(spark).remaining,98,'la synthèse standard ne mélange pas Spark avec le quota général');
  checkEqual(dashboard('sortedAccounts')([{...account,label:'Ancien',stale:true},account])[0].label,'Disponible','tri place les données exploitables en premier');
  const soon=Date.now()/1000+3600,late=Date.now()/1000+86400;
  const idle={...account,label:'Inactif',capturedAt:Date.now()/1000-7200,windows:[{windowId:'seven_day',label:'7 jours',usedPercent:10,resetsAt:soon}]};
  const busy={...account,label:'Actif',windows:[{windowId:'five_hour',label:'5 h',usedPercent:5,resetsAt:future},{windowId:'seven_day',label:'7 jours',usedPercent:25,resetsAt:late}]};
  checkEqual(dashboard('sortedAccounts')([busy,idle])[0].label,'Inactif','tri par renouvellement : compte inactif sans fenêtre 5 h classé selon sa date hebdo');
  // Le popover et le tableau de bord partagent quota-core.js : mêmes comptes, même ordre.
  const errored={...account,label:'Erreur',error:'boom',windows:[{windowId:'seven_day',label:'7 jours',usedPercent:1,resetsAt:soon-60}]};
  const none={...account,label:'Vide',windows:[]};
  const fleet=[none,errored,busy,idle,{...account,label:'Proche',windows:[{windowId:'five_hour',label:'5 h',usedPercent:5,resetsAt:future},{windowId:'seven_day',label:'7 jours',usedPercent:60,resetsAt:soon+60}]}];
  const popupOrder=[...menubar('accountsView')(fleet).matchAll(/<span class="k app" title="([^"]*)"/g)].map(m=>m[1]);
  checkEqual(popupOrder,dashboard('sortedAccounts')(fleet,'reset').map(a=>a.label),'popover et tableau de bord ordonnent les comptes à l’identique (renouvellement)');
}
section('Projection d’épuisement : « À sec vers … »');
{
  const now=Date.now()/1000,w=(exhaustAt,resetsAt)=>({windowId:'five_hour',label:'5 h',usedPercent:80,resetsAt,exhaustAt});
  const line=menubar('exhaustLine'),dash=dashboard('exhaustLine');
  const ok=line(w(now+3600,now+7200));
  check(/^<div class="exhaust">À sec vers .+<\/div>$/.test(ok),'popup : « À sec vers … » quand l’épuisement précède le renouvellement');
  check(/À sec vers \S+ \d+( h)?</.test(plain(ok)),  // l’ICU de certaines versions de Node omet le « h »
   'popup : jour abrégé et heure, sans minutes');
  check(dash(w(now+3600,now+7200)).includes('À sec vers '),'tableau de bord : même ligne');
  checkEqual(line(w(now+7300,now+7200)),'','épuisement après le renouvellement : rien');
  checkEqual(line(w(now-60,now+7200)),'','projection périmée : rien');
  checkEqual(line({windowId:'five_hour',usedPercent:80,resetsAt:now+7200}),'','pas de projection : rien');
  checkEqual(dash(w(NaN,now+7200)),'','valeur invalide : rien');
}
section('Popup : capot fermé démarrable directement');
{
  const strip=(lidMode)=>menubar('lidStrip')({lidMode});
  checkEqual(strip(undefined),'','sans donnée : rien');
  checkEqual(strip({available:false,authorized:false}),'','service indisponible : rien à proposer');
  const idle=strip({authorized:true,active:false});
  check(idle.includes("startLid()")&&idle.includes('Démarrer')&&idle.includes('>2 h<'),'autorisé et inactif : durées et bouton Démarrer');
  check(/seg on[^>]*aria-pressed="true"[^>]*setLidMinutes\(30\)/.test(idle),'durée par défaut 30 min sélectionnée');
  const run=strip({authorized:true,active:true,remainingSeconds:2520});
  check(run.includes('42 min restantes')&&run.includes("send('stopLidMode')")&&!run.includes('startLid()'),'actif : temps restant et arrêt, pas de démarrage');
  const check1=strip({authorized:true,active:false,unconfirmed:true});
  check(check1.includes('État à vérifier')&&check1.includes('Arrêter et restaurer'),'état à vérifier : restauration proposée');
  const auth=strip({authorized:false,active:false});
  check(auth.includes("send('authorizeLidMode')")&&!auth.includes('startLid()'),'non autorisé : autorisation, jamais de démarrage');
  check(strip({authorized:true,busy:true}).includes('disabled'),'occupé : bouton désactivé');
  menubar('window.sent=[]; window.webkit={messageHandlers:{native:{postMessage:m=>window.sent.push(m)}}}');
  menubar('setLidMinutes(60)');menubar('startLid()');
  checkEqual(menubar('window.sent[0]'),{action:'startLidMode',minutes:60},'démarrage envoyé au natif avec la durée choisie');
  menubar('setLidMinutes(7)');menubar('startLid()');
  checkEqual(menubar('window.sent[1]'),{action:'startLidMode',minutes:60},'durée hors liste ignorée : la précédente est conservée');
}
section('Réglages : espacement système des icônes');
{
  const render=prefs=>dashboard('settingsView')({prefs,accounts:[]},'menubar');
  const labels=html=>[...html.slice(html.indexOf('data-layout="system-spacing"')).matchAll(/<button class="seg [^"]*"[^>]*>([^<]+)<\/button>/g)].map(m=>m[1]).slice(0,3);
  const active=html=>[...html.slice(html.indexOf('data-layout="system-spacing"')).matchAll(/<button class="seg on"[^>]*>([^<]+)<\/button>/g)].map(m=>m[1]).slice(0,1);
  const def=render({});
  check(def.includes('Espacement des icônes (macOS)'),'section présente dans Affichage');
  check(def.includes('TOUTES les icônes'),'avertissement : réglage global, pas seulement Status');
  check(def.includes('déconnexion puis reconnexion')&&def.includes('rétablit le réglage d’origine'),'note : reconnexion nécessaire et retour au défaut');
  checkEqual(labels(def),['Normal','Serré','Très serré'],'trois préréglages');
  checkEqual(active(def),['Normal'],'sans donnée : Normal actif');
  checkEqual(active(render({systemMenuBarSpacing:'snug'})),['Serré'],'préréglage serré actif');
  checkEqual(active(render({systemMenuBarSpacing:'tight'})),['Très serré'],'préréglage très serré actif');
  const custom=render({systemMenuBarSpacing:'custom'});
  check(custom.includes('Valeur personnalisée détectée'),'valeur personnalisée signalée');
  check(!/data-layout="system-spacing"[\s\S]*?<button class="seg on"[^>]*>(Normal|Serré|Très serré)</.test(custom.slice(0,custom.indexOf('Valeur personnalisée détectée')+40)),'valeur personnalisée : aucun préréglage actif');
  for(const id of ['normal','snug','tight']) check(def.includes(`send('setSystemMenuBarSpacing',{preset:'${id}'})`),`bouton ${id} → setSystemMenuBarSpacing`);
  checkEqual(active(render({systemMenuBarSpacing:'<img>'})),['Normal'],'valeur inconnue : repli sur Normal');
}
section('Capot fermé : mode constant réservé aux MacBook Air');
{
  const strip=lidMode=>menubar('lidStrip')({lidMode});
  const pro=strip({authorized:true,active:false,fanlessMac:false});
  check(!pro.includes('∞')&&!pro.includes('setLidMinutes(0)'),'Pro : aucune option constante');
  const air=strip({authorized:true,active:false,fanlessMac:true});
  check(air.includes('∞')&&air.includes('setLidMinutes(0)')&&air.includes('tant que la batterie dépasse 30'),'Air : option ∞ avec son explication');
  check(plain(air).includes('>15 min<')&&air.includes('>2 h<'),'Air : les durées restent proposées');
  const running=strip({authorized:true,active:true,constant:true,fanlessMac:true,remainingSeconds:0});
  check(running.includes('Constant · jusqu’à 30 % de batterie')&&running.includes("send('stopLidMode')")&&!running.includes('0 min'),'Air : session constante affichée sans compte à rebours');
  menubar('window.sent=[]; window.webkit={messageHandlers:{native:{postMessage:m=>window.sent.push(m)}}}');
  menubar('lastData=null');menubar('setLidMinutes(0)');   // sans données : pas de rendu complet du popup
  menubar(`lastData={tools:{lidMode:{authorized:true,fanlessMac:true}}}`);
  menubar('startLid()');
  checkEqual(menubar('window.sent[0]'),{action:'startLidConstant'},'Air : ∞ puis Démarrer → startLidConstant');
  menubar(`lastData={tools:{lidMode:{authorized:true,fanlessMac:false}}}`);
  menubar('startLid()');
  checkEqual(menubar('window.sent.length'),1,'Pro : un choix constant resté en mémoire n’envoie rien');
  check(!strip({authorized:true,active:false,fanlessMac:false}).includes('∞'),'Pro : ∞ jamais affiché, même s’il était mémorisé');
  menubar('lastData=null');menubar('setLidMinutes(30)');
  const tool=menubar('tools')({lidMode:{active:true,constant:true},awake:{},keyboardLock:{}});
  check(tool.includes('capot · constant'),'bouton Outils : « capot · constant »');
  const set=(lidMode)=>dashboard('lidModeSettings')({tools:{lidMode}});
  check(!set({authorized:true,fanlessMac:false}).includes('MacBook Air détecté'),'Réglages Pro : pas de note Air');
  const airSet=set({authorized:true,fanlessMac:true});
  check(airSet.includes('MacBook Air détecté')&&airSet.includes('type="checkbox"')&&airSet.includes('Constant'),'Réglages Air : note et case Constant');
  check(set({authorized:true,fanlessMac:true,active:true,constant:true}).includes('Constant · jusqu’à 30 % de batterie'),'Réglages Air : session constante affichée');
  dashboard('window.sent=[]; window.webkit={messageHandlers:{native:{postMessage:m=>window.sent.push(m)}}}');
  dashboard(`appData={tools:{lidMode:{authorized:true,fanlessMac:true}}};lidConstant=true`);
  dashboard('startLidMode()');
  checkEqual(dashboard('window.sent[0]'),{action:'startLidConstant'},'Réglages Air : Constant coché → startLidConstant');
  dashboard('lidConstant=false');
}
section('Capot fermé : démarrage automatique pendant que Claude Code travaille');
{
  const set=lidMode=>dashboard('lidModeSettings')({tools:{lidMode}});
  const off=set({authorized:true,auto:{enabled:false,state:'off'}});
  check(off.includes('Démarrer automatiquement pendant que Claude Code travaille')&&!off.includes('type="checkbox" checked')&&!off.includes('En attente'),'Réglages : option présente, décochée par défaut, sans état');
  check(off.includes("send('setLidAuto',{enabled:this.checked})"),'Réglages : la case envoie setLidAuto');
  check(set({authorized:true,auto:{enabled:true,state:'idle'}}).includes('type="checkbox" checked')&&set({authorized:true,auto:{enabled:true,state:'idle'}}).includes('aucune session Claude Code ne travaille'),'Réglages : activée, état « en attente »');
  check(set({authorized:true,auto:{enabled:true,state:'cooldown',cooldownSeconds:420}}).includes('dans 7 min'),'Réglages : délai après un arrêt de sécurité');
  check(set({authorized:true,auto:{enabled:true,state:'manual'}}).includes('lancée à la main'),'Réglages : session manuelle respectée');
  const running=set({authorized:true,active:true,remainingSeconds:1500,auto:{enabled:true,state:'running',legacy:true}});
  check(running.includes('Automatique · 25 min restantes')&&running.includes('mettre à jour pour les prolongations'),'Réglages : session automatique signalée, ancien service expliqué');
  check(set({authorized:true,auto:{enabled:true,state:'stopping',stopInSeconds:130}}).includes('arrêt automatique dans 3 min'),'Réglages : compte à rebours après la fin du travail');
  check(set({authorized:true,auto:{enabled:true,state:'<img>'}}).includes('aucune session Claude Code ne travaille'),'Réglages : état inconnu → en attente');
  check(!set({available:false,authorized:false}).includes('setLidAuto'),'Réglages : pas d’option sans service installable');
  const strip=lidMode=>menubar('lidStrip')({lidMode});
  const runStrip=strip({authorized:true,active:true,remainingSeconds:1500,auto:{enabled:true,state:'running'}});
  check(runStrip.includes('capot fermé · auto')&&runStrip.includes('Automatique · 25 min restantes')&&runStrip.includes("send('stopLidMode')"),'popup : session automatique signalée et arrêtable');
  check(strip({authorized:true,auto:{enabled:true,state:'idle'}}).includes('title="'),'popup : état dans l’infobulle');
  const manual=strip({authorized:true,active:true,remainingSeconds:600,auto:{enabled:true,state:'manual'}});
  check(!manual.includes('Automatique ·')&&manual.includes('10 min restantes'),'popup : session manuelle non étiquetée automatique');
  check(!strip({authorized:true,auto:{enabled:false,state:'off'}}).includes('auto'),'popup : option désactivée, rien d’affiché');
  const tool=menubar('tools')({lidMode:{active:true,remainingSeconds:1500,auto:{state:'running'}},awake:{},keyboardLock:{}});
  check(tool.includes('capot · auto · 25 min'),'bouton Outils : « capot · auto »');
}
section('Réglages : mises à jour automatiques');
{
  const off=plain(dashboard('updateSettings')({updates:{available:false,version:'0.9.0'}}));
  check(off.includes('Version 0.9.0')&&off.includes('Indisponible')&&!off.includes('Mises à jour automatiques'),'build sans Sparkle : version seule, aucun bouton inutile');
  const on=dashboard('updateSettings')({updates:{available:true,automatic:true,version:'0.9.0'}});
  check(on.includes("send('checkForUpdates')")&&on.includes("send('toggleAutoUpdates')"),'build avec Sparkle : recherche et interrupteur');
  check(/class="switch on" role="switch" aria-checked="true"[^>]*toggleAutoUpdates/.test(on),'interrupteur affiché actif quand les mises à jour sont automatiques');
}
section('Réglages › Affichage — taille et espacement des icônes');
{
  const rowOf=(html,field)=>html.split('<div class="sub-row layout-row"').find(r=>r.startsWith(` data-layout="${field}"`))?.split('</section>')[0]||'';
  const activeLabels=(html,field)=>[...rowOf(html,field).matchAll(/<button class="seg on"[^>]*>([^<]+)<\/button>/g)].map(m=>m[1]);
  const allLabels=(html,field)=>[...rowOf(html,field).matchAll(/<button class="seg [^"]*"[^>]*>([^<]+)<\/button>/g)].map(m=>m[1]);
  const render=prefs=>dashboard('settingsView')({prefs,accounts:[]},'menubar');
  const def=render({});
  check(def.includes('Taille et espacement des icônes'),'section présente dans Affichage');
  check(def.includes('Ne change que les icônes de Status ; l’espacement général des icônes de la barre des menus est un réglage de macOS.'),'description : l’espacement général est un réglage macOS');
  checkEqual(allLabels(def,'scale'),['Petite','Normale','Grande','Très grande'],'taille : quatre libellés');
  checkEqual(allLabels(def,'spacing'),['Hyper serré','Très serré','Serré','Normal','Aéré','Large','Très large'],'espacement : sept libellés, du plus serré au plus large');
  checkEqual(activeLabels(def,'scale'),['Normale'],'sans préférence : taille Normale active');
  checkEqual(activeLabels(def,'spacing'),['Normal'],'sans préférence : espacement Normal actif');
  const set=render({menuBarIconScale:1.25,menuBarIconSpacing:8});
  checkEqual(activeLabels(set,'scale'),['Très grande'],'segment actif : taille 1,25');
  checkEqual(activeLabels(set,'spacing'),['Large'],'segment actif : espacement 8');
  checkEqual(activeLabels(render({menuBarIconScale:0.85,menuBarIconSpacing:14}),'scale'),['Petite'],'segment actif : taille 0,85');
  checkEqual(activeLabels(render({menuBarIconScale:1.15,menuBarIconSpacing:4}),'spacing'),['Aéré'],'segment actif : espacement 4');
  checkEqual(activeLabels(render({menuBarIconSpacing:-8}),'spacing'),['Serré'],'segment actif : espacement −8');
  checkEqual(activeLabels(render({menuBarIconSpacing:-12}),'spacing'),['Très serré'],'segment actif : espacement −12');
  checkEqual(activeLabels(render({menuBarIconSpacing:-15}),'spacing'),['Hyper serré'],'segment actif : espacement −15');
  checkEqual(activeLabels(render({menuBarIconScale:'x',menuBarIconSpacing:null}),'scale'),['Normale'],'préférence illisible : repli sur Normale');
  for(const v of [0.85,1,1.15,1.25]) check(def.includes(`send('setMenuBarIconLayout',{scale:${v}})`),`bouton de taille ${v} → setMenuBarIconLayout`);
  for(const v of [-15,-12,-8,0,4,8,14]) check(def.includes(`send('setMenuBarIconLayout',{spacing:${v}})`),`bouton d’espacement ${v} → setMenuBarIconLayout`);
  const source=readFileSync(join(root,'Resources','dashboard.html'),'utf8');
  check(!/#[0-9a-fA-F]{3,8}\b/.test(readFileSync(join(root,'Resources','dashboard.css'),'utf8').replace(/^\.wc-swatch\.custom\{.*$/m,'')),'dashboard.css : aucun hexadécimal en dur hors du nuancier');
  const en=sandboxFor('dashboard.html','en')('settingsView')({prefs:{menuBarIconScale:1.15},accounts:[]},'menubar');
  check(en.includes('Icon size and spacing')&&/<button class="seg on"[^>]*>Large<\/button>/.test(en),'anglais : section et segment actif');
}
section('Réglages regroupés, connexions compactes et données conditionnelles');
{
  const fable={...claudeAccount('a','Perso',[]),windows:[{windowId:'seven_day_scoped_fable',label:'Fable',usedPercent:10,resetsAt:9999999999}]};
  const data={prefs:{notificationsAuthorized:false},accounts:[fable,claudeAccount('b','Pro',[])]};
  const page=(id,extra={})=>{const d={...data,...extra,prefs:{...data.prefs,...extra.prefs,iconFamilies:[{id:'glyph',src:'data:image/png;base64,AAAA'}],barPalettes:[{id:'mono',colors:[]},{id:'theme',colors:['#112233','#445566','#778899']}],updates:{available:true,version:'1'}}};dashboard(`appData=${JSON.stringify(d)}`);const html=dashboard(`${id==='overview'?'overview':id==='displays'?'displaysView':id==='tools'?'toolsView':id==='monitor'?'(d=>monitorView())':`(d=>settingsView(d,'${id}'))`}(appData)`);dashboard('appData=null');return html;};
  check(!page('menubar').includes('Claude Fable'),'jauge Fable retirée');
  check(!dashboard('accountBlock')(fable,[]).includes('Fable'),'aucun compteur Fable');
  // Chaque commande vit sur une seule page, celle de ce qu'elle règle.
  const HOME={setTheme:'general',setLanguage:'general',setQuotaStyle:'general',toggleLaunchAtLogin:'general',checkForUpdates:'general',toggleAutoUpdates:'general',
    addAccount:'accounts',addApiAccount:'accounts',setQuotaRefreshInterval:'accounts',setApiRefreshInterval:'accounts',
    setMenuBarWidget:'menubar',setMenuBarIconLayout:'menubar',setSystemMenuBarSpacing:'menubar',setWidgetPopupMode:'menubar',setProviderMenuIconStyle:'menubar',applyIconFamily:'menubar',setBarPalette:'menubar',setPopupPalette:'menubar',setBarAlertColors:'menubar',setBarTone:'menubar',setMenuBarFont:'menubar',setQuotaDetail:'menubar',toggleHoverPopover:'menubar',toggleGlobalShortcut:'menubar',
    setAlert:'alerts',toggleBrightnessKeys:'displays',toggleExtraDimming:'displays',toggleMonitorInBackground:'monitor',setMetricsInterval:'monitor',
    toggleAwake:'tools',setLidAuto:'tools',cleanRam:'tools',toggleKeyboardLock:'tools',exportHistoryCSV:'overview'};
  const now=Date.now()/1000,key=dashboard(`historyKey(${JSON.stringify({provider:'claude',accountId:'x'})},{windowId:'seven_day'})`);
  const rich={accounts:[{...claudeAccount('x','Un',[{windowId:'seven_day',label:'7 jours',durationMinutes:10080,usedPercent:10,resetsAt:now+90000}]),accountId:'x'}],history:[1,2,3].map(n=>({t:now-n*3600,p:{[key]:n}})).reverse()};
  const pages=Object.fromEntries(['overview','monitor','displays','tools','general','accounts','menubar','alerts'].map(id=>[id,page(id,rich)]));
  for(const [action,home] of Object.entries(HOME))
    checkEqual(Object.keys(pages).filter(id=>pages[id].includes(`'${action}'`)),[home],`${action} : une seule place, ${home}`);
  check(['startFanBoost','stopFanBoost','authorizeLidMode'].every(a=>!pages.monitor.includes(a)),'Moniteur mesure, Outils commande');
  const navHTML=readFileSync(join(root,'Resources','dashboard.html'),'utf8'),views=[...navHTML.matchAll(/<button[^>]*data-view="(\w+)"/g)].map(m=>m[1]);
  checkEqual(views,['overview','monitor','displays','tools','general','accounts','menubar','alerts'],'menu : huit pages à plat, dans l’ordre des groupes');
  check(views.every(v=>navHTML.includes(`<section class="view${v==='overview'?' active':''}" id="${v}">`)),'menu : chaque entrée a sa page');
  dashboard("goToView('connections')");checkEqual(dashboard('currentView'),'accounts','ancien lien « Connexions » : Comptes');
  dashboard("goToView('settings')");checkEqual(dashboard('currentView'),'general','ancien lien « Réglages » : Général');
  dashboard("goToView('inconnue')");checkEqual(dashboard('currentView'),'general','page inconnue ignorée');
  dashboard("goToView('overview')");
  check(dashboard('notificationsNotice')(data).includes("send('openNotificationSettings')"),'lien explicite vers les notifications');
  checkEqual(dashboard('notificationsNotice')({prefs:{notificationsAuthorized:true}}),'','pas de fausse alerte quand les notifications fonctionnent');
  const conn=dashboard('claudePanel')({...fable,claudeSource:'code',connected:true});
  check(conn.includes('account-menu')&&conn.includes('Ouvrir Claude Code'),'action principale et menu secondaire');
  check(!conn.includes('quota-track')&&!conn.includes('quota-grid'),'pas de doublon des jauges dans Connexions');
  const disk=dashboard('storageSummary')({freeBytes:25*1024**3,totalBytes:512*1024**3});
  check(disk.includes('25 Go libres')&&disk.includes('512 Go'),'capacité et espace libre affichés');
  check(disk.includes("send('openStorageSettings')"),'accès au stockage');
}
section('Coût partiel pour les deux fournisseurs');
{
  dashboard(`appData={costs:{claude:{periods:{d8:{total:42,unpricedTokens:2000000,breakdown:[]}}},codex:{periods:{d8:{total:5,unpricedTokens:1000000,breakdown:[]}}}}}`);
  for(const id of ['claude','openai']){
    const html=dashboard('providerCostTotal')(id);
    check(html.includes('estimation partielle')&&html.includes('sans tarif'),'volumes exclus signalés pour '+id);
    check(html.includes('class="total"')&&!html.includes('button'),'un groupe de lignes par fournisseur, sans commande répétée pour '+id);
  }
  const costs=dashboard('costSection')();
  checkEqual([(costs.match(/<table/g)||[]).length,(costs.match(/exportCostsCSV/g)||[]).length,(costs.match(/pas une facture/g)||[]).length],[1,1,1],'coûts : un seul tableau, un seul export, une seule mise en garde');
  check(/OpenAI[\s\S]*Claude/.test(costs),'coûts : les deux fournisseurs');
}
section('Popup : jauges, sous-quotas, sélecteurs et état inconnu');
{
  const windows=[{windowId:'weekly',durationMinutes:10080,label:'Semaine',usedPercent:25,resetsAt:9999999999},{windowId:'spark',durationMinutes:10080,label:'Spark',usedPercent:15,resetsAt:9999999999}];
  const one=openAIAccount(1,'Boulot',windows),two=openAIAccount(2,'Personnel',windows);
  const metric=v=>()=>v,html=menubar('accountsView')([one,two],metric('openai:weekly'));
  check(html.includes('role="meter"')&&plain(html).includes('75 % restant'),'jauge principale et restant');
  check(!html.includes('Spark')&&!html.includes('85 % restant'),'jauge Spark masquée dans le popup');
  checkEqual(dashboard('windowsFor')('openai',one).length,1,'listing OpenAI : seule la jauge générale reste');
  checkEqual(dashboard('weeklySeriesFor')({accounts:[one]}).length,1,'historique visuel : Spark exclu');
  check(html.includes('Boulot')&&html.includes('Personnel'),'tous les comptes sur le calendrier');
  check(html.includes('Renouvellement'),'réinitialisation près des jauges');
  checkEqual(menubar('quotaRing')(null),'','aucune jauge inventée sans valeur');
  check(menubar('quotaRing')({usedPercent:95,label:'Semaine'},'var(--blue)',15,2.5).includes('var(--crit)'),'quota critique en couleur d’alerte');
  check(!menubar('accountsView')([{...one,windows:windows.map(w=>({...w,resetsAt:1}))}]).includes('role="meter"'),'fenêtres expirées masquées dans le popup');
  menubar(`lastData=${JSON.stringify({accounts:[one,two],updatedAt:0})}`);
  menubar('window.sent=[]; window.webkit={messageHandlers:{native:{postMessage:m=>window.sent.push(m)}}}');
  menubar(`selectPopupAccount('openai','${two.accountId}')`);
  checkEqual(menubar('window.sent[0]'),{action:'setMenuBarMetric',value:`acct:openai:${two.accountId}:weekly`},'sélecteur popup transmet le compte à la jauge native');
  menubar(`selectPopupAccount('openai','unknown')`);
  checkEqual(menubar('window.sent.length'),1,'sélection inconnue ignorée');
  menubar(`selectPopupAccount('claude','${two.accountId}')`);
  checkEqual(menubar('window.sent.length'),1,'sélection appartenant à un autre fournisseur ignorée');
  const bar=(value)=>{menubar(`chosenAccount='${two.accountId}'`);return menubar('accountsView')([one,two],metric(value)).split('bar-pick')[1]||''};
  check(new RegExp(`aria-pressed="true"[^>]*data-id="${two.accountId}"`).test(bar(`acct:openai:${two.accountId}:weekly`)),'compte épinglé dans la barre : reflété au prochain rendu');
  check(/aria-pressed="true"[^>]*data-id=""/.test(bar('openai:weekly')),'réglage automatique reflété');
  checkEqual(menubar('accountsView')([one],metric('openai:weekly')).includes('bar-pick'),false,'un seul compte du fournisseur : aucun choix à proposer');
  menubar('chosenAccount=null');
  // Liste compacte de tous les comptes
  const tue=new Date(2099,0,1);while(tue.getDay()!==2)tue.setDate(tue.getDate()+1);
  const at=offset=>new Date(tue.getFullYear(),tue.getMonth(),tue.getDate()+offset,12).getTime()/1000;
  const dated=(n,label,used,offset)=>openAIAccount(n,label,[{windowId:'weekly',durationMinutes:10080,label:'Semaine',usedPercent:used,resetsAt:at(offset)}]);
  const list=plain(menubar('accountsView')([dated(1,'Jeudi',13,2),dated(2,'Vendredi',9,3),dated(3,'Mardi',67,0)]));
  check(/Mardi.*33 %.*Jeudi.*87 %.*Vendredi.*91 %/.test(list),'liste compacte : % restants, par prochain renouvellement');
  const two2=menubar('accountsView')([dated(1,'Jeudi',13,2),dated(2,'Vendredi',9,3)]);
  checkEqual((two2.split('class="lane')[0].match(/role="meter"/g)||[]).length,1,'cadran : une jauge, celle du compte choisi');
  checkEqual((two2.match(/class="tube"[^>]*role="meter"/g)||[]).length,2,'calendrier : une jauge par compte');
  check(/aria-valuenow="87"/.test(two2),'calendrier : la jauge représente le restant');
  const toolIds=(tl,data)=>menubar('toolList')(tl,data).map(x=>x.id);
  checkEqual(toolIds({lidMode:{authorized:true}},{prefs:{}}),['awake','lid','fan','care','system'],'outils : un bouton par outil disponible');
  checkEqual(toolIds({lidMode:{available:false,fanlessMac:true}},{prefs:{menuBarWidgets:['cpu']},displays:[{available:true}]}),['awake','displays','care'],'outils : ni capot ni ventilateurs sans matériel ; jauges retirées quand une icône système existe');
  menubar('for(const k in timers)delete timers[k]');
  menubar('timers.lid={total:1800,live:false}');
  const ringOf=sec=>menubar('toolList')({lidMode:{authorized:true,active:true,remainingSeconds:sec}},{prefs:{}}).find(x=>x.id==='lid');
  checkEqual([Math.round(ringOf(1440).share),ringOf(1440).label],[80,'24 min'],'minuterie : l’anneau est la part de temps restante');
  menubar('toolList')({lidMode:{authorized:true,active:false}},{prefs:{}});
  checkEqual(Math.round(ringOf(600).share),100,'minuterie lancée ailleurs : repart de la plus longue durée observée');
  const care=menubar('carePanel')({ramClean:{status:'done',freedBytes:1932735283},keyboardLock:{state:'locked'}});
  check(plain(care).includes('1,8 Go libérés')&&care.includes('Déverrouiller')&&care.includes("send('cleanRam')")&&care.includes("send('toggleKeyboardLock')"),'entretien : résultat, mémoire et clavier');
  const awake=menubar('awakePanel')({awake:{active:true},sleep:{groups:[{name:'Claude'}]}});
  check(awake.includes('aria-checked="true"')&&awake.includes("send('toggleAwake')")&&awake.includes('Veille retenue par Claude'),'éveillé : interrupteur et apps qui retiennent la veille');
  check(plain(menubar('accountsView')([{...one,connected:false},two])).includes('—'),'compte sans mesure : tiret');
}

const webClaude = {provider:'claude',accountId:'web-test',label:'Web',claudeSource:'web',connected:true,cookieConfigured:false,orgId:'org',capturedAt:Math.floor(Date.now()/1000),windows:[]};
check(dashboard('isConnected')('claude',webClaude),'session web connectée sans cookie collé');
check(!dashboard('isConnected')('claude',{...webClaude,connected:false}),'session web déconnectée signalée');
const webPanel=dashboard('claudePanel')(webClaude);
check(webPanel.includes('suivi automatique')&&webPanel.includes('connectClaudeWeb'),'action de connexion web et mode automatique');
check(!webPanel.includes('Recoller le cookie'),'aucun collage de cookie pour une session web');

check(!dashboard('accountBlock')(claudeAccount('a','Perso',[{windowId:'seven_day',label:'7 jours',usedPercent:30,resetsAt:9999999999}]),[]).match(/Prévision|réinitialisation hebdo|épuisé/),
  'ni prévision ni historique de reset dans les compteurs');
const lidSettings=dashboard('lidModeSettings');
check(lidSettings({tools:{lidMode:{authorized:false,available:true}}}).includes('Autoriser le service macOS'),'autorisation distincte du démarrage');
check(!lidSettings({tools:{lidMode:{authorized:false}}}).includes('onclick="startLidMode()"'),'aucun démarrage sans service autorisé');
check(lidSettings({tools:{lidMode:{authorized:true}}}).includes('Durée en minutes'),'durée personnalisée visible');
check(!lidSettings({tools:{lidMode:{authorized:true}}}).includes('40 °C'),'seuil numérique supprimé');
check(lidSettings({tools:{lidMode:{active:true,remainingSeconds:600}}}).includes('Arrêter maintenant'),'session active stoppable');
check(lidSettings({tools:{lidMode:{unconfirmed:true,active:true}}}).includes('État à vérifier'),'perte de connexion ne prétend pas active');
check(lidSettings({tools:{lidMode:{restorationPending:true}}}).includes('Arrêter et restaurer'),'restauration en attente visible');
check(dashboard('toolsView')({prefs:{},accounts:[],tools:{lidMode:{}}}).includes('Continuer capot fermé'),'capot fermé disponible dans Outils');
check(!dashboard('toolsView')({prefs:{},accounts:[],tools:{lidMode:{fanlessMac:true}}}).includes('Ventilateurs'),'MacBook Air : pas de ventilateurs dans Outils');
check(menubar('tools')({lidMode:{active:true,remainingSeconds:61}}).includes('capot · 2 min'),'popup affiche durée restante');
check(!lidSettings({tools:{lidMode:{authorized:true}}}).includes('disabled'),'pas de dépendance à une sonde pour démarrer');



section('Facturation par compte');
{
  const line=dashboard('billingLine'),now=Date.now()/1000;
  checkEqual(line({}),'','inconnue : rien d’affiché');
  checkEqual(line({billing:{status:'unknown'}}),'','statut inconnu : rien');
  const exact=line({billing:{status:'known',nextAt:now+10*86400,estimated:false,plan:'pro'}});
  check(exact.includes('Facturation le')&&exact.includes('dans 10 j')&&exact.includes('Pro'),'date exacte, délai et offre');
  check(line({billing:{status:'known',nextAt:now+86400*2,estimated:true}}).includes('vers le'),'date reportée signalée');
  check(line({billing:{status:'known',nextAt:now+86400*2,estimated:false}}).includes('soon'),'échéance proche mise en avant');
  check(dashboard('accountBlock')({...claudeAccount('a','Perso',[]),billing:{status:'known',nextAt:now+5*86400}},[]).includes('Facturation le'),'visible dans le bloc du compte');
}
section('Crédits supplémentaires par compte');
{
  const render=dashboard('extraCreditsCard');
  checkEqual(render({}),'','solde inconnu : pas de carte, jamais un faux zéro');
  check(render({extraCredits:{status:'known',unit:'credits',balance:125.5}}).includes('125,5 crédits restants'),'solde OpenAI dans son unité');
  check(render({extraCredits:{status:'known',unit:'credits',unlimited:true}}).includes('illimités'),'crédits illimités explicites');
  const claude=render({extraCredits:{status:'known',unit:'money',currency:'USD',balance:12.5,used:3.68,monthlyLimit:50}});
  check(claude.includes('12,50')&&claude.includes('3,68')&&claude.includes('50,00'),'solde dépense et plafond Claude distincts');
  check(render({extraCredits:{status:'known',unit:'money',used:3.68}}).includes('Solde prépayé indisponible'),'dépense seule ne devient pas un solde');
}
section('Ventilateurs : autorisation, vérification et retour automatique');
{
  const settings=dashboard('fanBoostSettings'),popup=menubar('fanControls');
  check(settings({tools:{lidMode:{authorized:true}}}).includes('Mettre le service à jour'),'ancien service ne propose pas un boost inutilisable');
  check(!popup({lidMode:{authorized:true,fanBoost:{version:1}}}).includes('startFanBoost()'),'protocole v1 (sans Ftst) refusé');
  const lid={authorized:true,fanBoost:{version:2,active:false,fans:[{rpm:2345,mode:0}]}};
  check(settings({tools:{lidMode:lid}}).includes('Boost temporaire'),'boost disponible avec service compatible');
  check(popup({lidMode:lid}).replace(/[\u202f\u00a0]/g,' ').includes('2 345 tr/min'),'vitesse réelle dans le popup');
  check(popup({lidMode:lid}).includes("setFanChoice('percent',60)")&&popup({lidMode:lid}).includes("setFanChoice('minutes',30)"),'paliers et durées en un geste');
  lid.fanBoost={...lid.fanBoost,active:true,verified:false,percent:80,remainingSeconds:61};
  check(plain(popup({lidMode:lid})).includes('Montée 80 % · 2 min'),'montée en vitesse ne prétend pas boost confirmé');
  lid.fanBoost.verified=true;
  check(plain(popup({lidMode:lid})).includes('Boost 80 % · 2 min')&&popup({lidMode:lid}).includes('Auto Apple'),'boost confirmé avec arrêt immédiat');
  const stuck={authorized:true,fanBoost:{version:2,active:false,manualOutsideBoost:true,fans:[{rpm:4900,mode:1}]}};
  check(popup({lidMode:stuck}).includes("send('stopFanBoost')")&&popup({lidMode:stuck}).includes('Ventilateur en manuel'),'ventilateur resté en manuel réparable depuis le popup');
  check(settings({tools:{lidMode:stuck}}).includes('(manuel)'),'mode manuel signalé dans les réglages');
  lid.unconfirmed=true;
  check(popup({lidMode:lid}).includes('État à vérifier')&&!popup({lidMode:lid}).includes('Boost 80 %'),'rupture du service visible');
}
section('widget.html — pilotage des ventilateurs (Auto / Courbe / Manuel)');
{
  const wf = sandboxFor('widget.html');
  wf('window.__sent = []; window.webkit = {messageHandlers:{native:{postMessage:m=>window.__sent.push(m)}}}');
  const presets = { silent: [[60, 50], [70, 60], [80, 75], [90, 100]], balanced: [[55, 50], [65, 60], [75, 80], [85, 100]], performance: [[50, 60], [60, 75], [70, 90], [80, 100]] };
  const okService = { authorized: true, busy: false, fanBoost: { version: 2, active: false, fans: [{ rpm: 2345, mode: 0, maxRPM: 6000 }], message: 'Auto Apple' } };
  const fan = (over = {}) => ({ mode: 'auto', preset: 'balanced', target: 0, reason: 'auto', notice: null, tempC: 70, presetIds: ['silent', 'balanced', 'performance'],
    presets, values: { silent: 60, balanced: 70, performance: 100 }, floor: 50, criticalC: 95, service: okService, ...over });
  const snap = (f, lv = 1) => ({ families: [{ id: 'sensors', now: { tempC: 70, thermalState: 0, fan0: 2345 }, series: { tempC: [60, 65, 70] } }],
    prefs: { theme: 'neon', detail: { temperature: lv }, fanMode: f.mode, fanCurvePreset: f.preset }, fan: f });
  const show = (f, lv) => { wf(`metrics=${JSON.stringify(snap(f, lv))};widgetId='temperature'`); return plain(wf('renderTemperature()')); };
  const seg = html => (html.match(/class="p-seg w-fm"[\s\S]*?<\/div>/) || [''])[0];

  let html = show(fan());
  check(noJunk(html), 'Auto : aucun NaN/undefined/null');
  check(/>Auto</.test(seg(html)) && />Courbe</.test(seg(html)) && />Manuel</.test(seg(html)), 'trois segments Auto / Courbe / Manuel');
  check(html.includes('macOS gère les ventilateurs') && html.includes('Actif'), 'Auto : macOS gère les ventilateurs, état actif');
  check(!/disabled/.test(seg(html)), 'service prêt : Courbe et Manuel disponibles');
  check(/class="on cur"[^>]*>Auto</.test(seg(html)), 'segment du mode en vigueur teinté et marqué');

  // Vue Courbe (aperçu, mode encore Auto) : préréglages, SVG, activation.
  wf("fanUi('view','curve')");
  html = plain(wf('renderTemperature()'));
  check(html.includes('Silencieux') && html.includes('Équilibré') && html.includes('Performance'), 'Courbe : trois préréglages');
  check(/<svg class="w-fc"/.test(html) && /class="m" cx="[\d.]+" cy="[\d.]+"/.test(html), 'Courbe : aperçu SVG avec marqueur de température');
  check(html.includes('À 70 °C') && html.includes('70 %') && html.includes('Activer la courbe'), 'Courbe : valeur à la température actuelle, bouton d’activation');
  check(noJunk(html), 'Courbe (aperçu) : aucun NaN/undefined/null');
  wf("fanUi('preset','silent')");
  check(plain(wf('renderTemperature()')).includes('60 %') && wf('window.__sent.length') === 0, 'aperçu d’un autre préréglage sans rien envoyer');
  wf("fanUi('curve')");
  checkEqual(wf('window.__sent.at(-1)'), { action: 'setFanMode', mode: 'curve', preset: 'silent' }, 'Activer : setFanMode courbe avec le préréglage choisi');
  wf("fanUi('curve')");
  checkEqual(wf('window.__sent.length'), 1, 'appui + clic : une seule commande');

  // Courbe active : état, palier appliqué, retour en auto.
  const active = { ...okService, fanBoost: { ...okService.fanBoost, active: true, verified: true, percent: 70, remainingSeconds: 95, message: 'Boost actif · vitesse vérifiée.' } };
  html = show(fan({ mode: 'curve', target: 70, reason: 'curve', service: active }));
  check(html.includes('Équilibré · 70 %') && html.includes('Revenir en auto'), 'Courbe active : préréglage, palier, retour en auto');
  check(/class="on cur"[^>]*>Courbe</.test(seg(html)), 'Courbe active : segment Courbe en vigueur');
  check(!/class="w-fc"[\s\S]*?NaN/.test(html), 'Courbe active : SVG sans NaN');
  html = show(fan({ mode: 'curve', target: 0, reason: 'idle', tempC: 48, values: { silent: null, balanced: null, performance: null } }));
  check(html.includes('Équilibré · macOS sous 55 °C'), 'Courbe sous le premier point : macOS pilote');
  check(noJunk(html), 'Courbe au repos : aucun NaN/undefined/null');
  html = show(fan({ mode: 'curve', target: 100, reason: 'critical', service: { ...active, fanBoost: { ...active.fanBoost, percent: 100 } } }));
  check(html.includes('Seuil critique · Maximum'), 'Courbe : seuil critique affiché');
  wf('window.__sent = []'); wf("fanUi('auto')");
  checkEqual(wf('window.__sent'), [{ action: 'stopFanBoost' }], 'Revenir en auto : stopFanBoost (mode Auto + ventilateur réparé)');

  // Vue Manuel : paliers, durées, Appliquer ; état actif avec temps restant.
  show(fan());
  wf("fanUi('view','manual')"); wf("fanUi('pct','80')"); wf("fanUi('min','30')");
  html = plain(wf('renderTemperature()'));
  check(html.includes('60 %') && html.includes('80 %') && html.includes('Maximum') && html.includes('15 min') && html.includes('60 min') && html.includes('Appliquer'), 'Manuel : 60/80/100 %, 15/30/60 min, Appliquer');
  wf('window.__sent = []'); wf("fanUi('apply')");
  checkEqual(wf('window.__sent'), [{ action: 'setFanMode', mode: 'manual', percent: 80, minutes: 30 }], 'Appliquer : setFanMode manuel, palier et durée choisis');
  html = show(fan({ mode: 'manual', target: 80, service: { ...active, fanBoost: { ...active.fanBoost, percent: 80, remainingSeconds: 690 } } }));
  check(html.includes('80 % · 12 min restantes') && html.includes('Revenir en auto'), 'Manuel actif : palier, temps restant, retour en auto');
  check(/class="on cur"[^>]*>Manuel</.test(seg(html)), 'Manuel actif : segment Manuel en vigueur');

  // Service absent, ancien ou non confirmé : Courbe et Manuel désactivés, explication, autorisation.
  for (const [what, service] of [['non autorisé', { authorized: false }], ['protocole v1', { authorized: true, fanBoost: { version: 1 } }],
    ['non confirmé', { ...okService, unconfirmed: true }]]) {
    html = show(fan({ service }));
    check((seg(html).match(/disabled/g) || []).length === 2 && html.includes('exigent le service macOS'), `service ${what} : Courbe et Manuel désactivés, avec l’explication`);
    check(html.includes("fanUi('authorize'") && html.includes(service.authorized ? 'Mettre le service à jour' : 'Autoriser le service macOS'), `service ${what} : bouton d’autorisation`);
  }
  html = show({ service: {} });
  check(noJunk(html) && /disabled/.test(seg(html)), 'sans payload fan : rendu propre, modes désactivés');

  // Retour en Auto décidé par le natif : la raison est affichée.
  html = show(fan({ notice: 'sensor' }));
  check(html.includes('Température illisible · retour en Auto.'), 'retour en Auto forcé : raison affichée');

  // Niveau Résumé : l'état du mode seulement.
  html = show(fan({ mode: 'curve', target: 70, reason: 'curve', service: active }), 0);
  check(!/w-fm/.test(html) && !/w-fc/.test(html) && html.includes('Ventilateurs') && html.includes('Équilibré · 70 %'), 'Résumé : état du mode seul, sans commandes');
  html = show(fan(), 2);
  check(/w-fm/.test(html) && noJunk(html), 'Hyper détaillé : commandes présentes');

  // Popup quota et Réglages : une courbe active reste visible, « Auto Apple » la coupe.
  const tools = { lidMode: active, fanMode: { mode: 'curve', preset: 'balanced', target: 70 } };
  const pop = plain(menubar(`fanControls(${JSON.stringify(tools)})`));
  check(pop.includes('Courbe Équilibré · 70 %') && pop.includes("send('stopFanBoost')") && !pop.includes('Boost 70 %'), 'popup quota : courbe affichée, Auto Apple disponible');
  const idle = plain(menubar(`fanControls(${JSON.stringify({ lidMode: okService, fanMode: { mode: 'curve', preset: 'silent' } })})`));
  check(idle.includes('Courbe Silencieux · macOS') && !idle.includes('startFanBoost()'), 'popup quota : courbe au repos, pas de boost concurrent proposé');
  const settingsHtml = plain(dashboard('fanBoostSettings')({ tools }));
  check(settingsHtml.includes('Courbe Équilibré · 70 %') && settingsHtml.includes('Auto Apple'), 'Réglages : courbe affichée, Auto Apple disponible');
}
section('Popup : crédits du compte sélectionné');
{
  const render=(id,name,accounts,metric)=>menubar('extraCredits')(accounts.find(a=>metric.includes(a.accountId))),credits=menubar('extraCredits');
  const one={...openAIAccount(1,'Boulot',[]),extraCredits:{status:'known',unit:'credits',balance:125.5}};
  const two={...openAIAccount(2,'Personnel',[]),extraCredits:{status:'known',unit:'credits',balance:42}};
  const first=render('openai','OpenAI',[one,two],`acct:openai:${one.accountId}:weekly`);
  const second=render('openai','OpenAI',[one,two],`acct:openai:${two.accountId}:weekly`);
  check(first.includes('125,5 crédits restants')&&!first.includes('42 crédits restants'),'solde du premier compte uniquement');
  check(second.includes('42 crédits restants')&&!second.includes('125,5 crédits restants'),'changement de compte change aussi le solde');
  checkEqual(credits({}),'','solde inconnu : rien plutôt qu’un faux zéro');
  check(credits({extraCredits:{status:'known',unit:'credits',balance:0}}).includes('0 crédits restants'),'solde nul explicite');
  check(credits({extraCredits:{status:'known',unit:'credits',unlimited:true}}).includes('Crédits illimités'),'solde illimité explicite');
  const claude=credits({extraCredits:{status:'known',unit:'money',balance:97,balanceCurrency:'EUR',currency:'USD',used:3,enabled:false}});
  check(claude.includes('97,00')&&claude.includes('€')&&!claude.includes('$'),'devise du solde Claude conservée');
  check(claude.includes('Usage supplémentaire désactivé'),'solde prépayé distinct de son activation');
  checkEqual(credits({extraCredits:{status:'known',unit:'money',used:3}}),'','dépense seule ne devient pas un solde');
  check(credits({extraCredits:{status:'known',unit:'credits',balance:42,observedAt:1}}).includes('Relevé il y a'),'ancienneté du relevé affichée');
}
// ── Thèmes : tableau JS, liste blanche native et feuilles de style doivent rester alignés ──
section('thèmes — THEMES, Status.m et feuilles CSS synchronisés');
{
  const ids = dashboard('THEMES.map(t=>t.id)');
  const native = readFileSync(join(root, 'Native', 'Status.m'), 'utf8');
  const allowed = [...native.slice(native.indexOf('validThemes = [NSSet setWithArray:'), native.indexOf(']]', native.indexOf('validThemes = [NSSet setWithArray:'))).matchAll(/@"([a-z]+)"/g)].map(m => m[1]);
  checkEqual([...ids].sort(), [...allowed].sort(), 'les identifiants de THEMES sont ceux acceptés par setTheme');
  const base = readFileSync(join(root, 'Resources', 'themes.css'), 'utf8');
  for (const id of ids) {
    let css = base;
    try { css += readFileSync(join(root, 'Resources', 'themes', id + '.css'), 'utf8'); } catch {}
    check(id === 'blueprint' || css.includes(`[data-theme="${id}"]`), `${id} : jetons [data-theme="${id}"] présents`);
  }
  for (const page of ['dashboard.html']) {
    const html = readFileSync(join(root, 'Resources', page), 'utf8');
    for (const id of ids.filter(i => ['blueprint','phosphore','synthwave','circuit','holograme','ion','moderne','dark','neon','bento','widget'].includes(i)))
      check(html.includes(`themes/${id}.css`), `${page} charge themes/${id}.css`);
  }
  for (const page of ['menubar.html', 'widget.html']) {
    const html = readFileSync(join(root, 'Resources', page), 'utf8');
    check(html.indexOf('themes.css') < html.indexOf('popup.css') && html.indexOf('popup.css') < html.indexOf('popup-themes.css'), `${page} : habillage commun, puis déclinaisons`);
    check(!/themes\/[a-z]+\.css/.test(html), `${page} : aucune feuille du tableau de bord, faite pour une autre structure`);
    check(!/(?:color|background|fill|stroke):\s*#[0-9a-f]{3,8}/i.test(html), `${page} : aucune couleur en dur, tout vient de popup.css`);
  }
}

// Chaque thème a son popup ; « modern » est l'habillage de base. Les jetons de base sont tous redéfinis,
// sinon un thème clair hériterait d'un texte ou d'un filet du mode sombre.
section('popups — une déclinaison par thème');
{
  const skins = readFileSync(join(root, 'Resources', 'popup-themes.css'), 'utf8'), base = readFileSync(join(root, 'Resources', 'popup.css'), 'utf8');
  const tokens = [...base.slice(base.indexOf('--bg:'), base.indexOf('@media')).matchAll(/(--[a-z]+):/g)].map(m => m[1]);
  check(tokens.length === 15, `${tokens.length} jetons de base`);
  for (const id of dashboard('THEMES.map(t=>t.id)').filter(i => i !== 'modern')) {
    const block = (skins.match(new RegExp(`html\\[data-theme="${id}"\\]\\{([^}]*)\\}`)) || [])[1] || '';
    const missing = tokens.filter(k => !block.includes(k + ':'));
    check(block && !missing.length && /color-scheme:/.test(block), `${id} : tous les jetons redéfinis ${missing.join(' ')}`);
    // Lisibilité d'abord : police système partout, à chasse fixe pour les deux thèmes de terminal.
    checkEqual((block.match(/--font:([^;]*)/) || [])[1], ['phosphore', 'circuit'].includes(id) ? 'ui-monospace,Menlo,monospace' : undefined, `${id} : aucune police décorative`);
    check(new RegExp(`html\\[data-theme="${id}"\\] \\.p-c`).test(skins), `${id} : cartes propres au thème`);
  }
  check(!/font-family|font-style|(?<!-)font:|text-transform/.test(skins), 'un thème ne change ni police, ni style, ni casse');
  const sizes = new Set(['popup.css', 'quota-view.css', 'widget.html', 'menubar.html'].flatMap(f => [...readFileSync(join(root, 'Resources', f), 'utf8').matchAll(/font-size:([\d.]+)px/g)].map(m => m[1])));
  checkEqual([...sizes].sort((x, y) => x - y), ['10', '11', '13', '15', '22', '28'], 'popups : six tailles de texte, pas une de plus');
  const windowCss = readFileSync(join(root, 'Resources', 'dashboard.css'), 'utf8');
  const windowSizes = new Set([...windowCss.matchAll(/(?:font-size:|font:)([\d.]+)px/g)].map(m => +m[1]));
  checkEqual([...windowSizes].sort((x, y) => x - y), [11, 12, 13, 15, 22, 28], 'fenêtre : six tailles de texte');
  for (const id of dashboard('THEMES.map(t=>t.id)')) {
    const css = readFileSync(join(root, 'Resources', 'themes', id + '.css'), 'utf8');
    check(!/font-family|(?<!-)font:|text-transform|letter-spacing|grid-template|position:/.test(css), `${id} : couleurs et matière seulement`);
    check(css.includes(`--font:${['phosphore', 'circuit'].includes(id) ? 'ui-monospace' : '-apple-system'}`), `${id} : police système`);
  }
  // Le thème « modern » du tableau de bord et les popups partagent les mêmes couleurs.
  const modern = readFileSync(join(root, 'Resources', 'themes', 'modern.css'), 'utf8');
  for (const [k, v] of [['--bg', '#1f1f21'], ['--accent', '#3b7cf7'], ['--green', '#6bba50']]) check(base.includes(`${k}:${v}`) && modern.includes(`${k}:${v}`), `modern : ${k} identique dans les popups et le tableau de bord`);
  widget('document.querySelector = () => ({innerHTML:"", getBoundingClientRect:()=>({height:300, top:0})})');
  widget('StatusWidget.show("cpu", ' + JSON.stringify({ ...richSnap, prefs: { theme: 'neon' } }) + ')');
  checkEqual(widget('document.documentElement.dataset.theme'), 'neon', 'popup de widget : suit le thème choisi');
  widget('StatusWidget.show("cpu", ' + JSON.stringify({ ...richSnap, prefs: {} }) + ')');
  checkEqual(widget('document.documentElement.dataset.theme'), 'modern', 'sans thème : habillage de base');
}

section('popups — historique, accessoires, disques, actions');
{
  const at = (id, extra = {}, lv = 1) => { widget('metrics = ' + JSON.stringify({ ...richSnap, ...extra, prefs: { detail: { [id]: lv }, ...(extra.prefs || {}) } })); widget(`widgetId = "${id}"`); return plain(widget(RENDER[id])); };
  const log = { cpu: Array.from({ length: 78 }, (_, i) => i < 10 ? -1 : i), tx: Array(78).fill(1000), rx: Array(78).fill(2000), temp: Array(78).fill(-1) };
  setPanel({ ...wpanel, devices: [{ name: 'Trackpad <b>', percent: 9 }], ejectable: ['/Volumes/Data'], diskProcs: [{ name: 'Photos', path: '/Applications/Photos.app', rx: 2097152, tx: 0 }] });
  check(/data-s="history"/.test(at('cpu', { log })) && /max 77 %/.test(at('cpu', { log })), '24 h : barres et maximum');
  check(!/data-s="history"/.test(at('cpu')) && !/data-s="history"/.test(at('temperature', { log })), '24 h : rien sans historique, ni quand tout manque');
  check(!/data-s="history"/.test(at('cpu', { log, prefs: { detail: { cpu: 1 }, panels: { cpu: { history: false } } } })), '24 h : section coupée dans les Réglages');
  check(/↑ 1.000 <small class="u">o\/s/.test(at('network', { log })), '24 h réseau : crêtes des deux sens');
  const sens = at('temperature');
  check(/Trackpad &lt;b&gt;/.test(sens) && /class="v crit">9 %/.test(sens), 'accessoires : nom échappé, batterie faible en rouge');
  const disk = at('disk');
  check(/data-path="\/Volumes\/Data"/.test(disk) && count(disk, /⏏/g) === 1, 'disque : éjection proposée sur le seul volume externe');
  check(/Photos/.test(disk) && /2,0 <small class="u">Mo/.test(disk), 'disque : lectures et écritures par app');
  const net = at('network');
  setPanel({ ...wpanel, net: { ...wpanel.net, primary: { ...wpanel.net.primary, rssi: -80, rate: 288.4, band: '5' } } });
  check(/v warn" title="-80 dBm · 5 GHz">Signal faible · 288 Mb\/s/.test(at('network')), 'Wi-Fi : qualité, débit, détails en infobulle');
  check(!/dBm/.test(net), 'Wi-Fi : rien d’inventé sans mesure');
  // Bits : multiples de 1000, partout dans le popup Réseau, jamais sur la mémoire ou le disque.
  check(/9,2 Mb\/s/.test(at('network', { bits: true })) && !/[KM]o\/s/.test(at('network', { bits: true })), 'débits en bits : 1 153 434 o/s = 9,2 Mb/s');
  check(/Mo\/s/.test(at('disk', { bits: true })), 'débits du disque : toujours en octets');
  // Actions
  widget('window.__sent = []; setTimeout = () => {}; document.querySelector = () => ({innerHTML:"", getBoundingClientRect:()=>({height:0, top:0})})');
  at('cpu'); check(count(widget('renderCPU()'), /onmousedown="pickApp/g) === 1, 'apps : seule une vraie app est cliquable, pas un démon');
  widget('pickApp("/Applications/Safari.app")');
  check(/>Quitter</.test(widget('renderCPU()')) && widget('window.__sent.length') === 0, 'clic sur une app : propose, ne quitte rien');
  widget('appAction({parentNode:{dataset:{path:"/Applications/Safari.app"}}},"quit")');
  checkEqual(widget('window.__sent'), [{ action: 'panelAppAction', path: '/Applications/Safari.app', op: 'quit' }], 'Quitter : une seule demande, pour cette app');
  check(!/>Quitter</.test(widget('renderCPU()')), 'actions repliées ensuite');
  widget('window.__sent = []; copyIP("192.168.1.2")');
  checkEqual(widget('window.__sent'), [{ action: 'copyAddress', value: '192.168.1.2' }], 'copier une adresse IP');
  widget('window.__sent = []; eject("/Volumes/Data"); eject("/Volumes/Data")');
  checkEqual(widget('window.__sent.length'), 1, 'éjection : un double clic n’envoie qu’une demande');
  setPanel({ ejectable: ['/Volumes/Data'] }); widget('StatusWidget.ejected({path:"/Volumes/Data",ok:false})');
  check(/éjection refusée/.test(at('disk')), 'éjection refusée : signalée sur le bouton');
  widget('ejecting = {}; metrics = {families:[{id:"cpu",now:{},series:{}}],prefs:{}}; widgetId = "battery"'); setPanel({});
  // Repère de rythme : moitié de la semaine écoulée = trait à 50 %.
  const now = Date.now() / 1000;
  check(Math.abs(menubar('idealLeft')({ windowId: 'seven_day', durationMinutes: 10080, resetsAt: now + 302400 }) - 50) < 0.1, 'quota : repère à mi-parcours');
  checkEqual(menubar('idealLeft')({ windowId: 'x', resetsAt: now + 100 }), null, 'quota : pas de repère sans durée connue');
  const paced = menubar('accountsView')([{ accountId: 'O', provider: 'openai', connected: true, liveSource: true, label: 'O', windows: [{ windowId: 'seven_day', durationMinutes: 10080, usedPercent: 40, resetsAt: now + 302400 }] }]);
  check(/class="pace"/.test(paced) && /rythme régulier/.test(paced), 'quota : trait et explication sur le cadran');
  // Familles d'icônes et police
  const png = 'data:image/png;base64,AAAA', famPrefs = { menuBarWidgets: ['cpu', 'memory'], menuBarWidgetConfig: { cpu: { shape: 'tube' }, memory: { shape: 'tube' } }, menuBarFont: 'condensed',
    iconFamilies: ['glyph', 'stack', 'tube', 'capsule', 'column'].map(id => ({ id, src: png, on: id === 'tube' })).concat({ id: 'x', src: '"><img onerror=1>' }) };
  const fam = dashboard('iconFamilyRow')(famPrefs);
  checkEqual((fam.match(/class="family[ "]/g) || []).length, 5, 'familles : cinq cartes, un aperçu illisible est ignoré');
  check(/class="family on" aria-pressed="true" onclick="send\('applyIconFamily',\{family:'tube'\}\)"/.test(fam) && !fam.includes('onerror'), 'familles : celle de tous les widgets est active');
  check(/seg on" aria-pressed="true" onclick="send\('setMenuBarFont',\{value:'condensed'\}\)/.test(fam), 'police : choix reflété');
  check(dashboard('Object.values(WIDGET_SHAPES).every(s=>["glyph","stack","tube","capsule","column"].every(f=>s.includes(f)))'), 'familles proposées pour chaque widget');
  { const native = readFileSync(join(root, 'Native', 'StatusMenuBarWidgets.m'), 'utf8');
    check(native.includes('TMIconFamilies(void) { return @[@"glyph", @"stack", @"tube", @"capsule", @"column"]; }') && native.includes(`TMMenuBarFontStyles(void) { return @[${dashboard('BAR_FONTS').map(f => `@"${f}"`).join(', ')}]; }`), 'familles et polices : mêmes listes côté natif'); }
  // Icônes sur mesure : briques
  { const native = readFileSync(join(root, 'Native', 'StatusBarItems.m'), 'utf8'), fr = JSON.parse(readFileSync(join(root, 'Resources', 'i18n', 'fr.json'), 'utf8'));
    const list = name => [...new RegExp(`${name}\\(void\\) \\{\\s*return @\\[([^\\]]*)\\]`).exec(native)[1].matchAll(/@"(\w+)"/g)].map(m => m[1]);
    const catalogue = native.slice(native.indexOf('#pragma mark - Catalogue'), native.indexOf('#pragma mark - Palettes'));
    const has = (prefix, ids) => ids.filter(id => !fr[prefix + id]);
    checkEqual([has('brick.src.', list('TMBarSources')), has('palette.', list('TMBarPalettes')), has('family.', list('TMBarPresets'))], [[], [], []], 'briques : sources, palettes et compositions ont toutes un nom');
    check(dashboard('BRICK_WIDGETS').every(id => list('TMBarSources').includes(id)), 'briques : widgets composables connus du natif');
    checkEqual(dashboard('BRICK_FIELDS').filter(f => !catalogue.includes(`@"${f}"`)), [], 'briques : champs relus par le natif');
    const item = { src: 'cpu', kind: 'history', mode: 'clusters', style: 'fill', width: 40, border: 'auto', colors: { eff: 'yellow' }, roles: ['super', 'eff'], modes: ['total', 'userSystem', 'clusters'], options: ['width', 'style', 'border'], png };
    const text = { src: 'network', kind: 'lines', font: 'auto', arrows: true, units: false, decimals: 'auto', roles: ['up', 'down'], modes: [], options: ['font', 'arrows', 'units', 'decimals'], png: '"><img onerror=1>' };
    const prefs = { menuBarWidgets: ['cpu'], menuBarWidgetConfig: { cpu: { shape: 'custom' } }, barStrip: [{ id: 'cpu', src: png }], barStudio: { id: 'cpu', source: 'cpu', sources: ['cpu', 'gpu'], max: 8, shapes: [{ id: 'bars', src: png }], items: [item, text], kinds: [{ src: 'cpu', kind: 'ring', png }, { src: 'cpu', kind: 'space', width: 8 }] } };
    dashboard(`appData=${JSON.stringify({ prefs, accounts: [] })};openWidget='cpu'`);
    const html = dashboard('widgetConfigRows(appData.prefs)');
    check(/class="shape-card on" aria-pressed="true" onclick="send\('setMenuBarWidgetStyle',\{id:'cpu',shape:'custom'\}\)/.test(html), 'briques : « sur mesure » actif parmi les vignettes');
    checkEqual((html.match(/class="brick (on)?"/g) || []).length, 2, 'briques : une case par brique');
    check(!html.includes('onerror'), 'briques : image piégée ignorée');
    check(!/wc\.display|Icône \+ valeur/.test(html), 'briques : « Affichage » sans objet, masqué');
    for (const s of ["editBrick('cpu',0,{mode:'total'})", "editBrick('cpu',0,{style:'line'})", 'type="range"', "toggleRole('eff')", "toggleRole('border')", "addBrick('cpu','cpu','ring')", "removeBrick('cpu',0)", 'pickBrickSource']) check(html.includes(s), `briques : ${s}`);
    check(!html.includes("role:'eff'"), 'briques : nuancier replié au départ');
    dashboard("openRole='eff'");
    check(dashboard('widgetConfigRows(appData.prefs)').includes("colorMessage({id:'cpu',brick:'0',role:'eff'},'yellow')"), 'briques : nuancier de la série ouverte');
    dashboard('openRole=null');
    const msg = (d, v) => dashboard(`brickColorMessage(${JSON.stringify(d)},${JSON.stringify(v)})`);
    checkEqual(msg({ id: 'cpu', brick: 0, role: 'super' }, 'cyan')[1].items[0].colors, { eff: 'yellow', super: 'cyan' }, 'briques : couleur ajoutée à sa série');
    checkEqual(msg({ id: 'cpu', brick: 0, role: 'eff' }, 'auto')[1].items[0].colors, {}, 'briques : « auto » efface la couleur');
    checkEqual(msg({ id: 'cpu', brick: 0, role: 'border' }, '#AABBCC')[1].items[0].border, '#AABBCC', 'briques : couleur de bordure');
    checkEqual([msg({ id: 'cpu', brick: 9, role: 'eff' }, 'cyan'), msg({ id: 'cpu', brick: 0, role: 'zzz' }, 'cyan'), msg({ id: 'gpu', brick: 0, role: 'eff' }, 'cyan')], [null, null, null], 'briques : cible inconnue refusée');
    check(!('png' in msg({ id: 'cpu', brick: 0, role: 'eff' }, 'cyan')[1].items[0]), 'briques : seuls les réglages repartent au natif');
    dashboard('appData.prefs.barLight=true');
    checkEqual((({ colors, light }) => [colors, light])(msg({ id: 'cpu', brick: 0, role: 'eff' }, 'cyan')[1].items[0]), [{ eff: 'yellow' }, { eff: 'cyan' }], 'briques : barre claire, jeu de couleurs à part');
    dashboard('openBrick=1');
    const second = dashboard('widgetConfigRows(appData.prefs)');
    check(second.includes("editBrick('cpu',1,{units:true})") && second.includes("editBrick('cpu',1,{arrows:false})") && second.includes("{decimals:'1'}"), 'briques : débits, unités, repères et décimales');
    dashboard('openBrick=0;openWidget=null;appData=null');
    const pal = dashboard('paletteCards')({ barPalettes: [{ id: 'mono', colors: [] }, { id: 'istat', colors: ['#3B7CF7', '#E45F9D', '#F9C945'] }] }, 'istat', 'setBarPalette');
    check(/class="palette on" aria-pressed="true" onclick="send\('setBarPalette',\{value:'istat'\}\)/.test(pal) && pal.includes('background:#E45F9D'), 'palettes : choix et couleurs');
    // La palette « thème » reprend les couleurs des popups de chaque thème.
    const css = readFileSync(join(root, 'Resources', 'popup-themes.css'), 'utf8') + readFileSync(join(root, 'Resources', 'popup.css'), 'utf8').replace(/:root\s*\{/, 'html[data-theme="modern"]{');
    for (const [, id, body] of native.slice(native.indexOf('TMThemeTable(void)')).split('\n}\n')[0].matchAll(/@"(\w+)": @\[([^\]]*)\]/g)) {
      const block = [...css.matchAll(new RegExp(`html\\[data-theme="${id}"\\][^{}]*\\{([^}]*--blue:[^}]*)\\}`, 'g'))][0]?.[1] || '';
      const want = ['blue', 'pink', 'yellow'].map(k => (new RegExp(`--${k}:(#[0-9a-fA-F]+)`).exec(block)?.[1] || '').toUpperCase().replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3'));
      checkEqual([...body.matchAll(/#[0-9A-F]{6}/g)].map(m => m[0]), want, `palette « thème » : ${id}`);
    } }
  check(/exportHistoryCSV/.test(dashboard('weeklySection')({ accounts: [], history: [{ t: now, p: {} }] })) && dashboard('weeklySection')({ accounts: [], history: [] }) === '', 'export : proposé dès le premier relevé, même sans courbe');
  // Aspect des quotas : disposition, jauge, cadran
  { const native = readFileSync(join(root, 'Native', 'StatusMenuBarWidgets.m'), 'utf8'), block = native.slice(native.indexOf('*TMQuotaStyleValues(NSString'));
    const list = key => [...new RegExp(`@"${key}": @\\[([^\\]]*)\\]`).exec(block)[1].matchAll(/@"(\w+)"/g)].map(m => m[1]);
    checkEqual([list('layout'), list('shape'), list('dial')], [dashboard('StatusQuotaView.LAYOUTS'), dashboard('StatusQuotaView.SHAPES'), dashboard('StatusQuotaView.DIALS')], 'aspect des quotas : mêmes listes côté natif');
    const css = readFileSync(join(root, 'Resources', 'quota-view.css'), 'utf8');
    checkEqual(dashboard('StatusQuotaView.SHAPES').filter(s => !['theme', 'tube'].includes(s) && !css.includes(`.bar.g-${s}`)), [], 'aspect des quotas : chaque forme est dessinée');
    const quotas = [{ accountId: 'A', provider: 'claude', claudeSource: 'web', connected: true, liveSource: true, label: 'A', windows: [{ windowId: 'seven_day', durationMinutes: 10080, usedPercent: 30, resetsAt: now + 302400 }] },
      { accountId: 'B', provider: 'openai', connected: true, liveSource: true, label: 'B<', windows: [{ windowId: 'seven_day', durationMinutes: 10080, usedPercent: 90, resetsAt: now + 90000 }] }];
    const look = (style, page = menubar) => { page('StatusQuotaView.setStyle')(style); const html = page === menubar ? menubar('accountsView')(quotas) : dashboard('quotaTop')(quotas); page('StatusQuotaView.setStyle')(null); return html; };
    check(/class="tube" style="left/.test(look(null)) && /class="days"/.test(look({ layout: 'zzz', shape: 'zzz', dial: 'zzz' })), 'aspect des quotas : calendrier du thème par défaut, valeur inconnue ignorée');
    for (const page of [menubar, dashboard]) {
      const bars = look({ layout: 'bars', shape: 'knob' }, page), rings = look({ layout: 'rings' }, page);
      check((bars.match(/class="bar g-knob from-left"/g) || []).length === 2 && !/class="days"/.test(bars) && /<i style="width:70%">/.test(bars), 'barres pleines : ce qui reste, une par compte');
      check((rings.match(/class="lane cell/g) || []).length === 2 && !/class="(tube|bar)/.test(rings), 'anneaux : un par compte');
      for (const html of [bars, rings]) check((html.match(/chooseAccount\(/g) || []).length === 2 && !html.includes('B<<') && (html.match(/role="meter"/g) || []).length >= 2, 'autres dispositions : choix du compte et mesure accessible');
    }
    for (const dial of dashboard('StatusQuotaView.DIALS')) { const html = look({ dial }); check(html.includes(`d-${dial}`) && /10<small>%<\/small>|70<small>%<\/small>/.test(html) && !/NaN|undefined/.test(html), `cadran ${dial} : chiffre présent, tracé valide`); }
    const cards = dashboard('quotaStyleSettings')({ quotaStyle: { layout: 'bars', shape: 'neon', dial: 'half' } });
    checkEqual([...cards.matchAll(/class="qs on" aria-pressed="true" onclick="send\('setQuotaStyle',\{key:'(\w+)',value:'(\w+)'\}/g)].map(m => m[1] + ':' + m[2]), ['layout:bars', 'shape:neon', 'dial:half'], 'aspect des quotas : choix reflété'); }
  // Popup des quotas : quatre niveaux
  const qd = dashboard('quotaDetailRow');
  checkEqual([qd({ quotaDetail: 0 }), qd({}), qd({ quotaDetail: 9 })].map(h => /aria-pressed="true" onclick="send\('setQuotaDetail',\{level:(\d)\}/.exec(h)[1]), ['0', '2', '2'], 'niveau du popup : reflété, standard par défaut');
  { const acc = (id, label, usedPercent, days) => ({ accountId: id, provider: 'claude', claudeSource: 'web', connected: true, liveSource: true, label, billing: { status: 'known', nextAt: now + 9 * 86400, plan: 'max' },
      windows: [{ windowId: 'seven_day', durationMinutes: 10080, label: '7 jours', usedPercent, resetsAt: now + days * 86400 }] });
    const list = [acc('a', 'Un', 10, 2), acc('b', 'Deux', 60, 5)], at = l => menubar('accountsView')(list, () => null, l);
    menubar('chosenAccount=null');
    check(!/hero|lane/.test(at(0)) && (at(0).match(/class="mini"/g) || []).length === 2 && plain(at(0)).includes('90 %'), 'éclair : une ligne par compte, rien d’autre');
    check(/class="hero"/.test(at(1)) && !at(1).includes('bar-pick'), 'résumé : cadran et calendrier');
    check(at(2).includes('bar-pick'), 'standard : le détail du compte choisi en plus');
    const history = [1, 2, 3].map(n => ({ t: now - n * 3600, p: { [menubar('StatusQuotaView').historyKey(list[0], list[0].windows[0])]: n } })).reverse();
    const costs = { eurPerUsd: 0.9, claude: { periods: { d8: { total: 12, breakdown: [{ model: 'claude-opus-5-6', tokens: 2e6, cost: 12 }] } } } };
    const full = plain(menubar('fullView')({ accounts: list, history, costs }));
    check((full.match(/class="f-acct"/g) || []).length === 2 && full.includes('Facturation le') && full.includes('wk-svg') && full.includes('claude-opus-5-6'), 'complet : chaque compte, la courbe et les coûts');
    check(!/NaN|undefined/.test(full + at(0) + at(1) + at(3)), 'niveaux : aucune valeur parasite');
    checkEqual(plain(menubar('fullView')({ accounts: list })).includes('model-table'), false, 'complet : sans coûts reçus, pas de tableau vide');
    checkEqual([0, 1, 2, 3].map(l => (menubar('depthPicker')(l).match(/class="on"/g) || []).length), [1, 2, 3, 4], 'pied : quatre crans, remplis jusqu’au niveau');
    checkEqual([menubar('levelOf')({ prefs: { quotaDetail: 3 } }), menubar('levelOf')({ prefs: { quotaDetail: '3' } }), menubar('levelOf')({})], [3, 2, 2], 'niveau illisible : standard'); }
  // Disposition iStat
  check(dashboard("classicLayoutRow({menuBarWidgets:['cpu']})").includes("send('applyClassicLayout')"), 'réglage : disposition proposée');
  checkEqual(dashboard("classicLayoutRow({widgetPopupMode:'separate',menuBarWidgets:['network','cpu','memory','temperature']})"), '', 'réglage : masqué quand elle est en place');
  widget('metrics = ' + JSON.stringify(wsnap)); widget('widgetId = null'); setPanel(wpanel);
}

// ── Comptes API ─────────────────────────────────────────────────────────────
section('Comptes API — réglages et popover');
{
  const api = [
    { accountId: 'p1', provider: 'anthropic', label: 'Prod', mode: 'prepaid', keyConfigured: true, hasData: true, todayUSD: 3.2, monthUSD: 41.5,
      remainingUSD: -2, referenceUSD: 50, fraction: 0, severity: 2, balanceUSD: 50, balanceSetAt: Date.now() - 86400000, updatedAt: Date.now() - 120000, error: '' },
    { accountId: 'p2', provider: 'openai', label: 'Org', mode: 'budget', keyConfigured: true, hasData: true, todayUSD: 0, monthUSD: 120,
      remainingUSD: 80, referenceUSD: 200, fraction: 0.4, severity: 0, budgetUSD: 200, updatedAt: Date.now(), error: '' },
    { accountId: 'p3', provider: 'openai', label: 'Neuve', mode: 'none', keyConfigured: false, hasData: false, todayUSD: 0, monthUSD: 0, error: 'api.err.noKey' },
  ];
  dashboard(`appData=${JSON.stringify({ apiAccounts: api, apiAccountLimit: 5, prefs: { apiRefreshIntervalSeconds: 600 } })}`);
  const settings = plain(dashboard('apiConnectionsView(appData)'));
  check(settings.includes('≈ 0,00 $'), 'solde estimé épuisé : affiché à 0, jamais négatif');
  check(settings.includes('class="critical"'), 'solde épuisé : chiffre en rouge');
  check(settings.includes('80,00 $') && settings.includes('Reste du budget'), 'budget : reste du budget affiché');
  check(settings.includes(`send('configureApiKey',{accountId:'p3'})`), 'compte sans clé : la saisie passe par le natif');
  check(!/<input[^>]*(password|key)/i.test(settings), 'aucun champ de clé dans la page');
  check(settings.includes('Ni Anthropic ni OpenAI ne publient le solde'), 'l’estimation est annoncée comme telle');
  check(settings.includes(`seg on" onclick="send('setApiRefreshInterval',{seconds:600})`), 'cadence de relevé sélectionnée');
  checkEqual(dashboard(`apiWidgetAccountRow('openaiApi',{})`).includes('Le plus bas'), true, 'widget OpenAI : choix du compte quand il y en a deux');
  checkEqual(dashboard(`apiWidgetAccountRow('anthropicApi',{})`), '', 'widget Anthropic : un seul compte, pas de choix');
  checkEqual(dashboard(`apiWidgetAccountRow('cpu',{})`), '', 'autre widget : rien');

  dashboard(`appData.apiAccounts[0].baselineApprox=true`);
  check(plain(dashboard('apiConnectionsView(appData)')).includes('base approximative'), 'base approximative : signalée dans l\u2019estimation');
  checkEqual(menubar('apiCredits([])'), '', 'popover : rien sans compte API');
  const popup = plain(menubar(`apiCredits(${JSON.stringify(api)})`));
  check(popup.includes('≈ 0,00 $') && popup.includes('80,00 $ de budget'), 'popover : reste estimé et reste du budget');
  check(popup.includes('clé à saisir'), 'popover : clé manquante signalée');
  check((popup.match(/class="api-row"/g) || []).length === 3, 'popover : une ligne par compte');
}

// ── Veille : ce qui retient le Mac éveillé ──────────────────────────────────
section('Veille — panneau Système et popup');
{
  const group = (name, seconds, type = 'PreventUserIdleSystemSleep', pids = [1]) =>
    ({ name, pids, seconds, blocksSystem: true, blocksDisplay: false, items: [{ type, label: `${name} <b>`, seconds }] });
  const sleep = { disabled: false, warning: false, sleepMinutes: 10, onBattery: true, groups: [], hidden: [group('powerd', 9000)] };
  const render = (override = {}) => {
    dashboard(`appData={tools:{sleep:${JSON.stringify({ ...sleep, ...override })}}};sleepShowAll=false`);
    return plain(dashboard('sleepHolders()'));
  };
  let html = render();
  check(html.includes('Rien ne retient la veille.'), 'aucun blocage : message rassurant');
  check(html.includes('après 10 min · sur batterie'), 'réglage de veille et source d’alimentation');
  check(!html.includes('powerd') && html.includes('1 processus système de courte durée masqué'), 'le bruit est masqué et compté');
  check(html.includes('Tout afficher'), 'bouton « Tout afficher » quand du bruit est masqué');
  dashboard('sleepShowAll=true');
  html = plain(dashboard('sleepHolders()'));
  check(html.includes('powerd') && html.includes('Masquer le bruit'), '« Tout afficher » révèle le bruit');
  check(!render({ hidden: [] }).includes('Tout afficher'), 'pas de bouton sans bruit');
  check(render({ sleepMinutes: 0, onBattery: false }).includes('jamais · sur secteur'), 'veille « jamais » sur secteur');
  check(!render({ sleepMinutes: undefined }).includes('Veille système'), 'réglage illisible : ligne absente');

  html = render({ groups: [group('Claude', 138000, 'PreventUserIdleSystemSleep', [1, 2])] });
  check(html.includes('Claude') && html.includes('2 processus') && html.includes('depuis 1 j 14 h'), 'app, nombre de processus et durée');
  check(html.includes('Empêche la veille inactive') && html.includes('Claude &lt;b&gt;'), 'type lisible, libellé échappé');
  check(html.includes('1 app retient la veille'), 'compteur d’apps au singulier');
  check(!html.includes('sleep-warn'), 'sans SleepDisabled : pas d’avertissement');

  html = render({ disabled: true, warning: true });
  check(html.includes('SleepDisabled = 1') && html.includes('sudo pmset -a disablesleep 0'), 'SleepDisabled : avertissement et commande à lancer soi-même');
  check(!/onclick="[^"]*pmset/.test(html), 'la commande n’est qu’affichée, aucun bouton ne l’exécute');
  dashboard('appData={tools:{}}');
  checkEqual(dashboard('sleepHolders()'), '', 'relevé absent : pas de section');

  checkEqual(menubar('sleepStrip')({ sleep: { warning: false, groups: [] } }), '', 'popup : rien sans blocage');
  checkEqual(menubar('sleepStrip')({}), '', 'popup : rien sans relevé');
  html = plain(menubar('sleepStrip')({ sleep: { warning: false, groups: [group('Claude', 90), group('caffeinate', 120)] } }));
  check(html.includes('Veille retenue par Claude, caffeinate'), 'popup : une ligne compacte nomme les apps');
  html = plain(menubar('sleepStrip')({ sleep: { warning: true, groups: [group('Claude', 90)] } }));
  check(html.includes('le Mac ne dort plus, même capot fermé') && !html.includes('Claude'), 'popup : l’avertissement prime');
}

process.stdout.write(`\n${failures ? '\x1b[31m' : '\x1b[32m'}${checks} vérifications, ${failures} échec(s)\x1b[0m\n\n`);
process.exit(failures ? 1 : 0);
