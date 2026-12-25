part of 'network_monitor.dart';

Profile? monitorDestination(List<Profile> profiles, String url) {
  final matches = profiles
      .where((p) => p.type == ProfileType.url && p.url == url)
      .toList();
  if (matches.length > 1) throw const MonitorFailure();
  return matches.singleOrNull;
}

Future<void> installMonitorProfile(
  ProviderContainer ref,
  ({String url, Uint8List bytes}) profile,
  String label,
  int? previous,
  bool Function() active,
) async {
  if (readOnlyMonitor) throw const MonitorFailure();
  if (!active() || ref.read(currentProfileIdProvider) != previous) {
    throw const MonitorFailure();
  }
  final existing = monitorDestination(ref.read(profilesProvider), profile.url);
  final dest = existing ?? Profile.normal(label: label, url: profile.url);
  await ref
      .read(profilesActionProvider.notifier)
      .saveContent(
        dest,
        profile.bytes,
        beforeWrite: () {
          if (!active() ||
              ref.read(currentProfileIdProvider) != previous ||
              monitorDestination(ref.read(profilesProvider), profile.url) !=
                  existing ||
              ref.read(profilesProvider).getProfile(dest.id) != existing) {
            throw const MonitorFailure(true);
          }
        },
      );
  if (!active()) throw const MonitorFailure();
  final saved = monitorDestination(ref.read(profilesProvider), profile.url);
  final id = ref.read(currentProfileIdProvider);
  if (saved?.id != dest.id ||
      saved?.lastUpdateDate == existing?.lastUpdateDate ||
      id != previous && id != dest.id) {
    throw const MonitorFailure();
  }
  ref.read(currentProfileIdProvider.notifier).value = dest.id;
  if (ref.read(runTimeProvider) != null &&
      !await ref.read(setupActionProvider.notifier).applyProfile(force: true)) {
    throw const MonitorFailure();
  }
  if (!active()) throw const MonitorFailure();
  if (ref.read(currentProfileIdProvider) != dest.id ||
      ref.read(currentProfileProvider)?.url != profile.url) {
    throw const MonitorFailure();
  }
}

class MonitorOptimize extends ConsumerStatefulWidget {
  const MonitorOptimize({super.key});
  @override
  ConsumerState<MonitorOptimize> createState() => _OptimizeState();
}

class _OptimizeState extends ConsumerState<MonitorOptimize> {
  bool chain = false;
  bool busy = false;
  bool advanced = false;
  Data? base;
  Data edits = {};
  Data schedule = {};
  Data? preview;
  String? error;
  String get route => recipe(chain);
  MonitorApi get api => ref.read(monitorApiProvider);
  Data get settings => {...object(base?['settings']), ...edits};
  Data get auto => {...object(base?['automation']), ...schedule};
  bool get locked => readOnlyMonitor || api.preview;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final data = await api.state(chain);
      if (!mounted) return;
      setState(() {
        base = data;
        edits = {};
        schedule = {};
        preview = null;
      });
    } catch (_) {
      if (mounted) {
        setState(() => error = context.appLocalizations.nmUnavailable);
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _switch(bool next) async {
    if (busy || next == chain) return;
    final l = context.appLocalizations;
    if ((edits.isNotEmpty || schedule.isNotEmpty) &&
        !await _confirm(l.nmOptimize, l.nmUnsaved)) {
      return;
    }
    if (!mounted) return;
    setState(() {
      chain = next;
      preview = null;
      base = null;
      edits = {};
      schedule = {};
    });
    await _load();
  }

  void _edit(String key, Object? value) => setState(() {
    edits[key] = value;
    preview = null;
    error = null;
  });

  Future<void> _run(Future<void> Function() job) async {
    if (busy || locked) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await job();
    } catch (e) {
      if (mounted) {
        setState(() {
          final l = context.appLocalizations;
          error = e is MonitorFailure && e.changed
              ? l.nmReviewAgain
              : l.nmFailed;
          preview = null;
        });
      }
      if (mounted) dialogs.showBanner(error!);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _review() => _run(() async {
    final result = await api.review(chain, base!, edits);
    if (!mounted) return;
    setState(() {
      base = {
        ...base!,
        'settings': result['settings'],
        'hasDraft': true,
        'editVersion': result['editVersion'],
      };
      edits = {};
      preview = result;
    });
    await _openReview(result);
  });

  Future<void> _openReview(Data result) async {
    final answer = await showNestedSheet<bool>(
      context,
      builder: (_) => _Review(result),
    );
    if (answer == true && mounted && identical(result, preview)) {
      await _activate('export');
    }
  }

  Future<void> _activate(String action) async {
    if (locked) return;
    final l = context.appLocalizations;
    final rollback = action == 'export-rollback';
    final previous = ref.read(currentProfileIdProvider);
    final label = '${l.nmOptimize} · ${chain ? l.nmChain : l.nmOrdinary}';
    if (!await _confirm(
          rollback ? l.nmRestore : l.nmApply,
          '$label\n${rollback ? l.nmRollback : l.nmActivate}',
        ) ||
        !mounted) {
      return;
    }
    if (ref.read(currentProfileIdProvider) != previous) {
      throw const MonitorFailure(true);
    }
    String? revision;
    final client = api;
    if (action == 'export') {
      final result = preview;
      if (result == null || (result['errors'] as List).isNotEmpty) {
        throw const MonitorFailure();
      }
      revision =
          (await client.call('${route}export', {
                'token': result['token'],
              }))['revision']
              as String;
    } else if (rollback) {
      final current = await client.state(chain);
      if (current['lastAt'] != base?['lastAt'] ||
          current['previousAt'] != base?['previousAt']) {
        throw const MonitorFailure(true);
      }
      await client.call('${route}export-rollback', {
        if (base?['editVersion'] != null) 'editVersion': base!['editVersion'],
      });
    }
    if (!mounted) return;
    setState(() => preview = null);
    try {
      final profile = await client.published(chain, revision: revision);
      if (!mounted) return;
      await installMonitorProfile(
        ProviderScope.containerOf(context, listen: false),
        profile,
        label,
        previous,
        () => mounted,
      );
      if (!mounted) return;
      dialogs.showBanner(l.nmApplied);
    } catch (_) {
      if (mounted) {
        setState(() => error = l.nmPublished);
        dialogs.showBanner(l.nmPublished);
      }
    }
    if (!mounted) return;
    ref.invalidate(monitorRead);
    final refreshed = await client.state(chain).catchError((_) => base!);
    if (mounted) {
      setState(() {
        base = refreshed;
        if (action == 'export') edits = {};
      });
    }
  }

  Future<void> _saveAuto() => _run(() async {
    final l = context.appLocalizations;
    if (!await _confirm(l.nmSaveSchedule, l.nmAutomationInfo) || !mounted) {
      return;
    }
    final value = await api.call('${route}export-automation', {
      if (base?['editVersion'] != null) 'editVersion': base!['editVersion'],
      for (final k in ['enabled', 'intervalMinutes', 'verifiedSnapshot'])
        k: auto[k],
    });
    if (!mounted) return;
    setState(() {
      base = value;
      schedule = {};
    });
    dialogs.showBanner(l.nmDone);
  });

  Future<void> _members() => _run(() async {
    final data = await api.call('${route}export-preview', {});
    if (!mounted) return;
    final names = {
      for (final member in rows(data['members']))
        member['key']: display(member['name']),
    };
    final paths = rows(data['monitoredPaths']);
    final choices = [
      ...rows(data['members'])
          .map((r) => {...r, 'axis': r['kind'] == 'back' ? 'Backs' : 'Fronts'}),
      for (final path in paths)
        {
          ...path,
          'axis': 'Pairs',
          'key': path['id'],
          'name': "${names[path['frontKey']]} → ${names[path['backKey']]}",
        },
    ];
    final updated = await showNestedSheet<Data>(
      context,
      builder: (_) => _Members(choices, settings),
    );
    if (updated != null && mounted) {
      setState(() {
        edits.addAll(updated);
        preview = null;
      });
    }
  });

  @override
  Widget build(BuildContext context) {
    final l = context.appLocalizations;
    final s = settings;
    final policy = object(s['policy']);
    final perBack = chain && s['routingMode'] == 'per-back';
    final free = chain && s['routingMode'] == 'free';
    void policyEdit(String key, Object? v) =>
        _edit('policy', {...policy, key: v});
    Widget toggle(String key, String label) => ListItem.toggle(
      title: Text(label),
      value: s[key] == true,
      onChanged: (v) => _edit(key, v),
    );
    Widget choice(String key, String label, Map<String, String> values) =>
        _choice(label, s[key], values, (v) => _edit(key, v));
    final tabs = SegmentedControl<bool>(
      segments: [(false, l.nmOrdinary), (true, l.nmChain)],
      value: chain,
      onChanged: _switch,
    );
    if (base == null) {
      return _Panel(l.nmOptimize, [
        tabs,
        if (error != null) Text(error!),
        if (!busy) TonalButton(label: l.update, onPressed: _load),
      ], busy: busy);
    }
    final quota = s['selectionMode'] == 'global' ? 'totalLimit' : 'regionLimit';
    final autoState = auto;
    final templates = {
      '': l.nmDefault,
      for (final t in rows(base?['templates']))
        t['id'] as String: display(t['name']),
    };
    return _Panel(l.nmOptimize, [
      tabs,
      if (locked) _hint(context, l.nmReadOnly),
      if (error != null) ...[
        Text(
          error!,
          style: AppTextStyle.footnote
              .of(context)
              .copyWith(color: context.colorScheme.error),
        ),
        TonalButton(label: l.update, onPressed: _load),
      ],
      if (base?['hasDraft'] == true) _hint(context, l.nmDraft),
      if (rows(base?['sourceIssues']).isNotEmpty)
        _hint(
          context,
          '${l.nmIssues} · ${rows(base?['sourceIssues']).map((s) => display(s['name'])).join(l.localeName == 'zh' ? '、' : ', ')}',
        ),
      generateSection(
        items: [
          choice('window', l.nmTime, {'6h': '6h', '24h': '24h', '1week': '7d'}),
          if (!chain) ...[
            choice('selectionMode', l.nmMode, {
              'region': l.nmRegion,
              'global': l.nmGlobal,
              'manual': l.nmManual,
            }),
            if (s['selectionMode'] != 'manual') ...[
              choice('by', l.nmBasis, {
                'risk': l.nmRisk,
                'latency': l.nmLatency,
                'speed': l.nmSpeed,
              }),
              _amount(
                context,
                l.nmQuota,
                s[quota],
                1000,
                (v) => _edit(quota, v),
              ),
            ],
          ] else ...[
            _choice(
              l.nmPathMode,
              s['routingMode'],
              {
                'per-back': l.nmIndependent,
                'free': l.nmFree,
                'fixed-paths': l.nmFixed,
              },
              (v) {
                _edit('guided', true);
                _edit('routingMode', v);
              },
            ),
            if (perBack) ...[
              choice('groupScope', l.nmGroups, {
                'all': l.nmAll,
                'pinned': l.nmPin,
                'custom': l.nmCustom,
              }),
              _amount(
                context,
                l.nmPerBack,
                s['perBackLimit'],
                100,
                (v) => _edit('perBackLimit', v),
              ),
            ],
            if (free)
              for (final key in ['frontLimit', 'backLimit'])
                _amount(
                  context,
                  key == 'frontLimit' ? l.nmFront : l.nmBack,
                  s[key],
                  1000,
                  (v) => _edit(key, v),
                ),
            toggle('verifiedOnly', l.nmOnly),
          ],
          if (!free && (!chain || perBack))
            _choice(l.nmPolicy, policy['type'], {
              'smart': 'Smart',
              'select': l.nmSelect,
              'fallback': l.nmFallback,
              'url-test': 'URL Test',
              'load-balance': l.nmBalance,
            }, (v) => policyEdit('type', v)),
          if (!chain || perBack) toggle('confirmChanges', l.nmConfirm),
          _choice(
            l.nmTemplate,
            s['templateId'],
            templates,
            (v) => _edit('templateId', v),
          ),
          ListItem(
            leading: const GlyphIcon(AppGlyphs.pin),
            title: Text(l.nmMembers),
            subtitle: perBack ? Text(l.nmLimitInfo) : null,
            trailing: Text(
              [
                for (final k in [
                  'pinFronts',
                  'pinBacks',
                  'pinPairs',
                  'excludeFronts',
                  'excludeBacks',
                  'excludePairs',
                  'manualNodes',
                  'fixedPairs',
                  'selectedBacks',
                ])
                  ...strings(s[k]),
              ].length.toString(),
            ),
            onTap: locked ? null : _members,
          ),
          ListItem.toggle(
            title: Text(l.nmAdvanced),
            value: advanced,
            onChanged: (v) => setState(() => advanced = v),
          ),
          if (advanced) ...[
            if (!chain) ...[
              toggle('globalGroup', l.nmGroupGlobal),
              toggle('regionGroups', l.nmGroupRegion),
            ],
            if (policy['type'] == 'smart')
              for (final (k, label) in [
                ('minWeight', l.nmMin),
                ('maxWeight', l.nmMax),
                ('weightStep', l.nmStep),
              ])
                _amount(
                  context,
                  label,
                  policy[k],
                  10,
                  (v) => policyEdit(k, v),
                  decimal: true,
                ),
          ],
        ],
      ),
      if (!locked) ...[
        _hint(context, l.nmPolicyWarning),
        FilledButton(
          onPressed: preview == null
              ? _review
              : () => _run(() => _openReview(preview!)),
          child: Text(l.nmPreview),
        ),
      ],
      generateSection(
        title: l.nmHistory,
        items: [
          _line(l.nmPublishedAt, _date(base?['lastAt'])),
          _line(l.nmPrevious, _date(base?['previousAt'])),
          if (base?['lastAt'] != null && !locked)
            ListItem(
              title: Text(l.nmRetry),
              onTap: () => _run(() => _activate('sync')),
            ),
          if (base?['previousAt'] != null && !locked)
            ListItem(
              title: Text(l.nmRestore),
              onTap: () => _run(() => _activate('export-rollback')),
            ),
        ],
      ),
      generateSection(
        title: l.nmAutomation,
        items: [
          ListItem.toggle(
            title: Text(l.nmEnabled),
            value: autoState['enabled'] == true,
            onChanged: (v) => setState(() => schedule['enabled'] = v),
          ),
          _amount(
            context,
            l.nmInterval,
            autoState['intervalMinutes'],
            10080,
            (v) => setState(() => schedule['intervalMinutes'] = v),
          ),
          if (chain)
            ListItem.toggle(
              title: Text(l.nmSnapshot),
              value: autoState['verifiedSnapshot'] == true,
              onChanged: (v) =>
                  setState(() => schedule['verifiedSnapshot'] = v),
            ),
          _line(
            l.nmResult,
            '${_date(autoState['lastAt'])}  ${display(autoState['error'] ?? autoState['result'])}',
          ),
          _line(l.nmNext, _date(autoState['nextAt'])),
        ],
      ),
      _hint(context, l.nmAutomationInfo),
      if (!locked)
        TonalButton(
          label: l.nmSaveSchedule,
          onPressed:
              schedule.isEmpty ||
                  (autoState['enabled'] == true && base?['lastAt'] == null)
              ? null
              : _saveAuto,
        ),
    ], busy: busy);
  }
}

Widget _choice(
  String title,
  Object? current,
  Map<String, String> values,
  ValueChanged<String> onChanged,
) => ListItem<String>.options(
  title: Text(title),
  options: values.keys.toList(),
  value: current as String? ?? '',
  textBuilder: (v) => values[v] ?? '—',
  onChanged: onChanged,
);

Widget _amount(
  BuildContext context,
  String label,
  Object? value,
  int max,
  ValueChanged<num> change, {
  bool decimal = false,
}) {
  num? parse(String? v) =>
      decimal ? double.tryParse(v ?? '') : int.tryParse(v ?? '');
  return ListItem.input(
    title: Text(label),
    dialogTitle: label,
    value: '$value',
    trailing: Text('$value'),
    validator: (v) {
      final n = parse(v);
      return n != null && n.isFinite && n >= (decimal ? 0.01 : 1) && n <= max
          ? null
          : context.appLocalizations.nmInvalid;
    },
    onChanged: (v) {
      if (parse(v) case final n?) change(n);
    },
  );
}

class _Review extends StatelessWidget {
  const _Review(this.data);
  final Data data;
  @override
  Widget build(BuildContext context) {
    final l = context.appLocalizations;
    final changes = object(data['changes']);
    final errors = strings(data['errors']);
    final selected = rows(data['selected']);
    return _Panel(l.nmPreview, [
      generateSection(
        title: l.nmChanges,
        items: [
          for (final (key, title) in [
            ('added', l.nmAdded),
            ('removed', l.nmRemoved),
            ('changed', l.nmChanged),
            ('fields', l.nmChanges),
          ])
            ListItem(
              title: Text('$title · ${strings(changes[key]).length}'),
              subtitle: strings(changes[key]).isEmpty
                  ? null
                  : Text(
                      strings(changes[key])
                          .map(display)
                          .join(l.localeName == 'zh' ? '、' : ', '),
                    ),
            ),
        ],
      ),
      if (errors.isNotEmpty)
        Text(
          errors.map(display).join('\n'),
          style: AppTextStyle.body
              .of(context)
              .copyWith(color: context.colorScheme.error),
        ),
      for (final note in [
        ...strings(data['warnings']),
        ...strings(data['notes']),
      ])
        _hint(context, display(note)),
      if (errors.isEmpty && selected.isNotEmpty && !readOnlyMonitor)
        FilledButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(l.nmApply),
        ),
      _hint(context, '${l.nmSelected} · ${selected.length}'),
      for (final row in selected)
        ListItem(
          title: Text(display(row['exportName'] ?? row['name'])),
          subtitle: Text(
            '${l.nmRisk} ${_number(row['riskScore'] ?? row['policyScore'])} · ${display(row['reason'] ?? row['region'])}',
          ),
        ),
    ]);
  }
}

class _Members extends StatefulWidget {
  const _Members(this.choices, this.settings);
  final List<Data> choices;
  final Data settings;
  @override
  State<_Members> createState() => _MembersState();
}

class _MembersState extends State<_Members> {
  late final Data values = {...widget.settings};
  final Data delta = {};
  void change(String key, String id, bool add) {
    final set = strings(values[key]).toSet();
    if (add) {
      set.add(id);
    } else {
      set.remove(id);
    }
    delta[key] = values[key] = set.toList();
  }

  @override
  Widget build(BuildContext context) {
    final l = context.appLocalizations;
    final manual = values['selectionMode'] == 'manual';
    final fixed = values['routingMode'] == 'fixed-paths';
    final free = values['routingMode'] == 'free';
    final entries = widget.choices
        .where(
          (r) => fixed ? r['axis'] == 'Pairs' : !free || r['axis'] != 'Pairs',
        )
        .toList();
    return Scaffold(
      title: l.nmMembers,
      confirmationAction: IconButtonData(
        glyph: AppGlyphs.check,
        tooltip: l.done,
        onPressed: () => Navigator.of(context).pop(delta),
      ),
      body: Builder(
        builder: (c) => PrismListView(
          padding: EdgeInsets.fromLTRB(12, c.contentTopPadding, 12, 32),
          itemCount: entries.length,
          itemBuilder: (c, i) {
            final r = entries[i];
            final id = r['key'] as String;
            final axis = r['axis'] as String;
            final back = axis == 'Backs';
            final custom = back && values['groupScope'] == 'custom';
            final pin = manual
                ? 'manualNodes'
                : fixed
                ? 'fixedPairs'
                : 'pin$axis';
            final exclude = 'exclude$axis';
            final name = display(r['name']);
            final options = {
              'auto': l.nmAuto,
              pin: manual || fixed ? l.nmChoose : l.nmPin,
              if (!fixed && !manual) exclude: l.nmExclude,
            };
            final current = options.keys.firstWhere(
              (k) => strings(values[k]).contains(id),
              orElse: () => 'auto',
            );
            return Column(
              children: [
                _choice(
                  name,
                  current,
                  options,
                  (value) => setState(() {
                    change(pin, id, value == pin);
                    change(exclude, id, value == exclude);
                  }),
                ),
                if (custom)
                  ListItem.checkbox(
                    title: Text(l.nmCustom),
                    value: strings(values['selectedBacks']).contains(id),
                    onChanged: (v) =>
                        setState(() => change('selectedBacks', id, v == true)),
                  ),
                if (back && !free && !fixed)
                  _choice(
                    l.nmBasis,
                    object(object(values['pathRules'])[id])['by'] ?? 'risk',
                    {'risk': l.nmRisk, 'latency': l.nmLatency},
                    (v) => setState(() {
                      final rules = object(values['pathRules']);
                      delta['pathRules'] = values['pathRules'] = {
                        ...rules,
                        id: {...object(rules[id]), 'by': v},
                      };
                    }),
                  ),
              ],
            );
          },
        ),
      ),
    );
  }
}
