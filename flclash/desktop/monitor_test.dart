import 'dart:convert';

import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/models/models.dart';
import 'package:fl_clash/views/navigation.dart';
import 'package:fl_clash/views/network_monitor.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const profile = Profile(
    id: 123,
    url: 'https://example.test/private',
    type: ProfileType.url,
    ageSecretKey: 'never-send',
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
  const pick = {
    'op': 'pick',
    'profile': '123',
    'group': 'route',
    'member': 'new',
  };
  test(
    'desktop monitor is available once, including with logs and proxy tabs',
    () {
      final items = navigation.getItems(openLogs: true, hasProxies: true);
      expect(
        items.singleWhere((i) => i.label == PageLabel.networkMonitor).modes,
        [NavigationItemMode.desktop],
      );
    },
  );
  test(
    'only the active profile and an existing visible selector member can be changed',
    () {
      expect(acceptsMonitorAction(pick, profile, [group]), isTrue);
      for (final action in [
        {...pick, 'profile': '124'},
        {...pick, 'group': 'other'},
        {...pick, 'member': 'other'},
        {...pick, 'op': 'exit'},
      ]) {
        expect(acceptsMonitorAction(action, profile, [group]), isFalse);
      }
      for (final g in [
        group.copyWith(hidden: true),
        group.copyWith(type: GroupType.Smart),
      ]) {
        expect(acceptsMonitorAction(pick, profile, [g]), isFalse);
      }
      expect(acceptsMonitorAction(pick, null, [group]), isFalse);
    },
  );
  test('refresh does not take a URL and excludes local profiles', () {
    const refresh = {'op': 'refresh', 'profile': '123'};
    expect(acceptsMonitorAction(refresh, profile, []), isTrue);
    expect(
      acceptsMonitorAction(
        refresh,
        profile.copyWith(type: ProfileType.file),
        [],
      ),
      isFalse,
    );
  });
  test(
    'reports resolved selection without subscription settings or hidden groups',
    () {
      final state = monitorState(profile, [
        group,
        group.copyWith(name: 'hidden', hidden: true),
      ]);
      final text = jsonEncode(state);
      for (final value in ['private', 'never-send', 'hidden']) {
        expect(text, isNot(contains(value)));
      }
      expect((state['groups'] as List).single['current'], 'new');
      expect(monitorState(null, [group])['groups'], isEmpty);
    },
  );
}
