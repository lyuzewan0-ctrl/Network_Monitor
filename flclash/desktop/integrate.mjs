import {readFileSync, writeFileSync, copyFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(process.argv[2] || 'diagnostics/flclash-upstream');
const edits = new Map();
function insert(relative, before, replacement) {
  const file = path.join(root, relative);
  const source = edits.get(file) ?? readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  if (source.includes(replacement)) return;
  if (source.split(before).length !== 2) throw Error('上游接口已变更，请复核 ' + relative);
  edits.set(file, source.replace(before, () => replacement));
}

insert('lib/enum/enum.dart', '  dns,\n  usage,\n}', '  dns,\n  usage,\n  networkMonitor,\n}');
insert('lib/common/l10n_labels.dart', '      PageLabel.usage => appLocalizations.trafficUsage,',
  '      PageLabel.usage => appLocalizations.trafficUsage,\n      PageLabel.networkMonitor => appLocalizations.networkMonitor,');
const nav = 'lib/views/navigation.dart';
const navTest = 'test/views/navigation_test.dart';
insert(navTest, "import 'package:fl_clash/enum/enum.dart';",
  "import 'package:fl_clash/common/system.dart';\nimport 'package:fl_clash/enum/enum.dart';");
for (const previous of ['requests', 'profiles']) {
  const anchor = '      PageLabel.' + previous + ',\n      PageLabel.logs,';
  insert(navTest, anchor, '      PageLabel.' + previous +
    ',\n      if (system.isWindows) PageLabel.networkMonitor,\n      PageLabel.logs,');
}
insert(nav, "import 'package:fl_clash/common/app_ports.dart';",
  "import 'package:fl_clash/common/app_ports.dart';\nimport 'package:fl_clash/common/system.dart';");
insert(nav, "import 'package:fl_clash/views/profiles/edit.dart';",
  "import 'package:fl_clash/views/network_monitor.dart';\nimport 'package:fl_clash/views/profiles/edit.dart';");
insert(nav, '      if (!capturing) requests,', [
  '      if (!capturing) requests,',
  '      if (system.isWindows)',
  '        NavigationItem(',
  '          glyph: AppGlyphs.radar,',
  '          label: PageLabel.networkMonitor,',
  '          builder: (_) => const NetworkMonitorView(),',
  '          modes: [NavigationItemMode.desktop],',
  '        ),',
].join('\n'));
const translations = {
  zh: ['线路监控', '无法启动监控面板，请检查 WebView2 和组件文件。'],
  en: ['Monitor', 'Could not start the monitor. Check WebView2 and the app files.'],
  ja: ['回線監視', 'モニターを起動できません。WebView2 とアプリのファイルを確認してください。'],
  fr: ['Suivi', 'Impossible de lancer le suivi. Vérifiez WebView2 et les fichiers de l’application.'],
  es: ['Monitor', 'No se pudo iniciar el monitor. Comprueba WebView2 y los archivos de la aplicación.'],
  ko: ['회선 모니터', '모니터를 시작할 수 없습니다. WebView2와 앱 파일을 확인하세요.'],
  ru: ['Монитор', 'Не удалось запустить монитор. Проверьте WebView2 и файлы приложения.'],
};
for (const [locale, [title, error]] of Object.entries(translations)) {
  const file = 'arb/intl_' + locale + '.arb';
  const anchor = '  "dashboard":';
  insert(file, anchor, '  "networkMonitor": ' + JSON.stringify(title) +
    ',\n  "monitorStartFailed": ' + JSON.stringify(error) + ',\n' + anchor);
}
for (const [file, text] of edits) writeFileSync(file, text);
for (const [from, to] of [['network_monitor.dart','lib/views/'], ['monitor_test.dart','test/']]) {
  copyFileSync(fileURLToPath(new URL(from, import.meta.url)), path.join(root, to, from));
}
console.log('FlClash desktop overlay applied · ' + edits.size + ' upstream files updated');
