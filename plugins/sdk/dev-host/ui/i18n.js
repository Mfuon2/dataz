// The dev host's own interface is English; `locale` only selects which plugin
// localization to preview, so shell text is interpolated, never translated.
export function translate(_locale, text, values = {}) {
  return String(text ?? "").replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
}

export function localizeManifest(source, locale) {
  if (!source) return source;
  const result = structuredClone(source),
    translation = source.localizations?.[locale];
  if (!translation) return result;
  result.name = translation.name || result.name;
  for (const contribution of result.contributions || []) {
    const item = translation.contributions?.[contribution.id];
    if (!item) continue;
    contribution.label = item.label || contribution.label;
    contribution.description = item.description || contribution.description;
    for (const field of contribution.fields || []) {
      const localized = item.fields?.[field.key];
      if (!localized) continue;
      field.label = localized.label || field.label;
      field.description = localized.description || field.description;
      for (const option of field.options || []) option.label = localized.options?.[option.value] || option.label;
    }
  }
  return result;
}
