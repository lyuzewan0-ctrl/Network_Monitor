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
import 'package:fl_clash/widgets/widgets.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:rust_api/rust_api.dart';
import 'package:rust_api/window.dart';

Future<void> main(List<String> args) async {
  if (!const bool.fromEnvironment('SAFE_MODE')) exit(10);
  WidgetsFlutterBinding.ensureInitialized();
  await RustLib.init();
  await desktopWindow.ensureInitialized();
  await desktopWindow.setPreventClose(false);
  await desktopWindow.setTitleBarStyle(TitleBarStyle.normal);
  final work =
      (await desktopWindow.getPrimaryDisplay())?.workArea ??
      const Rect.fromLTWH(0, 0, 1280, 800);
  final size = Size(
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
      navigationItemsStateProvider.overrideWithValue(
        NavigationItemsState(
          value: [
            for (final item in items)
              item.label == PageLabel.networkMonitor
                  ? item
                  : item.copyWith(
                      builder: (context) => Scaffold(
                        title: item.label.label,
                        body: Center(
                          child: TonalButton(
                            label: context.appLocalizations.networkMonitor,
                            onPressed: () => globalState.container
                                .read(currentPageLabelProvider.notifier)
                                .toPage(PageLabel.networkMonitor),
                          ),
                        ),
                      ),
                    ),
          ],
        ),
      ),
    ],
  );
  globalState.container = container;
  await desktopWindow.show();
  runApp(
    UncontrolledProviderScope(
      container: container,
      child: PrismApp(
        title: 'FlClash Monitor · Preview',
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
  );
  await WidgetsBinding.instance.endOfFrame;
  container
      .read(currentPageLabelProvider.notifier)
      .toPage(PageLabel.networkMonitor);
  await desktopWindow.focus();
}
