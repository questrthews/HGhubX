// Says which translation servers can share the subtitle work. Only asks them which models they have.
const model = process.env.HGHUB_TRANSLATION_MODEL || "qwen3:8b";
const servers = [process.env.HGHUB_TRANSLATION_URL || "http://127.0.0.1:11434", ...(process.env.HGHUB_TRANSLATION_HELPERS || "").split(",")]
  .map(value => value.trim()).filter(Boolean);
const ask = async (server, path) => {
  const response = await fetch(new URL(path, server), { redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return (await response.json()).models || [];
};
console.log(`\nTranslation servers (model: ${model})`);
for (const [index, server] of servers.entries()) {
  const label = `  ${server}${index ? "" : " (main)"}: `;
  try {
    const has = (await ask(server, "/api/tags")).some(item => item.name === model || item.name === `${model}:latest`);
    if (!has) { console.log(label + "answers, but doesn't have this model, so it isn't used."); continue; }
    const loaded = (await ask(server, "/api/ps")).find(item => item.name === model || item.name === `${model}:latest`);
    const share = loaded?.size ? Math.round(100 * (loaded.size_vram || 0) / loaded.size) : null;
    console.log(label + "ready" + (share === null ? " (model not loaded right now)." : `, ${share}% of the model is on its graphics card.`));
  } catch { console.log(label + "no answer."); }
}
