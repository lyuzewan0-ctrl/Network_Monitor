import 'dart:async';
import 'dart:typed_data';

import 'package:fl_clash/common/common.dart';
import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/models/models.dart';
import 'package:fl_clash/providers/providers.dart';
import 'package:fl_clash/ui/icons/icons.dart';
import 'package:fl_clash/widgets/widgets.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'package:intl/date_symbol_data_local.dart';
import 'package:intl/intl.dart' show DateFormat, NumberFormat;

import 'monitor_api.dart';

part 'monitor_optimize.dart';
part 'monitor_sources.dart';

String _number(Object? n, [String suffix = '']) =>
    n is num && n.isFinite ? '${NumberFormat('0.0').format(n)}$suffix' : '—';
String _rate(Data r) => r['failureRate'] is num && (r['samples'] ?? 0) > 0
    ? _number(100 * (1 - (r['failureRate'] as num)), '%')
    : '—';
final _formats = <String, DateFormat>{};
DateFormat _localDate(String locale) {
  unawaited(initializeDateFormatting());
  return DateFormat.yMd(locale).add_Hm();
}

String _date(Object? t) => t is int && t > 0
    ? _formats
          .putIfAbsent(
            currentAppLocalizations.localeName,
            () => _localDate(currentAppLocalizations.localeName),
          )
          .format(DateTime.fromMillisecondsSinceEpoch(t))
    : '—';
String _statusLabel(BuildContext context, Object? value) {
  final l = context.appLocalizations;
  return switch (value) {
    'unconfigured' => l.nmUnconfigured,
    'pending' => l.nmPending,
    'refreshing' => l.nmUpdating,
    'verified' => l.nmVerified,
    'snapshot_retained' => l.nmRetained,
    'write_failed' => l.nmWriteFailed,
    'update_failed' => l.nmFailedUpdate,
    'rotation' || 'rotate' => l.nmRotation,
    'early_rotation' => l.nmEarlyRotation,
    'quality_rotation' => l.nmQualityRotation,
    'initialize' => l.nmInitialize,
    'completed' || 'success' => l.nmCompleted,
    'running' => l.nmRunning,
    'deferred' => l.nmDeferred,
    'applied' => l.nmAppliedState,
    'stopped' => l.nmStopped,
    'failed' => l.nmError,
    'front_screen' => l.nmScreen,
    'back_screen' => l.nmExitScreen,
    'steady' => l.nmSteady,
    _ => display(value),
  };
}

String _metrics(BuildContext context, Data r) {
  final l = context.appLocalizations;
  return '${l.nmRisk} ${_number(r['riskScore'])}   ·   ${l.nmRate} ${_rate(r)}   ·   ↓ ${_number(r['speed'], ' Mbps')}';
}

Future<bool> _confirm(String title, String message) async =>
    true ==
    await dialogs.showMessage(
      title: title,
      message: TextSpan(text: message),
      confirmText: title,
    );

Widget _line(String title, Object? value) =>
    ListItem(title: Text(title), trailing: Text(display(value)));
Widget _hint(BuildContext context, String text) => Padding(
  padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 4),
  child: Text(
    text,
    style: AppTextStyle.footnote
        .of(context)
        .copyWith(color: context.colorScheme.onSurface.opacity80),
  ),
);
Widget _items(BuildContext context, List<Widget> items, {Key? key}) =>
    PrismListView(
      key: key,
      padding: EdgeInsets.fromLTRB(
        16,
        context.contentTopPadding,
        16,
        28 + context.bottomInset,
      ),
      itemCount: items.length,
      gap: 12,
      itemBuilder: (_, i) => items[i],
    );

class _Panel extends StatelessWidget {
  const _Panel(this.title, this.items, {this.busy = false});
  final String title;
  final List<Widget> items;
  final bool busy;
  @override
  Widget build(BuildContext context) => Scaffold(
    title: title,
    isLoading: busy,
    body: Builder(
      builder: (c) => AbsorbPointer(absorbing: busy, child: _items(c, items)),
    ),
  );
}

IconButtonData monitorOptimizeAction(BuildContext context) => IconButtonData(
  glyph: AppGlyphs.radar,
  tooltip: context.appLocalizations.nmOptimize,
  onPressed: () =>
      showNestedSheet<void>(context, builder: (_) => const MonitorOptimize()),
);

class MonitorOptimizeButton extends StatelessWidget {
  const MonitorOptimizeButton({super.key});
  @override
  Widget build(BuildContext context) => TonalButton(
    glyph: AppGlyphs.radar,
    size: TonalButtonSize.bar,
    label: context.appLocalizations.nmOptimize,
    onPressed: () =>
        showNestedSheet<void>(context, builder: (_) => const MonitorOptimize()),
  );
}

class MonitorSettingsItem extends StatelessWidget {
  const MonitorSettingsItem({super.key});
  @override
  Widget build(BuildContext context) => ListItem.open(
    leading: const GlyphIcon(AppGlyphs.radar),
    title: Text(context.appLocalizations.nmSettings),
    builder: (_) => const MonitorSources(),
  );
}

final _monitorIndex = Provider.autoDispose<RouteIndex>((ref) {
  final current = readOnlyMonitor ? null : ref.watch(currentProfileProvider);
  final api = ref.watch(monitorApiProvider);
  final routes = <Data>[];
  final aliases = <Data>[];
  for (final chain in [false, true]) {
    final url = current?.url ?? '';
    final generated = matchesPublication(url, api.publicationPort, chain);
    if (matchesPublication(url, api.publicationPort, !chain)) continue;
    routes.addAll(ref.watch(monitorReport((chain, '24h'))).value ?? []);
    if (generated) {
      final state = ref
          .watch(monitorRead('${recipe(chain)}export-state'))
          .value;
      aliases.addAll(rows(state?['publishedPaths']));
    }
  }
  return RouteIndex(routes, aliases);
});

class MonitorProxyMetrics extends ConsumerWidget {
  const MonitorProxyMetrics({super.key, required this.proxy});
  final Proxy proxy;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (GroupTypeExtension.getGroupType(proxy.type) != null ||
        ref.watch(shownPageLabelProvider) != PageLabel.proxies) {
      return const SizedBox.shrink();
    }
    final match = ref.watch(
      _monitorIndex.select((index) => index.find(proxy.name)),
    );
    if (match == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 2),
      child: FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Text(
          _metrics(context, match),
          style: AppTextStyle.caption1.of(context),
        ),
      ),
    );
  }
}

String? selectedRoute(Profile? profile, List<Group> groups) {
  if (profile == null) return null;
  var name = profile.currentGroupName;
  if (name == null || groups.getGroup(name) == null) {
    final shown = groups.where((g) => g.hidden != true);
    if (shown.length != 1) return null;
    name = shown.first.name;
  }
  final visited = <String>{};
  while (name != null && name.isNotEmpty && visited.add(name)) {
    final group = groups.getGroup(name);
    if (group == null) return name;
    final next = group.getCurrentSelectedName(profile.selectedMap[name] ?? '');
    if (!group.all.any((p) => p.name == next)) return null;
    name = next;
  }
  return null;
}

class MonitorDashboardShell extends ConsumerWidget {
  const MonitorDashboardShell({
    super.key,
    required this.enabled,
    required this.child,
  });
  final bool enabled;
  final Widget child;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!enabled || ref.watch(shownPageLabelProvider) != PageLabel.dashboard) {
      return child;
    }
    final name = readOnlyMonitor
        ? null
        : selectedRoute(
            ref.watch(currentProfileProvider),
            ref.watch(groupsProvider),
          );
    final row = name == null ? null : ref.watch(_monitorIndex).find(name);
    final l = context.appLocalizations;
    final targets = monitorConnectivity
        ? rows(ref.watch(monitorRead('connectivity')).value?['targets'])
        : const <Data>[];
    if (row == null && targets.isEmpty) return child;
    final ok = targets
        .where((t) => t['up'] == true && t['stale'] != true)
        .length;
    final label = targets.every((t) => t['stale'] == true)
        ? l.nmStale
        : '$ok / ${targets.length}';
    return Column(
      children: [
        Expanded(child: child),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 20, 12),
          child: Card(
            onPressed: () => ref
                .read(currentPageLabelProvider.notifier)
                .toPage(PageLabel.networkMonitor),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            child: Row(
              spacing: 14,
              children: [
                const GlyphIcon(AppGlyphs.radar),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '${l.nmCurrent}   ${display(name)}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyle.headline.of(context),
                      ),
                      Text(
                        row == null
                            ? l.nmNoMatch
                            : '${_metrics(context, row)}   ·   ${l.nmExit} ${display(row['ip'])}   ·   ${l.nmReputation} ${display(row['reputation'])}',
                        style: AppTextStyle.footnote.of(context),
                      ),
                    ],
                  ),
                ),
                if (monitorConnectivity && targets.isNotEmpty)
                  Text(
                    '${l.nmSystem}\n$label',
                    style: AppTextStyle.footnote.of(context),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

String _networkStatus(BuildContext context, Data item) {
  final l = context.appLocalizations;
  if (item['stale'] == true) return l.nmStale;
  final status = switch (item['status']) {
    'up' => l.nmReachable,
    'down' => l.nmUnreachable,
    'pending' => l.nmRetrying,
    'waiting' => l.nmWaiting,
    _ => l.nmUnknown,
  };
  return item['ping'] is num
      ? '$status  ·  ${_number(item['ping'], ' ms')}'
      : status;
}

class _Trend extends ConsumerWidget {
  const _Trend(this.target);
  final Data target;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final data = ref
        .watch(monitorRead('connectivity?id=${target['id']}'))
        .value;
    final points = rows(data?['history']).take(32).toList().reversed.toList();
    if (points.isEmpty) return const SizedBox.shrink();
    final peak = points.fold<num>(
      1,
      (p, r) => r['ping'] is num && r['ping'] > p ? r['ping'] as num : p,
    );
    return SizedBox(
      width: 95,
      child: Semantics(
        label:
            '${context.appLocalizations.nmTrend} · ${display(target['name'])}',
        child: Row(
          mainAxisAlignment: MainAxisAlignment.end,
          crossAxisAlignment: CrossAxisAlignment.end,
          spacing: 1,
          children: [
            for (final point in points)
              Container(
                width: 2,
                height: point['ping'] is num
                    ? (4 + 28 * (point['ping'] as num) / peak)
                          .clamp(3, 32)
                          .toDouble()
                    : 3,
                color: switch (point['up']) {
                  false => context.colorScheme.error,
                  true => context.colorScheme.primary,
                  _ => context.colorScheme.onSurfaceVariant.opacity38,
                },
              ),
          ],
        ),
      ),
    );
  }
}

enum _MonitorTab { ordinary, chain, system, history }

class NetworkMonitorView extends ConsumerStatefulWidget {
  const NetworkMonitorView({super.key});
  @override
  ConsumerState<NetworkMonitorView> createState() => _MonitorViewState();
}

class _MonitorViewState extends ConsumerState<NetworkMonitorView> {
  _MonitorTab tab = _MonitorTab.ordinary;
  String window = '24h';
  String query = '';
  @override
  Widget build(BuildContext context) {
    final l = context.appLocalizations;
    final canRead =
        ref.watch(shownPageLabelProvider) == PageLabel.networkMonitor;
    final routes = tab == _MonitorTab.ordinary || tab == _MonitorTab.chain;
    final systemTab = monitorConnectivity && tab == _MonitorTab.system;
    final report = canRead && routes
        ? ref.watch(monitorReport((tab == _MonitorTab.chain, window)))
        : null;
    final other = canRead && !routes
        ? ref.watch(monitorRead(systemTab ? 'connectivity' : 'history'))
        : null;
    final data = other?.value;
    final list = switch (tab) {
      _MonitorTab.ordinary || _MonitorTab.chain =>
        (report?.value ?? <Data>[])
            .where(
              (r) => [
                r['name'],
                r['area'],
                r['ip'],
              ].join(' ').toLowerCase().contains(query.toLowerCase()),
            )
            .toList(),
      _MonitorTab.system => rows(data?['targets']),
      _MonitorTab.history => [
        ...rows(object(data?['rotation'])['logs']),
        ...rows(object(data?['chain'])['logs'])
            .map((r) => {...r, 'chain': true}),
      ]..sort((a, b) => (b['at'] as num).compareTo(a['at'] as num)),
    };
    final loading = report?.isLoading ?? other?.isLoading ?? false;
    final error = report?.hasError ?? other?.hasError ?? false;
    final eligible = list.where((r) => r['rankingEligible'] == true).length;
    final verified = list.where((r) => r['ip'] != null).length;
    return Scaffold(
      title: l.networkMonitor,
      isLoading: loading,
      searchState: routes
          ? AppBarSearchState(
              query: query,
              onSearch: (v) => setState(() => query = v.trim()),
            )
          : null,
      titleMenuItems: [
        if (routes && !readOnlyMonitor && !ref.watch(monitorApiProvider).preview)
          PopupMenuItem(
            glyph: AppGlyphs.settings,
            label: l.nmManagePool,
            onPressed: () {
              final port = ref.read(monitorApiProvider).port;
              final route = tab == _MonitorTab.chain ? '/chain' : '/';
              unawaited(dialogs.openUrl('http://127.0.0.1:$port$route?pool=1'));
            },
          ),
      ],
      iconActions: [
        if (MediaQuery.sizeOf(context).width < 760)
          monitorOptimizeAction(context),
        IconButtonData(
          glyph: AppGlyphs.sync,
          tooltip: l.update,
          onPressed: () => ref.invalidate(monitorRead),
        ),
        IconButtonData(
          glyph: AppGlyphs.settings,
          tooltip: l.nmSettings,
          onPressed: () => showNestedSheet<void>(
            context,
            builder: (_) => const MonitorSources(),
          ),
        ),
      ],
      actions: MediaQuery.sizeOf(context).width < 760
          ? null
          : const [MonitorOptimizeButton()],
      body: Builder(
        builder: (c) => Padding(
          padding: EdgeInsets.fromLTRB(16, c.contentTopPadding, 16, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SegmentedControl<_MonitorTab>(
                segments: [
                  (_MonitorTab.ordinary, l.nmOrdinary),
                  (_MonitorTab.chain, l.nmChain),
                  if (monitorConnectivity) (_MonitorTab.system, l.nmSystem),
                  (_MonitorTab.history, l.nmHistory),
                ],
                value: tab,
                onChanged: (value) => setState(() {
                  tab = value;
                  query = '';
                }),
              ),
              const SizedBox(height: 12),
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                runSpacing: 6,
                spacing: 8,
                children: [
                  if (routes)
                    SizedBox(
                      width: 194,
                      child: SegmentedControl<String>(
                        segments: const [
                          ('6h', '6h'),
                          ('24h', '24h'),
                          ('1week', '7d'),
                        ],
                        value: window,
                        onChanged: (v) => setState(() => window = v),
                      ),
                    ),
                  if (readOnlyMonitor) _hint(c, l.nmReadOnly),
                ],
              ),
              _hint(
                c,
                [
                  if (routes) ...[
                    '${l.nmMonitoring} ${list.length}',
                    '${l.nmEligible} $eligible',
                    '${l.nmVerified} $verified',
                  ] else if (systemTab) ...[
                    l.nmSystem,
                    _date(data?['at']),
                    if (data?['stale'] == true) l.nmStale,
                  ] else
                    '${l.nmHistory} · ${list.length}',
                  if (error) l.nmUnavailable,
                ].join('    ·    '),
              ),
              Expanded(
                child: list.isEmpty
                    ? Center(
                        child: Text(
                          loading
                              ? l.nmLoading
                              : error
                              ? l.nmUnavailable
                              : l.nmEmpty,
                        ),
                      )
                    : PrismListView(
                        key: ValueKey((tab, window, query)),
                        padding: const EdgeInsets.only(bottom: 24),
                        gap: 8,
                        itemCount: list.length,
                        itemBuilder: (c, i) {
                          final r = list[i];
                          if (tab == _MonitorTab.history) {
                            return Card(
                              child: ListItem(
                                title: Text(
                                  "${r['chain'] == true ? l.nmChain : l.nmOrdinary} · ${_statusLabel(context, r['kind'])}",
                                ),
                                subtitle: Text(_date(r['at'])),
                                trailing: Text(
                                  _statusLabel(
                                    context,
                                    r['status'] ?? r['phase'],
                                  ),
                                ),
                              ),
                            );
                          }
                          if (systemTab) {
                            return Card(
                              onPressed: () => showNestedSheet<void>(
                                context,
                                builder: (_) => _NetworkHistory(r),
                              ),
                              child: ListItem(
                                title: Text(
                                  display(r['name']),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                subtitle: Text(_networkStatus(c, r)),
                                trailing: _Trend(r),
                              ),
                            );
                          }
                          return _RouteCard(r);
                        },
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _NetworkHistory extends ConsumerWidget {
  const _NetworkHistory(this.target);
  final Data target;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final result = ref.watch(monitorRead('connectivity?id=${target['id']}'));
    return _Panel(display(target['name']), [
      if (result.hasError) Text(context.appLocalizations.nmUnavailable),
      for (final item in rows(result.value?['history']))
        _line(_date(item['at']), _networkStatus(context, item)),
    ], busy: result.isLoading);
  }
}

class _RouteCard extends StatelessWidget {
  const _RouteCard(this.row);
  final Data row;
  @override
  Widget build(BuildContext context) {
    final l = context.appLocalizations;
    return Card(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
      onPressed: () =>
          showNestedSheet<void>(context, builder: (_) => _Detail(row)),
      child: Row(
        spacing: 12,
        children: [
          GlyphIcon(
            row['ip'] == null ? AppGlyphs.radar : AppGlyphs.checkCircle,
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              spacing: 4,
              children: [
                Text(
                  display(row['name']),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyle.headline.of(context),
                ),
                Text(
                  _metrics(context, row),
                  style: AppTextStyle.footnote.of(context),
                ),
              ],
            ),
          ),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            spacing: 4,
            children: [
              Text(
                _number(row['p95'], ' ms'),
                style: AppTextStyle.subheadline.of(context),
              ),
              Text(
                row['rankingEligible'] == true ? l.nmEligible : l.nmObserving,
                style: AppTextStyle.caption1
                    .of(context)
                    .copyWith(color: context.colorScheme.primary),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _Detail extends ConsumerWidget {
  const _Detail(this.row);
  final Data row;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.appLocalizations;
    final ordinary = row['chain'] != true;
    final history = ordinary
        ? ref
              .watch(
                monitorRead(
                  'node-history?key=${Uri.encodeQueryComponent(row['key'] as String)}',
                ),
              )
              .value
        : null;
    final profile = readOnlyMonitor ? null : ref.watch(currentProfileProvider);
    final index = profile == null ? null : ref.watch(_monitorIndex);
    final groups = profile == null
        ? const <Group>[]
        : ref.watch(groupsProvider);
    return _Panel(l.nmInspect, [
      Text(display(row['name']), style: AppTextStyle.title3.of(context)),
      generateSection(
        items: [
          _line(l.nmRisk, _number(row['riskScore'])),
          _line(l.nmRate, _rate(row)),
          _line('P95', _number(row['p95'], ' ms')),
          _line(l.nmSpeed, _number(row['speed'], ' Mbps')),
          _line(l.nmSample, row['samples']),
          _line(l.nmExit, row['ip']),
          _line(l.nmReputation, row['reputation']),
        ],
      ),
      for (final g in groups.where(
        (g) => g.type == GroupType.Selector && g.hidden != true,
      ))
        for (final p in g.all)
          if (index?.find(p.name)?['key'] == row['key'] &&
              GroupTypeExtension.getGroupType(p.type) == null)
            TonalButton(
              label: '${l.nmPick} · ${display(g.name)}',
              onPressed: () async {
                if (!await _confirm(l.nmPick, display(p.name)) ||
                    !context.mounted) {
                  return;
                }
                final latest = ref.read(groupsProvider).getGroup(g.name);
                if (ref.read(currentProfileProvider)?.id != profile?.id ||
                    latest?.type != GroupType.Selector ||
                    latest?.hidden == true ||
                    latest?.all.any((v) => v.name == p.name) != true) {
                  return;
                }
                try {
                  final api = ref.read(proxiesActionProvider.notifier);
                  await api.changeProxy(groupName: g.name, proxyName: p.name);
                  await api.updateGroups();
                  if (context.mounted) {
                    dialogs.showBanner(
                      ref.read(selectedProxyNameProvider(g.name)) == p.name
                          ? l.nmDone
                          : l.nmFailed,
                    );
                  }
                } catch (_) {
                  dialogs.showBanner(l.nmFailed);
                }
              },
            ),
      if (history != null)
        generateSection(
          title: l.nmHistory,
          items: [
            for (final sample in rows(history['samples']).take(20))
              _line(
                _date(sample['detected_at']),
                sample['latency'] == null
                    ? sample['kind']
                    : _number(sample['latency'], ' ms'),
              ),
          ],
        ),
    ]);
  }
}
