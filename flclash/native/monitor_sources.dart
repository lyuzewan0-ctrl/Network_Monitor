part of 'network_monitor.dart';

bool emptySlot(Data source) =>
    source['configured'] == false &&
    source['pendingURL'] != true &&
    source['refreshing'] != true &&
    source['count'] == 0 &&
    ['front', 'back'].contains(source['kind']);

class MonitorSources extends ConsumerStatefulWidget {
  const MonitorSources({super.key});
  @override
  ConsumerState<MonitorSources> createState() => _SourcesState();
}

class _SourcesState extends ConsumerState<MonitorSources> {
  bool busy = false;
  Future<void> _write(
    Data slot, {
    Profile? profile,
    bool? enabled,
    num? interval,
  }) async {
    if (busy || readOnlyMonitor) return;
    final api = ref.read(monitorApiProvider);
    final l = context.appLocalizations;
    if (api.preview) return;
    setState(() => busy = true);
    try {
      final label = display(slot['name']);
      if (profile != null) {
        if (!emptySlot(slot) ||
            !validSource(profile.url) ||
            !await _confirm(
              l.nmBind,
              '${display(profile.realLabel)} → $label\n${l.nmBindInfo}',
            ) ||
            !mounted) {
          return;
        }
        if (!ref
            .read(profilesProvider)
            .any(
              (p) =>
                  p.id == profile.id &&
                  p.url == profile.url &&
                  p.type == ProfileType.url,
            )) {
          throw const MonitorFailure();
        }
        await api.call('${sourceRoute}settings', {
          'id': slot['id'],
          'enabled': true,
          'intervalMinutes': slot['intervalMinutes'],
          'url': profile.url,
          'emptyKind': slot['kind'],
        });
      } else if (enabled != null || interval != null) {
        final minutes = interval ?? slot['intervalMinutes'];
        final use = enabled ?? slot['enabled'];
        final change = enabled == null
            ? '${l.nmInterval} · $minutes'
            : (use == true ? l.nmEnabled : l.nmDisable);
        if (!await _confirm(l.save, '$label\n$change\n${l.nmSourceImpact}') ||
            !mounted) {
          return;
        }
        final current = rows(
          (await api.call('${sourceRoute}status'))['sources'],
        ).singleWhere((r) => r['id'] == slot['id']);
        if (current['configured'] != true ||
            current['enabled'] != slot['enabled'] ||
            current['intervalMinutes'] != slot['intervalMinutes']) {
          throw const MonitorFailure(true);
        }
        await api.call('${sourceRoute}settings', {
          'id': slot['id'],
          'enabled': use,
          'intervalMinutes': minutes,
        });
      } else {
        if (!await _confirm(l.nmRefresh, label) || !mounted) return;
        await api.call('${sourceRoute}refresh', {'id': slot['id']});
      }
      if (mounted) dialogs.showBanner(l.nmDone);
    } catch (_) {
      if (mounted) dialogs.showBanner(l.nmFailed);
    } finally {
      if (mounted) {
        ref.invalidate(monitorRead('${sourceRoute}status'));
        setState(() => busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.appLocalizations;
    final api = ref.watch(monitorApiProvider);
    final readOnly = readOnlyMonitor || api.preview;
    final status = ref.watch(monitorRead('${sourceRoute}status'));
    final all = rows(status.value?['sources']);
    final profiles = readOnly
        ? const <Profile>[]
        : ref
              .watch(profilesProvider)
              .where(
                (p) =>
                    p.type == ProfileType.url &&
                    validSource(p.url) &&
                    p.ageSecretKey.isEmpty,
              )
              .toList();
    return _Panel(l.nmSettings, [
      generateSection(
        items: [
          _line(l.nmService, '127.0.0.1 · ${api.port}'),
          _line(l.nmSources, all.length),
          ListItem(
            title: Text(l.update),
            leading: const GlyphIcon(AppGlyphs.sync),
            onTap: () => ref.invalidate(monitorRead),
          ),
        ],
      ),
      if (readOnly) _hint(context, l.nmReadOnly),
      if (status.hasError) Text(l.nmUnavailable),
      for (final slot in all)
        generateSection(
          title: slot['kind'] == 'front' ? l.nmFront : l.nmBack,
          items: [
            ListItem(
              title: Text(display(slot['name'])),
              subtitle: Text(
                '${_statusLabel(context, slot['statusCode'] ?? slot['status'])} · ${l.nmCount} ${display(slot['count'])}',
              ),
              trailing: Text('${display(slot['intervalMinutes'])} min'),
            ),
            _line(l.nmLast, _date(slot['lastSuccessAt'])),
            if (!readOnly && slot['configured'] == true) ...[
              ListItem.toggle(
                title: Text(l.nmEnabled),
                value: slot['enabled'] == true,
                onChanged: (v) => _write(slot, enabled: v),
              ),
              _amount(
                context,
                l.nmInterval,
                slot['intervalMinutes'],
                10080,
                (v) => _write(slot, interval: v),
              ),
            ],
            if (!readOnly && slot['configured'] == true)
              ListItem(title: Text(l.nmRefresh), onTap: () => _write(slot)),
            if (!readOnly && emptySlot(slot))
              if (status.value?['emptySlotBinding'] != true)
                ListItem(title: Text(l.nmUpgrade))
              else if (profiles.isEmpty)
                ListItem(title: Text(l.nmNoSource))
              else
                for (final p in profiles)
                  ListItem(
                    title: Text(l.nmBind),
                    subtitle: Text(display(p.realLabel)),
                    onTap: () => _write(slot, profile: p),
                  ),
          ],
        ),
      if (all.isNotEmpty && !all.any(emptySlot)) _hint(context, l.nmNoSlot),
    ], busy: busy || status.isLoading);
  }
}
