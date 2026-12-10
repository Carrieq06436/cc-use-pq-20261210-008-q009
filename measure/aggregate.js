function pathname(url) {
  return new URL(url).pathname;
}

function sum(rows) {
  return {
    bytes: rows.reduce((n, x) => n + x.encoded, 0),
    transfer: rows.reduce((n, x) => n + x.transfer, 0),
    items: rows,
  };
}

export function classify(resources) {
  const scripts = [];
  const data = [];
  const staticFiles = [];
  for (const trace of resources) {
    const path = pathname(trace.url);
    const entry = {
      path,
      encoded: trace.encoded, transfer: trace.transfer,
      duration: Math.round(trace.duration * 10) / 10,
      source: trace.initiator,
    };
    if (path.startsWith('/assets/') && path.endsWith('.js')) scripts.push(entry);
    else if (path.startsWith('/v1/')) data.push(entry);
    else staticFiles.push(entry);
  }
  return { scripts: sum(scripts), data: sum(data), staticFiles: sum(staticFiles) };
}

export function largestShift(entries) {
  let total = 0;
  let largest = 0;
  let start = -Infinity;
  let last = -Infinity;
  for (const entry of entries.filter(item => !item.input).sort((a, b) => a.at - b.at)) {
    if (entry.at - last > 1000 || entry.at - start > 5000) {
      start = entry.at;
      total = 0;
    }
    total += entry.score;
    largest = Math.max(largest, total);
    last = entry.at;
  }
  return Math.round(largest * 100000) / 100000;
}

export function executed(entries) {
  return entries.filter(entry => pathname(entry.url).startsWith('/assets/')).map(entry => ({
    path: pathname(entry.url),
    functions: entry.functions.length,
    entered: entry.functions.filter(fn => fn.ranges[0]?.count > 0).length,
  })).sort((a, b) => a.path.localeCompare(b.path));
}

export function requestModules(group, manifest) {
  const modules = new Map(manifest.windows.map(chunk => [chunk.uri, chunk.modules]));
  const paths = new Set(group.items.map(item => item.path));
  return [...paths].flatMap(path => modules.get(path) ?? []).sort();
}
