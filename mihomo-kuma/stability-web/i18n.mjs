import i18next from '../../node_modules/i18next/dist/esm/i18next.js';
import zh from './zh-CN.mjs';
import en from './en.mjs';

export const languages = {
  'zh-CN': {name: '简体中文', translation: zh},
  en: {name: 'English', translation: en},
};
export const preferenceKey = 'network-monitor-language';
const browser = typeof window !== 'undefined' && typeof document !== 'undefined';
const supported = id => Object.hasOwn(languages, id);

export function resolveLanguage(preference, candidates = []) {
  if (supported(preference)) return preference;
  for (const tag of candidates) {
    try {
      const language = new Intl.Locale(tag);
      for (const id of [language.baseName, language.language + '-' + language.maximize().script, language.language]) {
        if (supported(id)) return id;
      }
      if (language.language === 'zh') return 'zh-CN';
    } catch { /* Ignore invalid browser preferences. */ }
  }
  return 'en';
}

function readPreference() {
  const once = location.hash.match(/^#nm-language=([a-zA-Z-]+)$/)?.[1];
  if (once && (once === 'auto' || supported(once))) {
    history.replaceState(history.state, '', location.pathname + location.search);
    return once;
  }
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (supported(saved)) return saved;
  } catch { /* Private windows may disable storage. */ }
  return 'auto';
}

const detect = value => resolveLanguage(value, navigator.languages?.length ? navigator.languages : [navigator.language]);
const preference = browser ? readPreference() : 'auto';
// Server imports of shared filters keep their original wire language.
export const locale = browser ? detect(preference) : 'zh-CN';
const instance = i18next.createInstance();
instance.init({
  lng: locale, resources: languages, fallbackLng: ['en', 'zh-CN'],
  supportedLngs: Object.keys(languages), load: 'currentOnly', initAsync: false,
  keySeparator: false, nsSeparator: false, returnEmptyString: false,
  interpolation: {escapeValue: false, skipOnVariables: true}, showSupportNotice: false,
});
export function msg(key, values) {
  return instance.t(key, values);
}
export function translator(preference, candidates = [Intl.DateTimeFormat().resolvedOptions().locale]) {
  return instance.getFixedT(resolveLanguage(preference, candidates));
}
const formats = new Map();
export function number(value, digits = 0) {
  if (!formats.has(digits)) formats.set(digits, new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false,
  }));
  return formats.get(digits).format(value);
}

const token = /\[\[([\w.-]+)\]\]/g;
export const translateMarkup = text => text.replace(token, (_, key) => msg(key));

function initialize() {
  const root = document.documentElement;
  root.lang = locale;
  root.dir = instance.dir(locale);
  // Resolve only explicit markers in the initial static document, before any API data arrives.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.data.includes('[[')) node.data = translateMarkup(node.data);
    } else {
      for (const attr of node.attributes) {
        if (attr.value.includes('[[')) attr.value = translateMarkup(attr.value);
      }
    }
  }
  for (const key of ['export.monitoredEligible', 'export.selected', 'rules.testsDays', 'rules.meanMbps',
    'rules.variation', 'rules.lowSpeedRank', 'rules.risk']) {
    root.style.setProperty('--' + key.replace('.', '-'), JSON.stringify(msg(key)));
  }
  const tools = document.querySelector('.header-tools') ?? document.querySelector('header');
  if (!tools) return;
  const picker = document.createElement('select');
  picker.id = 'language';
  picker.setAttribute('aria-label', msg('language.label'));
  picker.title = msg('language.label');
  picker.add(new Option(msg('language.auto'), 'auto'));
  for (const [id, {name}] of Object.entries(languages)) {
    const option = new Option(name, id);
    option.lang = id;
    picker.add(option);
  }
  picker.value = preference;
  tools.append(picker);
  let edited = false, current = preference;
  document.addEventListener('input', event => {
    if (event.target !== picker && event.target.type !== 'search') edited = true;
  }, true);
  document.addEventListener('nm-unsaved', () => { edited = true; });
  function change(value, manual) {
    const next = supported(value) ? value : 'auto';
    const reload = detect(next) !== locale;
    if (reload && edited) {
      if (!manual) {
        picker.title = msg('language.pending');
        return;
      }
      if (!confirm(msg('language.unsaved'))) {
        picker.value = current;
        return;
      }
    }
    if (manual) {
      try {
        localStorage.setItem(preferenceKey, next);
      } catch {
        // A one-shot fragment carries the preference through reload without a server request.
        if (reload) history.replaceState(history.state, '', '#nm-language=' + next);
      }
    }
    current = next;
    picker.title = msg('language.label');
    picker.value = next;
    if (reload) location.reload();
  }
  picker.onchange = () => change(picker.value, true);
  window.addEventListener('storage', event => {
    if (event.key === preferenceKey || event.key === null) change(readPreference(), false);
  });
  window.addEventListener('languagechange', () => {
    if (picker.value === 'auto') change('auto', false);
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) change(readPreference(), false);
  });
}

if (browser) initialize();
