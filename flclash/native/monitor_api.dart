import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path/path.dart' as path;

typedef Data = Map<String, dynamic>;
const readOnlyMonitor = bool.fromEnvironment('SAFE_MODE');
const monitorConnectivity = bool.fromEnvironment('MONITOR_CONNECTIVITY');
const sourceRoute = 'subscriptions/';
String recipe(bool chain) =>
    chain ? 'subscriptions/concord/' : 'subscriptions/ordinary/concord/';

Data object(Object? v) => v is Data ? v : const {};
List<Data> rows(Object? v) => v is List ? v.whereType<Data>().toList() : [];
List<String> strings(Object? v) =>
    v is List ? v.whereType<String>().toList() : [];
String display(Object? v) {
  final s = (v ?? '—').toString();
  if (RegExp(
    r'://|token=|password=|secret=',
    caseSensitive: false,
  ).hasMatch(s)) {
    return '•••';
  }
  return s.replaceAll(RegExp(r'[\x00-\x1f\u202a-\u202e\u2066-\u2069]'), ' ');
}

final monitorApiProvider = Provider<MonitorApi>((ref) {
  int port(String file, int fallback) {
    final f = File(
      path.join(
        path.dirname(Platform.resolvedExecutable),
        'Monitor',
        '$file.txt',
      ),
    );
    if (!f.existsSync()) return fallback;
    final p = int.tryParse(f.readAsStringSync().trim());
    if (p == null || p < 1 || p > 65535) throw const MonitorFailure();
    return p;
  }

  return MonitorApi(port('port', 3012), port('publication', 3014));
});

class MonitorFailure implements Exception {
  const MonitorFailure([this.changed = false]);
  final bool changed;
}

Data _parse(Uint8List bytes) => jsonDecode(utf8.decode(bytes)) as Data;

class MonitorApi {
  MonitorApi(this.port, this.publicationPort, {this.preview = readOnlyMonitor});
  final int port;
  final int publicationPort;
  final bool preview;

  Future<Uint8List> _request(Uri uri, Data? body) async {
    if (body != null && (readOnlyMonitor || preview)) {
      throw const MonitorFailure();
    }
    final client = HttpClient()
      ..connectionTimeout = const Duration(seconds: 4)
      ..findProxy = (_) => 'DIRECT';
    Future<Uint8List> send() async {
      final req = await client.openUrl(body == null ? 'GET' : 'POST', uri);
      req.followRedirects = false;
      if (body != null) {
        req.headers.set('content-type', 'application/json');
        req.headers.set('x-rotation-control', '1');
        req.add(utf8.encode(jsonEncode(body)));
      }
      final response = await req.close();
      final bytes = BytesBuilder(copy: false);
      await for (final chunk in response) {
        if (bytes.length + chunk.length > 32 * 1024 * 1024) {
          throw const MonitorFailure();
        }
        bytes.add(chunk);
      }
      final raw = bytes.takeBytes();
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw MonitorFailure(
          raw.length < 1024 &&
              utf8
                  .decode(raw, allowMalformed: true)
                  .contains('EXPORT_PREVIEW_CHANGED'),
        );
      }
      return raw;
    }

    try {
      return await send().timeout(Duration(seconds: body == null ? 20 : 120));
    } on MonitorFailure {
      rethrow;
    } catch (_) {
      throw const MonitorFailure();
    } finally {
      client.close(force: true);
    }
  }

  Future<Data> call(String endpoint, [Data? body]) async {
    final uri = Uri.parse('http://127.0.0.1:$port/api/$endpoint');
    final bytes = await _request(uri, body);
    if (endpoint.endsWith('/export')) {
      return {'revision': sha256.convert(bytes).toString().substring(0, 16)};
    }
    try {
      return bytes.length > 48000
          ? await compute(_parse, bytes)
          : _parse(bytes);
    } catch (_) {
      throw const MonitorFailure();
    }
  }

  Future<Data> state(bool chain) async {
    final v = await call('${recipe(chain)}export-state');
    if (v['target'] != 'concord' ||
        v['ordinary'] != !chain ||
        v['settings'] is! Data) {
      throw const MonitorFailure();
    }
    return v;
  }

  Future<Data> review(bool chain, Data base, Data delta) async {
    final route = recipe(chain);
    final current = await state(chain);
    if (current['editVersion'] != base['editVersion'] ||
        jsonEncode(current['settings']) != jsonEncode(base['settings']) ||
        current['lastAt'] != base['lastAt']) {
      throw const MonitorFailure(true);
    }
    final draft = await call('${route}export-draft', {
      if (current['editVersion'] != null) 'editVersion': current['editVersion'],
      'settings': {
        if (chain) 'guided': object(current['settings'])['guided'] == true,
        ...delta,
      },
    });
    final result = await call('${route}export-preview', {});
    if (result['token'] is! String ||
        result['errors'] is! List ||
        object(result['settings'])['target'] != 'concord' ||
        jsonEncode(result['settings']) != jsonEncode(draft['settings'])) {
      throw const MonitorFailure(true);
    }
    return {...result, 'editVersion': draft['editVersion']};
  }

  Future<({String url, Uint8List bytes})> published(
    bool chain, {
    String? revision,
  }) async {
    if (preview || readOnlyMonitor) throw const MonitorFailure();
    final v = await call('${recipe(chain)}publication-state');
    final url = object(v['links'])['local'];
    if (v['ready'] != true ||
        v['ordinary'] != !chain ||
        v['target'] != 'concord' ||
        url is! String ||
        !matchesPublication(url, publicationPort, chain)) {
      throw const MonitorFailure();
    }
    final bytes = await _request(Uri.parse(url), null);
    final fingerprint = sha256.convert(bytes).toString().substring(0, 16);
    if (bytes.isEmpty ||
        fingerprint != v['revision'] ||
        revision != null && revision != fingerprint) {
      throw const MonitorFailure(true);
    }
    return (url: url, bytes: bytes);
  }
}

bool matchesPublication(String url, int port, bool chain) {
  final file = chain ? 'concord' : 'ordinary-concord';
  final base = 'http://127.0.0.1:$port/$file.yaml?token=';
  return url.startsWith(base) &&
      RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(url.substring(base.length));
}

bool validSource(String url) {
  final u = Uri.tryParse(url);
  if (u == null ||
      u.scheme != 'https' ||
      u.userInfo.isNotEmpty ||
      u.hasFragment ||
      !u.host.contains('.') ||
      u.host.endsWith('.localhost') ||
      InternetAddress.tryParse(u.host) != null) {
    return false;
  }
  try {
    return !RegExp(
      r'/(?:ordinary-)?(?:chain|concord|mihomo)\.yaml$',
      caseSensitive: false,
    ).hasMatch(Uri.decodeComponent(u.path));
  } catch (_) {
    return false;
  }
}

String pathCode(String id) => sha256
    .convert(utf8.encode(jsonEncode(['path-policy-v1', 'pair:$id'])))
    .toString()
    .substring(0, 12);

class RouteIndex {
  RouteIndex(Iterable<Data> entries, List<Data> aliases) {
    final byId = <String, Data>{};
    for (final row in entries) {
      final id = row['identity'] as String;
      byId[id] = row;
      _claim(_names, row['name'] as String, row);
      _claim(_codes, pathCode(id), row);
    }
    for (final alias in aliases) {
      final row = byId[alias['id']];
      final name = alias['name'];
      if (name is String) {
        _claim(
          _published,
          name,
          row?['configVersion'] == alias['version'] ? row : null,
        );
      }
    }
  }
  final _names = <String, Data?>{};
  final _published = <String, Data?>{};
  final _codes = <String, Data?>{};
  void _claim(Map<String, Data?> index, String key, Data? row) {
    index[key] = index.containsKey(key) ? null : row;
  }

  Data? find(String name) {
    if (_published.containsKey(name)) return _published[name];
    if (_names.containsKey(name)) return _names[name];
    final code = RegExp(r'-([a-f0-9]{12})$').firstMatch(name)?.group(1);
    return code == null ? null : _codes[code];
  }
}

List<Data> mergeReport(Data report) {
  final chain = report['chain'] == true;
  final data = object(report['data']);
  final rotation = object(report['rotation']);
  final now = data['now'] as num? ?? DateTime.now().millisecondsSinceEpoch;
  final quality = <String, Data>{
    for (final q in rows(object(report['quality'])['nodes']))
      '${q['id']}@${q['configVersion']}': q,
  };
  final rep = object(report['reputation']);
  final proofs = {for (final p in rows(data['exits'])) p['key']: p};
  final active = {for (final p in rows(rotation['active'])) p['key']: p};
  final metrics = chain
      ? rows(object(data['ranking'] ?? data['evaluation'])['targets'])
      : [
          for (final k in ['ranked', 'unstable', 'insufficient'])
            ...rows(data[k]),
        ];
  final out = <Data>[];
  final seen = <String>{};
  for (final row in metrics) {
    final key = row['key'];
    final version = row['configVersion'];
    if (key is! String || !seen.add(key) || row['name'] is! String) continue;
    final id = chain ? "${row['frontKey']}::${row['backKey']}" : key;
    final source = active[key];
    final proof = chain ? object(proofs[key]) : object(row['lookup']);
    final age = now - (proof['at'] as num? ?? 0);
    final valid =
        version != null &&
        row['exclusionActive'] != true &&
        proof['verified'] == true &&
        proof['manualExcluded'] != true &&
        (chain
            ? proof['version'] == version &&
                  age >= 0 &&
                  age < (object(data['settings'])['exitEveryMs'] as num? ?? 0)
            : source?['admissionVerified'] == true &&
                  source?['configVersion'] == version &&
                  proof['configVersion'] == version);
    final ip = valid ? proof['ip'] : null;
    final record = object(object(rep['entries'])[ip]);
    final fresh =
        ip != null &&
        rep['enabled'] == true &&
        (record['at'] as num? ?? now) <= now &&
        (record['expires'] as num? ?? 0) > now;
    final kind = chain ? 'chain' : 'ordinary';
    final q = quality['$kind:$key@$version'];
    out.add({
      ...row,
      'identity': id,
      'chain': chain,
      'ip': ip,
      'reputation': fresh ? record['score'] : null,
      'speed': version == null ? null : q?['avg'],
      'area': proof['region'] ?? row['effectiveRegion'] ?? row['region'],
    });
  }
  out.sort((a, b) {
    if ((a['rankingEligible'] == true) != (b['rankingEligible'] == true)) {
      return a['rankingEligible'] == true ? -1 : 1;
    }
    return (a['riskScore'] as num? ?? double.infinity).compareTo(
      b['riskScore'] as num? ?? double.infinity,
    );
  });
  return out;
}

final monitorRead = FutureProvider.autoDispose.family<Data, String>((
  ref,
  query,
) async {
  final api = ref.watch(monitorApiProvider);
  Timer? timer;
  void pause() => timer?.cancel();
  void resume() {
    pause();
    timer = Timer(const Duration(minutes: 1), ref.invalidateSelf);
  }

  ref.onCancel(pause);
  ref.onResume(resume);
  ref.onDispose(pause);
  resume();
  return api.call(query);
}, retry: (_, _) => null);

final monitorReport = FutureProvider.autoDispose
    .family<List<Data>, (bool, String)>((ref, args) async {
      final (chain, window) = args;
      final type = chain ? 'chain' : 'analysis';
      Future<Data> read(String query) => ref.watch(monitorRead(query).future);
      Future<Data> optional(String query) =>
          read(query).catchError((_) => <String, dynamic>{});
      final results = await Future.wait([
        read('$type?window=$window&view=table'),
        if (!chain) optional('rotation?view=table'),
        optional('quality?days=1'),
        optional('reputation'),
      ]);
      return compute(mergeReport, {
        'data': results.first,
        'chain': chain,
        'rotation': chain ? null : results[1],
        'quality': results[results.length - 2],
        'reputation': results.last,
      });
    }, retry: (_, _) => null);
