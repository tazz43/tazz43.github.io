// Runs the Passau project's Python code in the browser, so the cockpit works without a server.
(() => {
  const CDN = "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/";
  const realFetch = window.fetch.bind(window);
  const note = document.createElement("div");
  note.setAttribute("role", "status");
  note.style.cssText = "position:fixed;inset:auto 16px 16px;z-index:99;max-width:440px;background:#fff;color:#15181d;padding:16px 20px;border-radius:8px;font:16px/1.5 system-ui;box-shadow:0 8px 30px #0008";
  const say = (t) => { note.textContent = t; if (!note.isConnected) document.body.append(note); };
  const boot = (async () => {
    say("Starting the Python model in your browser. The first visit downloads about 10 MB.");
    await new Promise((ok, no) => { const s = document.createElement("script"); s.src = CDN + "pyodide.js"; s.onload = ok; s.onerror = () => no(new Error("download failed")); document.head.append(s); });
    const py = await loadPyodide({ indexURL: CDN });
    await py.loadPackage("sqlite3");
    say("Loading the flood model.");
    const files = await (await realFetch("engine.json")).json();
    for (const [p, text] of Object.entries(files)) { py.FS.mkdirTree("/app/" + p.split("/").slice(0, -1).join("/")); py.FS.writeFile("/app/" + p, text); }
    py.runPython(files["cockpit_api.py"]);
    note.remove();
    return py.globals.get("call");
  })();
  boot.catch((e) => say("The model could not start (" + e.message + "). Check your connection and reload the page."));
  // PEGELONLINE sends a duplicated CORS header that browsers reject, so live sync only works in the local version.
  document.getElementById("liveSyncBtn").hidden = true;
  document.getElementById("liveSyncBtn").style.display = "none";
  window.fetch = async (url, opt = {}) => {
    if (!String(url).startsWith("/api/")) return realFetch(url, opt);
    const [status, body] = JSON.parse((await boot)(opt.method || "GET", url, opt.body || ""));
    return new Response(body, { status });
  };
})();
