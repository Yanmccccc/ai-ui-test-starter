export function parseCheckResults(output) {
  const results = [];
  for (const line of String(output).split(/\r?\n/)) {
    const prefix = "[UI_TEST_CHECK] ";
    if (!line.startsWith(prefix)) continue;
    try {
      const item = JSON.parse(line.slice(prefix.length));
      if (typeof item.name === "string" && typeof item.message === "string" && ["passed", "warning"].includes(item.status)) {
        results.push(item);
      }
    } catch { /* 损坏的标记留在日志中，不视为通过。 */ }
  }
  return results;
}
