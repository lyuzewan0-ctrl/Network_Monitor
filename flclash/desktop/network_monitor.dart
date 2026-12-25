import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:fl_clash/common/common.dart';
import 'package:fl_clash/enum/enum.dart';
import 'package:fl_clash/models/models.dart';
import 'package:fl_clash/providers/providers.dart';
import 'package:fl_clash/widgets/widgets.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as path;

typedef MonitorMessage = Map<String, dynamic>;

MonitorMessage monitorState(Profile? profile, List<Group> groups) => {
  'op': 'state',
  'profile': profile?.id.toString() ?? '',
  'canRefresh': profile?.type == ProfileType.url,
  'groups': [
    if (profile != null)
      for (final group in groups)
        if (group.all.isNotEmpty && group.hidden != true)
          {
            'name': group.name,
            'current': group.getCurrentSelectedName(
              profile.selectedMap[group.name] ?? '',
            ),
            'select': group.type == GroupType.Selector,
            'members': [for (final proxy in group.all) proxy.name],
          },
  ],
};

bool acceptsMonitorAction(
  MonitorMessage action,
  Profile? profile,
  List<Group> groups,
) {
  if (profile == null || profile.id.toString() != action['profile']) {
    return false;
  }
  if (action['op'] == 'refresh') return profile.type == ProfileType.url;
  if (action['op'] != 'pick' || action['group'] is! String) return false;
  final group = groups.getGroup(action['group'] as String);
  return group != null &&
      group.type == GroupType.Selector &&
      group.hidden != true &&
      group.all.any((proxy) => proxy.name == action['member']);
}

class NetworkMonitorView extends ConsumerWidget {
  const NetworkMonitorView({super.key});

  Future<bool> _perform(WidgetRef ref, MonitorMessage action) async {
    if (ref.read(shownPageLabelProvider) != PageLabel.networkMonitor) {
      return false;
    }
    final profile = ref.read(currentProfileProvider);
    final groups = ref.read(groupsProvider);
    if (profile == null || !acceptsMonitorAction(action, profile, groups)) {
      return false;
    }
    if (action['op'] == 'refresh') {
      final api = ref.read(profilesActionProvider.notifier);
      await api.updateProfile(profile);
      if (!ref.context.mounted) return false;
      final after = ref.read(currentProfileProvider);
      return after?.id == profile.id &&
          after?.lastUpdateDate != profile.lastUpdateDate;
    }
    final group = action['group'] as String;
    final member = action['member'] as String;
    final api = ref.read(proxiesActionProvider.notifier);
    await api.changeProxy(groupName: group, proxyName: member);
    if (!ref.context.mounted) return false;
    await api.updateGroups();
    return ref.context.mounted &&
        ref.read(currentProfileProvider)?.id == profile.id &&
        ref.read(selectedProxyNameProvider(group)) == member;
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final active =
        ref.watch(shownPageLabelProvider) == PageLabel.networkMonitor;
    final snapshot = active
        ? monitorState(
            ref.watch(currentProfileProvider),
            ref.watch(groupsProvider),
          )
        : const <String, dynamic>{};
    return Scaffold(
      title: context.appLocalizations.networkMonitor,
      body: Builder(
        builder: (context) => Padding(
          padding: EdgeInsets.only(top: context.contentTopPadding),
          child: MonitorPanel(
            active: active,
            snapshot: snapshot,
            onAction: (action) => _perform(ref, action),
          ),
        ),
      ),
    );
  }
}

class MonitorPanel extends StatefulWidget {
  const MonitorPanel({
    super.key,
    required this.active,
    required this.snapshot,
    required this.onAction,
  });

  final bool active;
  final MonitorMessage snapshot;
  final Future<bool> Function(MonitorMessage action) onAction;

  @override
  State<MonitorPanel> createState() => _MonitorPanelState();
}

class _MonitorPanelState extends State<MonitorPanel> {
  final _surface = GlobalKey();
  Process? _host;
  Timer? _deadline;
  String? _geometry;
  String? _lastState;
  bool _starting = false;
  bool _busy = false;
  bool _failed = false;
  bool _ready = false;

  @override
  void didUpdateWidget(MonitorPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.active) {
      _geometry = null;
      _send({'op': 'hide'});
    } else {
      _sync();
    }
  }

  Future<void> _open() async {
    if (_starting || _host != null || !mounted || !widget.active) return;
    _starting = true;
    try {
      final dir = path.join(
        path.dirname(Platform.resolvedExecutable),
        'Monitor',
      );
      final host = await Process.start(path.join(dir, 'MonitorHost.exe'), [
        pid.toString(),
      ], workingDirectory: dir);
      if (!mounted) {
        await host.stdin.close();
        return;
      }
      _host = host;
      _deadline = Timer(const Duration(seconds: 25), () => _fail(host));
      unawaited(host.stderr.drain<void>());
      unawaited(host.stdin.done.catchError((Object _) => _fail(host)));
      host.stdout
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) => unawaited(_receive(host, line)),
            onError: (Object _) => _fail(host),
            onDone: () => _fail(host),
          );
      _sync();
      _position();
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    } finally {
      _starting = false;
    }
  }

  void _fail(Process host) {
    if (host != _host || !mounted) return;
    _stop();
    setState(() => _failed = true);
  }

  void _stop() {
    _deadline?.cancel();
    final host = _host;
    _host = null;
    _geometry = null;
    _lastState = null;
    _ready = false;
    if (host != null) {
      unawaited(host.stdin.close().catchError((Object _) {}));
    }
  }

  Future<void> _receive(Process host, String line) async {
    if (_host != host || line.length > 65536) return;
    final MonitorMessage action;
    try {
      action = jsonDecode(line) as MonitorMessage;
    } catch (_) {
      return;
    }
    if (action['op'] == 'ready') {
      _deadline?.cancel();
      setState(() => _ready = true);
      return;
    }
    if (!widget.active || _busy) return;
    _busy = true;
    var success = false;
    try {
      success = await widget.onAction(action);
    } catch (_) {
      success = false;
    } finally {
      _busy = false;
      if (_host == host) _send({'op': 'result', 'ok': success});
    }
  }

  void _send(MonitorMessage message) {
    _host?.stdin.add(utf8.encode('${jsonEncode(message)}\n'));
  }

  void _sync() {
    if (_host == null || !widget.active) return;
    final data = jsonEncode(widget.snapshot);
    if (_lastState == data) return;
    _lastState = data;
    _host!.stdin.add(utf8.encode('$data\n'));
  }

  void _position() {
    if (!mounted || !widget.active || _host == null) return;
    final box = _surface.currentContext?.findRenderObject() as RenderBox?;
    if (box == null || !box.hasSize || box.size.isEmpty) return;
    final dpi = View.of(context).devicePixelRatio;
    final offset = box.localToGlobal(Offset.zero);
    final message = {
      'op': 'layout',
      'x': (offset.dx * dpi).round(),
      'y': (offset.dy * dpi).round(),
      'width': (box.size.width * dpi).round(),
      'height': (box.size.height * dpi).round(),
    };
    final key = jsonEncode(message);
    if (key == _geometry) return;
    _geometry = key;
    _send(message);
  }

  @override
  void dispose() {
    _stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_failed) {
      final l = context.appLocalizations;
      return NullStatus(
        illustration: NullStatusIllustration.usage,
        label: l.monitorStartFailed,
        action: TonalButton(
          size: TonalButtonSize.bar,
          label: l.retry,
          onPressed: () => setState(() => _failed = false),
        ),
      );
    }
    return LayoutBuilder(
      builder: (context, constraints) {
        if (widget.active) {
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (!mounted || !widget.active) return;
            unawaited(_open());
            _position();
          });
        }
        return SizedBox.expand(
          key: _surface,
          child: _ready ? null : const Center(child: ActivityIndicator()),
        );
      },
    );
  }
}
