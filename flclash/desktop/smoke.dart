import 'dart:io';

import 'package:fl_clash/common/common.dart';
import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/l10n/l10n.dart';
import 'package:fl_clash/manager/theme_manager.dart';
import 'package:fl_clash/models/models.dart';
import 'package:fl_clash/pages/home.dart';
import 'package:fl_clash/providers/providers.dart';
import 'package:fl_clash/state.dart';
import 'package:fl_clash/views/navigation.dart';
import 'package:fl_clash/views/network_monitor.dart';
import 'package:fl_clash/widgets/widgets.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:rust_api/rust_api.dart';
import 'package:rust_api/window.dart';

Future<void> main() async {
  if (!const bool.fromEnvironment('SAFE_MODE')) exit(10);
  WidgetsFlutterBinding.ensureInitialized();
  await RustLib.init();
  await desktopWindow.ensureInitialized();
  await desktopWindow.setSize(const Size(1080, 740));
  await desktopWindow.show();
  final items = navigation.getItems(hasProxies: true);
  final container = ProviderContainer(
    overrides: [
      navigationItemsStateProvider.overrideWithValue(
        NavigationItemsState(value: [
          for (final item in items)
            item.label == PageLabel.networkMonitor
                ? item
                : item.copyWith(builder: (_) => const SizedBox.shrink()),
        ]),
      ),
    ],
  );
  globalState.container = container;
  final pages = container.read(currentPageLabelProvider.notifier);
  runApp(UncontrolledProviderScope(
    container: container,
    child: PrismApp(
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
  ));
  await Future<void>.delayed(const Duration(seconds: 1));
  pages.toPage(PageLabel.networkMonitor);
  await Future<void>.delayed(const Duration(seconds: 4));
  await desktopWindow.setSize(const Size(820, 650));
  await Future<void>.delayed(const Duration(seconds: 1));
  pages.toPage(PageLabel.dashboard);
  await Future<void>.delayed(const Duration(seconds: 1));
  pages.toPage(PageLabel.networkMonitor);
  await Future<void>.delayed(const Duration(seconds: 2));
  runApp(
    Directionality(
      textDirection: TextDirection.ltr,
      child: ColoredBox(
        color: const Color(0xffedf2f8),
        child: Padding(
          padding: const EdgeInsets.only(left: 100, top: 64),
          child: MonitorPanel(
            active: true,
            snapshot: const {
              'op': 'state',
              'profile': '1',
              'canRefresh': true,
              'groups': [
                {
                  'name': 'Test group',
                  'current': 'First',
                  'members': ['First', 'Second'],
                  'select': true,
                },
              ],
            },
            onAction: (action) async {
              final valid = action['profile'] == '1' &&
                  (action['op'] == 'refresh' ||
                      action['op'] == 'pick' &&
                          action['group'] == 'Test group' &&
                          action['member'] == 'Second');
              if (valid) {
                await File('monitor-smoke.log').writeAsString(
                  "${action['op']}\n",
                  mode: FileMode.append,
                );
              }
              return valid;
            },
          ),
        ),
      ),
    ),
  );
  await Future<void>.delayed(const Duration(seconds: 8));
  exit(0);
}
