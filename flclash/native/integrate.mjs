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

const dir = path.dirname(fileURLToPath(import.meta.url));
const labels = readFileSync(path.join(dir,'labels.txt'),'utf8').trim().split(/\r?\n/).map(row=>row.split('|'));
for (const [i,lang] of ['zh','en','ja','fr','es','ko','ru'].entries()) {
  const file = path.join(root,'arb/intl_'+lang+'.arb');
  const raw = readFileSync(file,'utf8').replaceAll('\r\n','\n');
  const anchor = '  "dashboard":';
  if (raw.split(anchor).length!==2) throw Error('Missing arb anchor');
  const clean = raw.replace(/^  "(?:networkMonitor|monitorStartFailed|nm[A-Z]\w*)": .*,\n/gm,'');
  const messages = labels.map(([key,...values]) => '  "'+(key==='Monitor'?'networkMonitor':'nm'+key)+'": '+JSON.stringify(values[i]||values[1])+',\n').join('');
  const updated = clean.replace(anchor,()=>messages+anchor);
  JSON.parse(updated);
  if (raw!==updated) edits.set(file,updated);
}
const views = ['profiles/profiles','dashboard/dashboard','tools','proxies/card'].map(name=>'lib/views/'+name+'.dart');
for (const file of views) insert(file,"import 'package:fl_clash/widgets/widgets.dart';",
  "import 'package:fl_clash/views/network_monitor.dart';\nimport 'package:fl_clash/widgets/widgets.dart';");
const [profiles,dashboard,tools,card]=views;
const iconTest='test/widgets/filled_prefix_icons_test.dart';
insert(iconTest,"import 'package:fl_clash/enum/enum.dart';","import 'package:fl_clash/common/system.dart';\nimport 'package:fl_clash/enum/enum.dart';");
for (const [oldValue,newValue] of [['[4, 6, 3]','[4, system.isWindows ? 7 : 6, 3]'],['[3, 5, 3]','[3, system.isWindows ? 6 : 5, 3]'],['[4, 6]','[4, system.isWindows ? 7 : 6]']]) {
  const anchor = oldValue.startsWith('[4')?'expectVariedGlyphSections('+oldValue+');':'        '+oldValue+',';
  insert(iconTest,anchor,anchor.replace(oldValue,newValue));
}
const actions='lib/providers/actions/profiles.dart';
insert(actions,'  Future<void> saveContent(Profile profile, Uint8List bytes) async {',
  '  Future<void> saveContent(\n    Profile profile,\n    Uint8List bytes, {\n    void Function()? beforeWrite,\n  }) async {');
insert(actions,'      onWrite: () => keys.stopKeys([profile.updatingKey]),',
  '      onWrite: () {\n        beforeWrite?.call();\n        keys.stopKeys([profile.updatingKey]);\n      },');
if (!readFileSync(path.join(root,profiles),'utf8').includes('MonitorOptimizeButton()')) insert(profiles,'          actions: state.profiles.isEmpty || picker\n              ? null\n              : [',
  '          actions: picker\n              ? null\n              : [\n                  if (system.isWindows) const MonitorOptimizeButton(),\n                  if (state.profiles.isNotEmpty)');
insert(profiles,'          iconActions: picker ? const [] : _buildActions(state.profiles),',
  '          iconActions: picker ? const [] : _buildActions(state.profiles),\n          titleMenuItems: [\n            if (!picker && system.isWindows && MediaQuery.sizeOf(context).width < 760)\n              PopupMenuItem(\n                glyph: AppGlyphs.radar,\n                label: appLocalizations.nmOptimize,\n                onPressed: () => showNestedSheet<void>(context, builder: (_) => const MonitorOptimize()),\n              ),\n          ],');
insert(profiles,'                  if (system.isWindows) const MonitorOptimizeButton(),',
  '                  if (system.isWindows && MediaQuery.sizeOf(context).width >= 760)\n                    const MonitorOptimizeButton(),');
insert(tools,'        const _ThemeItem(),','        const _ThemeItem(),\n        if (system.isWindows) const MonitorSettingsItem(),');
insert(dashboard,'      body: LayoutBuilder(','      body: MonitorDashboardShell(\n        enabled: system.isWindows && !editing,\n        child: LayoutBuilder(');
insert(dashboard,'        },\n      ),\n    );\n  }\n}\n\nEdgeInsetsDirectional',
  '        },\n      ),\n      ),\n    );\n  }\n}\n\nEdgeInsetsDirectional');
insert(card,'                details,','                details,\n                if (system.isWindows) MonitorProxyMetrics(proxy: proxy),');
insert('lib/views/proxies/common.dart','      16 +\n      measure.textHeight(AppTextStyle.subheadline)',
  '      16 +\n      (system.isWindows ? measure.textHeight(AppTextStyle.caption1) + 2 : 0) +\n      measure.textHeight(AppTextStyle.subheadline)');
for(const [file,content] of edits) writeFileSync(file,content);
for(const name of ['network_monitor','monitor_api','monitor_optimize','monitor_sources']) {
  copyFileSync(path.join(dir,name+'.dart'),path.join(root,'lib/views',name+'.dart'));
}
for(const [from,to] of [['monitor_test.dart','test/monitor_test.dart'],['preview.dart','lib/monitor_preview.dart']]) {
  copyFileSync(path.join(dir,from),path.join(root,to));
}
const oldSmoke=path.join(root,'lib/monitor_smoke.dart');
if (readFileSyncSafe(oldSmoke)?.includes('MonitorPanel(')) writeFileSync(oldSmoke,"export 'monitor_preview.dart' show main;\n");
function readFileSyncSafe(file) {
  try { return readFileSync(file,'utf8'); } catch(error) { if (error.code!=='ENOENT') throw error; }
}
console.log('Native v3 overlay · '+edits.size+' upstream files updated');
