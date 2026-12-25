import 'dart:io';
import 'dart:ui' as ui;

import 'package:fl_clash/views/proxies/card.dart';
import 'package:fl_clash/views/proxies/common.dart';
import 'package:flutter/rendering.dart';

import 'package:fl_clash/common/common.dart';
import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/l10n/l10n.dart';
import 'package:fl_clash/manager/theme_manager.dart';
import 'package:fl_clash/models/models.dart';
import 'package:fl_clash/pages/home.dart';
import 'package:fl_clash/providers/providers.dart';
import 'package:fl_clash/state.dart';
import 'package:fl_clash/views/navigation.dart';
import 'package:fl_clash/views/monitor_api.dart';
import 'package:fl_clash/views/network_monitor.dart';
import 'package:fl_clash/widgets/widgets.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:rust_api/rust_api.dart';
import 'package:rust_api/window.dart';

Future<void> main(List<String> args) async {
  if (!const bool.fromEnvironment('SAFE_MODE')) exit(10);
  final gallery = args.contains('--gallery');
  final boundary = GlobalKey();
  final smoke = args.contains('--smoke') || gallery;
  if (smoke) {
    FlutterError.onError = (details) => exit(11);
  }
  WidgetsFlutterBinding.ensureInitialized();
  await RustLib.init();
  await desktopWindow.ensureInitialized();
  await desktopWindow.setPreventClose(false);
  await desktopWindow.setTitleBarStyle(TitleBarStyle.normal);
  final work =
      (await desktopWindow.getPrimaryDisplay())?.workArea ??
      const Rect.fromLTWH(0, 0, 1280, 800);
  final size = gallery
      ? const Size(1140, 800)
      : Size(
          (work.width * .94).clamp(680, 1490).toDouble(),
          (work.height * .94).clamp(440, 1080).toDouble(),
        );
  await desktopWindow.setBounds(
    size: size,
    position: work.center - size.center(Offset.zero),
  );
  await desktopWindow.setMinimumSize(const Size(670, 440));
  final requested = args.contains('--en')
      ? const Locale('en')
      : args.contains('--zh-CN')
      ? const Locale('zh')
      : WidgetsBinding.instance.platformDispatcher.locale;
  final locale = basicLocaleListResolution([
    requested,
  ], AppLocalizations.supportedLocales);
  loadAppLocalizations(locale);
  final items = navigation.getItems(hasProxies: true);
  final container = ProviderContainer(
    overrides: [
      if (gallery) monitorApiProvider.overrideWithValue(_Samples()),
      navigationItemsStateProvider.overrideWithValue(
        NavigationItemsState(
          value: [
            for (final item in items)
              if ([
                PageLabel.networkMonitor,
                PageLabel.dashboard,
                PageLabel.proxies,
                PageLabel.profiles,
                PageLabel.tools,
              ].contains(item.label))
                item.copyWith(
                  builder: (_) => switch (item.label) {
                    PageLabel.tools => const MonitorSources(),
                    PageLabel.profiles => const MonitorOptimize(),
                    PageLabel.dashboard => const _PreviewDashboard(),
                    PageLabel.proxies => const _PreviewProxies(),
                    _ => const NetworkMonitorView(),
                  },
                ),
          ],
        ),
      ),
    ],
  );
  globalState.container = container;
  container.read(viewSizeProvider.notifier).value = size;
  container
      .read(currentPageLabelProvider.notifier)
      .toPage(PageLabel.networkMonitor);
  if (!smoke) await desktopWindow.show();
  runApp(
    UncontrolledProviderScope(
      container: container,
      child: RepaintBoundary(
        key: boundary,
        child: Consumer(
          builder: (context, ref, _) => PrismApp(
            theme: watchAppTheme(ref, Brightness.light),
            darkTheme: watchAppTheme(ref, Brightness.dark),
            title: 'FlClash Monitor · ${currentAppLocalizations.nmReadOnly}',
            locale: locale,
            debugShowCheckedModeBanner: false,
            navigatorKey: globalState.navigatorKey,
            localizationsDelegates: const [
              appLocalizationsDelegate,
              AppUiLocalizations.delegate,
              GlobalWidgetsLocalizations.delegate,
            ],
            supportedLocales: AppLocalizations.supportedLocales,
            builder: (_, child) => ThemeManager(child: child!),
            home: const HomePage(),
          ),
        ),
      ),
    ),
  );
  await WidgetsBinding.instance.endOfFrame;
  if (gallery) {
    for (final page in [
      PageLabel.networkMonitor,
      PageLabel.profiles,
      PageLabel.proxies,
    ]) {
      container.read(currentPageLabelProvider.notifier).toPage(page);
      await Future<void>.delayed(const Duration(milliseconds: 1800));
      await WidgetsBinding.instance.endOfFrame;
      final box =
          boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
      final image = await box.toImage();
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      await File('sample-${page.name}.png')
          .writeAsBytes(bytes!.buffer.asUint8List());
      image.dispose();
    }
    exit(0);
  }
  if (smoke) {
    try {
      final api = container.read(monitorApiProvider);
      await Future.wait([
        for (final chain in [false, true]) api.state(chain),
        api.call('subscriptions/status'),
        if (monitorConnectivity) api.call('connectivity'),
        api.call('history'),
      ]);
      for (final page in [
        PageLabel.networkMonitor,
        PageLabel.proxies,
        PageLabel.profiles,
        PageLabel.tools,
        PageLabel.dashboard,
      ]) {
        container.read(currentPageLabelProvider.notifier).toPage(page);
        await Future<void>.delayed(const Duration(milliseconds: 900));
        if (container.read(shownPageLabelProvider) != page) exit(12);
        if (page == PageLabel.networkMonitor || page == PageLabel.proxies) {
          final sub = container.listen(
            monitorReport((page == PageLabel.proxies, '24h')),
            (_, _) {},
          );
          await container.read(
            monitorReport((page == PageLabel.proxies, '24h')).future,
          );
          await WidgetsBinding.instance.endOfFrame;
          sub.close();
        }
      }
      exit(0);
    } catch (_) {
      exit(13);
    }
  }
  await desktopWindow.focus();
}

class _PreviewDashboard extends ConsumerWidget {
  const _PreviewDashboard();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.appLocalizations;
    final visible = ref.watch(shownPageLabelProvider) == PageLabel.dashboard;
    return Scaffold(
      title: '${l.dashboard} · ${l.nmReadOnly}',
      body: Builder(
        builder: (c) => ListView(
          padding: EdgeInsets.fromLTRB(16, c.contentTopPadding, 16, 24),
          children: [
            if (visible)
              for (final chain in [false, true])
                Consumer(
                  builder: (context, ref, _) {
                    final report = ref.watch(monitorReport((chain, '24h')));
                    final routes = report.value ?? [];
                    final ranked = routes
                        .where((r) => r['rankingEligible'] == true)
                        .length;
                    final verified = routes
                        .where((r) => r['ip'] != null)
                        .length;
                    return Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Card(
                        child: ListItem(
                          title: Text(
                            '${chain ? l.nmChain : l.nmOrdinary} · 24h',
                          ),
                          subtitle: Text(
                            report.hasError
                                ? l.nmUnavailable
                                : report.isLoading
                                ? l.nmLoading
                                : '${l.nmMonitoring} ${routes.length}   ·   ${l.nmEligible} $ranked   ·   ${l.nmVerified} $verified',
                          ),
                        ),
                      ),
                    );
                  },
                ),
            TonalButton(
              label: l.networkMonitor,
              onPressed: () => ref
                  .read(currentPageLabelProvider.notifier)
                  .toPage(PageLabel.networkMonitor),
            ),
          ],
        ),
      ),
    );
  }
}

class _PreviewProxies extends ConsumerWidget {
  const _PreviewProxies();
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = context.appLocalizations;
    final result = ref.watch(monitorReport((false, '24h')));
    final list = result.value ?? [];
    return Scaffold(
      title: '${l.proxies} · ${l.nmReadOnly}',
      body: Builder(
        builder: (c) => list.isEmpty
            ? Center(child: Text(result.isLoading ? l.nmLoading : l.nmEmpty))
            : GridView.builder(
                padding: EdgeInsets.fromLTRB(16, c.contentTopPadding, 16, 24),
                gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(
                  maxCrossAxisExtent: 340,
                  mainAxisExtent: getItemHeight(ProxyCardType.standard),
                  crossAxisSpacing: 10,
                  mainAxisSpacing: 10,
                ),
                itemCount: list.length,
                itemBuilder: (_, i) => ExcludeFocus(
                  child: IgnorePointer(
                    child: ProxyCard(
                      groupName: '',
                      testUrl: null,
                      groupType: GroupType.Selector,
                      type: ProxyCardType.standard,
                      proxy: Proxy(
                        name: display(list[i]['name']),
                        type: display(list[i]['area'] ?? l.nmOrdinary),
                      ),
                    ),
                  ),
                ),
              ),
      ),
    );
  }
}

class _Samples extends MonitorApi {
  _Samples() : super(1, 2, preview: true);
  @override
  Future<Data> call(String endpoint, [Data? body]) async {
    if (body != null) throw const MonitorFailure();
    if (endpoint.endsWith('export-state')) {
      return {
        'target': 'concord',
        'ordinary': true,
        'settings': {
          'window': '24h',
          'selectionMode': 'region',
          'by': 'risk',
          'regionLimit': 5,
          'confirmChanges': true,
          'policy': {'type': 'smart'},
          'templateId': '',
        },
        'automation': {'enabled': false, 'intervalMinutes': 30},
      };
    }
    const names = [
      '东京 01',
      '新加坡 02',
      '香港 03',
      '首尔 01',
      '法兰克福 02',
      '东京 02',
      '洛杉矶 01',
      '伦敦 03',
      '新加坡 06',
      '香港 02',
      '巴黎 01',
      '悉尼 01',
    ];
    final examples = <Data>[
      for (final (i, name) in names.indexed)
        {
          'name': name,
          'key': 'r$i',
          'configVersion': 'sample',
          'riskScore': 0.4 + i * 0.7,
          'failureRate': 0.002 + i * 0.002,
          'p95': 43 + i * 7,
          'samples': 240,
          'rankingEligible': i < 9,
          'admissionVerified': i != 4,
          'lookup': {
            'verified': true,
            'configVersion': 'sample',
            'ip': '192.0.2.${i + 1}',
          },
        },
    ];
    if (endpoint.startsWith('analysis')) return {'ranked': examples};
    if (endpoint.startsWith('rotation')) return {'active': examples};
    if (endpoint.startsWith('quality')) {
      return {
        'nodes': [
          for (final (i, _) in names.indexed)
            {
              'id': 'ordinary:r$i',
              'configVersion': 'sample',
              'avg': 145.7 - i * 6,
            },
        ],
      };
    }
    return {};
  }
}
