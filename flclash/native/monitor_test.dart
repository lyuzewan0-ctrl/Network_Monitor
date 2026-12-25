import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/models/models.dart';
import 'package:fl_clash/providers/providers.dart';
import 'package:fl_clash/state.dart';
import 'package:fl_clash/views/monitor_api.dart';
import 'package:fl_clash/views/navigation.dart';
import 'package:fl_clash/views/network_monitor.dart';
import 'package:fl_clash/widgets/widgets.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';

import 'helpers/app_paths.dart';
import 'helpers/core_mocks.dart';
import 'helpers/test_app.dart';
import 'helpers/test_profiles.dart';

const settings = {
  'window': '24h',
  'target': 'concord',
  'policy': {'type': 'smart'},
  'selectionMode': 'region',
  'by': 'risk',
  'templateId': '',
};

class _Fixture extends MonitorApi {
  _Fixture() : super(1, 2, preview: true);
  final requests = <String>[];
  @override
  Future<Data> call(String endpoint, [Data? body]) async {
    if (body != null) throw StateError('read only');
    requests.add(endpoint);
    if (endpoint == 'connectivity') {
      return {
        'targets': [
          {'id': 1, 'name': 'Long target ' * 25, 'status': 'pending'},
          {'id': 2, 'name': 'Other', 'status': 'unknown'},
          {'id': 3, 'name': 'Cached', 'status': 'up', 'stale': true},
        ],
      };
    }
    if (endpoint.startsWith('connectivity?id=')) {
      return {
        'history': List.generate(120, (i) => {'ping': i, 'up': i.isEven}),
      };
    }
    if (endpoint == 'history') {
      return {
        'rotation': {
          'logs': [
            {'at': 12345, 'kind': 'fixture-event'},
          ],
        },
      };
    }
    if (endpoint.endsWith('export-state')) {
      return {
        'target': 'concord',
        'ordinary': endpoint.contains('/ordinary/'),
        'settings': settings,
        'automation': {'intervalMinutes': 30},
      };
    }
    return {};
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const profile = Profile(
    id: 7,
    url: 'https://example.test/feed',
    type: ProfileType.url,
    autoUpdateDuration: Duration(days: 1),
    selectedMap: {'route': 'new'},
  );
  const group = Group(
    name: 'route',
    type: GroupType.Selector,
    now: 'old',
    all: [
      Proxy(name: 'new', type: 'http'),
      Proxy(name: 'old', type: 'http'),
    ],
  );
  final token = 'a' * 43;
  final url = 'http://127.0.0.1:3014/concord.yaml?token=$token';

  test('isolated profile installation validates, activates and reuses the URL without changing other subscriptions', () async {
    final home = await Directory.systemTemp.createTemp('monitor-install-');
    addTearDown(() => home.delete(recursive: true));
    await useAppPaths(home);
    final mocks = coreMocks();
    when(() => mocks.api.validateConfig(any()))
        .thenAnswer((_) async => const []);
    final container = ProviderContainer(
      overrides: [
        profilesProvider.overrideWith(() => TestProfiles([profile])),
        currentProfileIdProvider.overrideWithBuild((_, _) => profile.id),
        coreHandlerProvider.overrideWithValue(mocks.controller),
      ],
    );
    addTearDown(container.dispose);
    globalState.container = container;
    container.listen(currentProfileProvider, (_, _) {});
    Future<void> install(
      int previous,
      String text, {
      bool Function()? active,
    }) => installMonitorProfile(
      container,
      (url: url, bytes: utf8.encode(text)),
      'Monitor',
      previous,
      active ?? () => true,
    );
    await install(profile.id, 'proxies: []');
    final selected = container.read(currentProfileProvider)!;
    expect(selected.url, url);
    expect(selected.id, isNot(profile.id));
    await expectLater(
      install(profile.id, 'wrong'),
      throwsA(isA<MonitorFailure>()),
    );
    var checks = 0;
    await expectLater(
      install(selected.id, 'cancelled', active: () => ++checks < 2),
      throwsA(isA<MonitorFailure>()),
    );
    expect(await (await selected.file).readAsString(), 'proxies: []');
    await install(selected.id, 'proxies: []\nrules: []');
    expect(
      await (await selected.file).readAsString(),
      'proxies: []\nrules: []',
    );
    expect(container.read(profilesProvider).length, 2);
    expect(container.read(profilesProvider).first, profile);
    expect(container.read(currentProfileProvider)?.id, selected.id);
  });

  test('single desktop navigation item', () {
    final items = navigation.getItems(openLogs: true, hasProxies: true);
    expect(
      items.singleWhere((i) => i.label == PageLabel.networkMonitor).modes,
      [NavigationItemMode.desktop],
    );
  });

  test(
    'selection respects explicit, computed, ambiguous and cyclic groups',
    () {
      expect(selectedRoute(profile, [group]), 'new');
      expect(
        selectedRoute(profile, [group.copyWith(type: GroupType.Smart)]),
        'old',
      );
      expect(
        selectedRoute(profile, [group, group.copyWith(name: 'other')]),
        isNull,
      );
      expect(
        selectedRoute(profile.copyWith(currentGroupName: 'new'), [
          group,
          group.copyWith(name: 'new', now: 'new'),
        ]),
        isNull,
      );
    },
  );

  test('duplicate names are never guessed, published identities must match versions', () {
    final a = {'identity': 'a', 'name': 'same', 'configVersion': 'v'};
    final b = {'identity': 'b', 'name': 'same', 'configVersion': 'v'};
    final idx = RouteIndex(
      [a, b],
      [
        {'name': 'first', 'version': 'v', 'id': 'a'},
        {'name': 'previous', 'version': 'old', 'id': 'b'},
      ],
    );
    expect(idx.find('same'), isNull);
    expect(idx.find('first'), a);
    expect(idx.find('previous'), isNull);
    expect(idx.find('alias-${pathCode('b')}'), b);
  });

  test('metrics reject stale IP, reputation and cross-version samples', () {
    final row = {
      'name': 'one',
      'key': 'a',
      'configVersion': 'v',
      'lookup': {'verified': true, 'ip': '192.0.2.5', 'configVersion': 'v'},
    };
    final input = {
      'data': {
        'now': 123,
        'ranked': [row],
      },
      'rotation': {
        'active': [
          {...row, 'admissionVerified': true},
        ],
      },
      'quality': {
        'nodes': [
          {'id': 'ordinary:a', 'configVersion': 'old', 'avg': 9},
        ],
      },
      'reputation': {
        'enabled': true,
        'entries': {
          '192.0.2.5': {'at': 120, 'expires': 124, 'score': 42},
        },
      },
    };
    final result = mergeReport(input).single;
    expect(result['speed'], isNull);
    expect(result['reputation'], 42);
    expect(
      mergeReport({
        ...input,
        'data': {
          'now': 124,
          'ranked': [row],
        },
      }).single['reputation'],
      isNull,
    );
    expect(mergeReport({...input, 'rotation': null}).single['ip'], isNull);
    final path = {...row, 'frontKey': 'f', 'backKey': 'b'};
    final chain = mergeReport({
      'chain': true,
      'data': {
        'now': 100,
        'ranking': {
          'targets': [path],
        },
        'exits': [
          {
            'version': 'v',
            'key': 'a',
            'verified': true,
            'at': 90,
            'ip': '192.0.2.3',
          },
        ],
        'settings': {'exitEveryMs': 10},
      },
    });
    expect(chain.single['identity'], 'f::b');
    expect(chain.single['ip'], isNull);
  });

  test('only exact dedicated URL profiles are eligible for replacement', () {
    expect(monitorDestination([profile], url), isNull);
    final owned = profile.copyWith(url: url);
    expect(monitorDestination([profile, owned], url), owned);
    expect(
      () => monitorDestination([owned, owned.copyWith(id: 9)], url),
      throwsA(isA<MonitorFailure>()),
    );
    expect(matchesPublication(url, 3014, true), isTrue);
    expect(matchesPublication(url, 3014, false), isFalse);
    for (final bad in [
      url.replaceFirst('127.0.0.1', 'example.test'),
      url.replaceFirst('3014', '3012'),
      '$url&other=1',
      '$url#extra',
      url.substring(0, url.length - 1),
    ]) {
      expect(matchesPublication(bad, 3014, true), isFalse);
    }
  });

  test('source binding is opt-in, HTTPS and empty slots only', () {
    final slot = {'configured': false, 'count': 0, 'kind': 'back'};
    expect(emptySlot(slot), isTrue);
    for (final bad in [
      {'configured': true},
      {'count': 1},
      {'pendingURL': true},
      {'refreshing': true},
    ]) {
      expect(emptySlot({...slot, ...bad}), isFalse);
    }
    expect(validSource(profile.url), isTrue);
    for (final bad in [
      url,
      'https://example.test/ordinary-concord.yaml?token=x',
      'https://localhost/feed',
      'https://user:secret@example.test/feed',
      'http://example.test/feed',
    ]) {
      expect(validSource(bad), isFalse);
    }
    expect(display(profile.url), '•••');
  });

  test(
    'read-only build rejects writes and publication retrieval before transport',
    () async {
      final api = MonitorApi(1, 2, preview: true);
      await expectLater(api.call('x', {}), throwsA(isA<MonitorFailure>()));
      await expectLater(api.published(false), throwsA(isA<MonitorFailure>()));
    },
  );

  test('local API enforces target, draft, token, revision, redirects and same origin JSON', () async {
    await HttpOverrides.runZoned(
      () async {
        final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        final api = MonitorApi(server.port, server.port);
        const output = 'proxies: []';
        final revision = sha256
            .convert(utf8.encode(output))
            .toString()
            .substring(0, 16);
        final link = url.replaceFirst('3014', server.port.toString());
        final requests = <String>[];
        server.listen((req) async {
          final path = req.uri.path.split('/').last;
          requests.add(path);
          Data body = {};
          if (req.method == 'POST') {
            expect(req.headers.value('content-type'), 'application/json');
            expect(req.headers.value('x-rotation-control'), '1');
            body = jsonDecode(await utf8.decoder.bind(req).join()) as Data;
          }
          if (path == 'export') expect(body['token'], 'fixture');
          if (path == 'redirect') {
            await req.response.redirect(Uri.parse(link));
            return;
          }
          req.response.write(switch (path) {
            'export-state' || 'export-draft' => jsonEncode({
              'target': 'concord',
              'ordinary': false,
              'settings': settings,
            }),
            'export-preview' => jsonEncode({
              'settings': settings,
              'token': 'fixture',
              'errors': [],
            }),
            'publication-state' => jsonEncode({
              'target': 'concord',
              'ordinary': false,
              'links': {'local': link},
              'revision': revision,
              'ready': true,
            }),
            _ => output,
          });
          await req.response.close();
        });
        try {
          final base = await api.state(true);
          await expectLater(api.state(false), throwsA(isA<MonitorFailure>()));
          await expectLater(
            api.review(true, {}, {}),
            throwsA(isA<MonitorFailure>()),
          );
          final result = await api.review(true, base, {});
          final published = await api.call('${recipe(true)}export', {
            'token': result['token'],
          });
          expect(published['revision'], revision);
          expect((await api.published(true, revision: revision)).url, link);
          await expectLater(
            api.published(true, revision: 'changed'),
            throwsA(isA<MonitorFailure>()),
          );
          await expectLater(
            api.call('redirect'),
            throwsA(isA<MonitorFailure>()),
          );
          expect(requests.last, 'redirect');
          expect(requests.where((s) => s == 'export-draft').length, 1);
        } finally {
          await server.close(force: true);
        }
      },
      createHttpClient: (context) => HttpOverrides.current == null
          ? HttpClient()
          : _NativeHttp().createHttpClient(context),
    );
  });

  for (final language in ['en', 'zh']) {
    for (final theme in [ThemeMode.light, ThemeMode.dark]) {
      testWidgets(
        'native tabs, sources and selection render in $theme ($language)',
        (tester) async {
          tester.view.physicalSize = const Size(980, 720);
          tester.view.devicePixelRatio = 1;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);
          final data = List<Data>.generate(
            2000,
            (i) => {
              'name': 'Test $i',
              'identity': '$i',
              'key': '$i',
              'riskScore': 1,
              'failureRate': 0.1,
              'samples': 10,
            },
          );
          final api = _Fixture();
          final container = ProviderContainer(
            overrides: [
              monitorApiProvider.overrideWithValue(api),
              navigationItemsStateProvider.overrideWithValue(
                NavigationItemsState(value: navigation.getItems()),
              ),
              monitorReport((false, '24h')).overrideWith((_) async => data),
              monitorReport((true, '24h')).overrideWith((_) async => data),
            ],
          );
          addTearDown(container.dispose);
          globalState.container = container;
          container.read(viewSizeProvider.notifier).value = const Size(
            980,
            720,
          );
          container
              .read(currentPageLabelProvider.notifier)
              .toPage(PageLabel.networkMonitor);
          Future<void> show(Widget child) async {
            await tester.pumpWidget(
              UncontrolledProviderScope(
                container: container,
                child: TestApp(
                  locale: Locale(language),
                  themeMode: theme,
                  child: child,
                ),
              ),
            );
            await tester.pumpAndSettle();
            expect(tester.takeException(), isNull);
          }

          await show(const NetworkMonitorView());
          expect(find.text('Test 0'), findsOneWidget);
          expect(find.text('Test 1999'), findsNothing);
          await tester.tap(find.text(language == 'zh' ? '链式' : 'Chains').first);
          await tester.pumpAndSettle();
          expect(find.text('Test 0'), findsOneWidget);
          expect(
            find.text(language == 'zh' ? '系统网络' : 'Network'),
            monitorConnectivity ? findsWidgets : findsNothing,
          );
          if (monitorConnectivity) {
            await tester.tap(
              find.text(language == 'zh' ? '系统网络' : 'Network').first,
            );
            await tester.pumpAndSettle();
            expect(
              find.text(language == 'zh' ? '等待重试' : 'Retry pending'),
              findsOneWidget,
            );
            expect(
              find.text(language == 'zh' ? '检测不可用' : 'Check unavailable'),
              findsOneWidget,
            );
            expect(
              find.text(language == 'zh' ? '数据已过期' : 'Stale data'),
              findsOneWidget,
            );
            expect(api.requests, contains('connectivity?id=1'));
            expect(tester.takeException(), isNull);
          }
          await tester.tap(
            find.text(language == 'zh' ? '历史' : 'History').first,
          );
          await tester.pumpAndSettle();
          expect(find.textContaining('fixture-event'), findsOneWidget);
          expect(api.requests, contains('history'));
          container
              .read(currentPageLabelProvider.notifier)
              .toPage(PageLabel.dashboard);
          await show(
            const MonitorDashboardShell(enabled: true, child: SizedBox()),
          );
          if (!monitorConnectivity) {
            expect(
              api.requests.where((s) => s.startsWith('connectivity')),
              isEmpty,
            );
            expect(find.textContaining('系统网络'), findsNothing);
          }
          await show(const MonitorOptimize());
          expect(
            find.text(language == 'zh' ? '统计窗口' : 'Time window'),
            findsOneWidget,
          );
          expect(
            find.text(language == 'zh' ? '应用配置' : 'Apply profile'),
            findsNothing,
          );
          await show(const MonitorSources());
          expect(
            find.text(language == 'zh' ? '本机服务' : 'Local service'),
            findsOneWidget,
          );
          await tester.pumpWidget(const SizedBox.shrink());
        },
      );
    }
  }
}

class _NativeHttp extends HttpOverrides {}
